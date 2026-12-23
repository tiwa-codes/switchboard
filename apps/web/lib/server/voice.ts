import {
  advance,
  compile,
  FlowError,
  inputFromAtRequest,
  parseAtVoiceRequest,
  renderAtXml,
  resolveLookups,
  startCall,
  type CallSession,
  type FlowGraph,
  type StepResult,
} from "@switchboard/engine";
import type { QueueStore } from "@switchboard/queue";
import { lookup, screenPop } from "../crm";
import type pg from "pg";

const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const sorry = (text: string) =>
  renderAtXml([{ type: "say", text }, { type: "hangup" }], { callbackUrl: "https://invalid.local" });

/**
 * Handle one Africa's Talking voice callback.
 *
 * Each callback is processed inside a transaction that locks the session
 * row, so if the provider retries or two callbacks overlap, the call still
 * moves through the flow one step at a time.
 */
export async function handleAtCallback(
  deps: { pool: pg.Pool; store: QueueStore },
  form: URLSearchParams,
  query: URLSearchParams,
  callbackUrl: string,
  now: Date = new Date(),
): Promise<string> {
  const req = parseAtVoiceRequest(form);
  const db = await deps.pool.connect();
  try {
    await db.query("begin");
    const { rows } = await db.query("select * from sb_ivr_sessions where id = $1 for update", [req.sessionId]);
    const row = rows[0] as { graph: FlowGraph; session: CallSession; call_id: string | null } | undefined;

    let graph: FlowGraph;
    let step: StepResult;
    let callId = row?.call_id ?? null;

    if (!row) {
      if (!req.isActive) {
        await db.query("commit");
        return EMPTY;
      }
      const published = await db.query("select graph from sb_flows where id = 'published'");
      graph = published.rows[0]?.graph;
      const compiled = graph ? compile(graph) : null;
      if (!compiled?.ok) {
        await db.query("commit");
        return sorry("Sorry, this line is not set up yet. Please call back later.");
      }
      step = await resolveLookups(
        compiled.flow,
        startCall(compiled.flow, { callId: req.sessionId, caller: req.callerNumber, now }),
        lookup,
        { now },
      );
    } else {
      graph = row.graph;
      const compiled = compile(graph);
      if (!compiled.ok) throw new FlowError("Stored flow no longer compiles");
      const input = inputFromAtRequest(req, query, false);
      const parked = row.session.status === "ended" || row.session.status === "connected";
      if (!input || parked) {
        await db.query("commit");
        if (input?.type === "caller_hangup" && callId) await deps.store.abandon(callId);
        return EMPTY;
      }
      step = await resolveLookups(compiled.flow, advance(compiled.flow, row.session, input, { now }), lookup, { now });
      if (input.type === "caller_hangup") {
        await db.query("update sb_ivr_sessions set session = $2, updated_at = now() where id = $1", [
          req.sessionId,
          JSON.stringify(step.session),
        ]);
        await db.query("commit");
        if (callId) await deps.store.abandon(callId);
        return EMPTY;
      }
    }

    const enqueue = step.actions.find((a) => a.type === "enqueue");
    if (enqueue && enqueue.type === "enqueue") {
      const call = await deps.store.enqueue({
        queue: enqueue.queue,
        caller: req.callerNumber,
        priority: enqueue.priority,
        maxWaitSeconds: enqueue.maxWaitSeconds,
        context: { ...screenPop(req.callerNumber, step.session.vars), source: "africastalking" },
      });
      callId = call.id;
    }
    if (step.session.status === "ended" && step.session.endReason === "voicemail") {
      await deps.store.requestCallback({ caller: req.callerNumber, queue: "general", reason: "voicemail" });
    }

    await db.query(
      `insert into sb_ivr_sessions (id, graph, session, call_id, updated_at) values ($1, $2, $3, $4, now())
       on conflict (id) do update set session = excluded.session, call_id = excluded.call_id, updated_at = now()`,
      [req.sessionId, JSON.stringify(graph), JSON.stringify(step.session), callId],
    );
    await db.query("commit");
    return renderAtXml(step.actions, { callbackUrl });
  } catch (err) {
    await db.query("rollback").catch(() => {});
    if (err instanceof FlowError) return sorry("Sorry, something went wrong. Please call back.");
    throw err;
  } finally {
    db.release();
  }
}
