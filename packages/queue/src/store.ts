import type { Pool, PoolClient, QueryResultRow } from "pg";
import { SCHEMA_SQL } from "./schema";

export type AgentStatus = "offline" | "available" | "ringing" | "on_call" | "wrap_up";
export type CallStatus = "waiting" | "offered" | "connected" | "completed" | "abandoned" | "overflowed";
export type AgentRole = "agent" | "supervisor";
export type MonitorMode = "listen" | "whisper" | "barge";
export type CallbackReason = "abandoned" | "overflowed" | "voicemail";

/** Who asked for a change, recorded in the audit log. */
export interface Actor {
  actor: string;
  via?: "ui" | "copilot" | "system" | "webhook";
}

export interface Callback {
  id: string;
  caller: string;
  queue: string;
  reason: CallbackReason;
  status: "pending" | "claimed" | "done" | "dropped";
  attempts: number;
  notBefore: Date;
  claimedBy: string | null;
  createdAt: Date;
}

export interface Monitor {
  id: string;
  callId: string;
  supervisorId: string;
  mode: MonitorMode;
  startedAt: Date;
}

/**
 * Who hears whom in each monitoring mode. The supervisor always hears both
 * sides. A softphone (roadmap) mixes audio from this table.
 */
export function audioRouting(mode: MonitorMode) {
  return {
    supervisorHearsCall: true,
    agentHearsSupervisor: mode !== "listen",
    callerHearsSupervisor: mode === "barge",
  };
}

/** Callbacks that fail to reach the caller are retried this many times in total. */
export const MAX_CALLBACK_ATTEMPTS = 3;

export interface Call {
  id: string;
  queue: string;
  caller: string;
  priority: number;
  status: CallStatus;
  context: Record<string, string>;
  maxWaitSeconds: number;
  enqueuedAt: Date;
  offeredAt: Date | null;
  answeredAt: Date | null;
  endedAt: Date | null;
  agentId: string | null;
  offers: number;
}

export interface Agent {
  id: string;
  name: string;
  status: AgentStatus;
  statusSince: Date;
  queues: string[];
  currentCallId: string | null;
  isBot: boolean;
  role: AgentRole;
}

/** Raised when a call or agent is not in the state an operation needs. */
export class TransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransitionError";
  }
}

const toCall = (r: QueryResultRow): Call => ({
  id: r.id,
  queue: r.queue,
  caller: r.caller,
  priority: r.priority,
  status: r.status,
  context: r.context ?? {},
  maxWaitSeconds: r.max_wait_seconds,
  enqueuedAt: r.enqueued_at,
  offeredAt: r.offered_at,
  answeredAt: r.answered_at,
  endedAt: r.ended_at,
  agentId: r.agent_id,
  offers: r.offers,
});

const toAgent = (r: QueryResultRow): Agent => ({
  id: r.id,
  name: r.name,
  status: r.status,
  statusSince: r.status_since,
  queues: r.queues,
  currentCallId: r.current_call_id,
  isBot: r.is_bot,
  role: r.role ?? "agent",
});

const toCallback = (r: QueryResultRow): Callback => ({
  id: r.id,
  caller: r.caller,
  queue: r.queue,
  reason: r.reason,
  status: r.status,
  attempts: r.attempts,
  notBefore: r.not_before,
  claimedBy: r.claimed_by,
  createdAt: r.created_at,
});

const toMonitor = (r: QueryResultRow): Monitor => ({
  id: r.id,
  callId: r.call_id,
  supervisorId: r.supervisor_id,
  mode: r.mode,
  startedAt: r.started_at,
});

/** Agents who are monitoring a call are busy and are not offered calls. */
const NOT_MONITORING = "not exists (select 1 from sb_monitors m where m.supervisor_id = sb_agents.id and m.ended_at is null)";

/**
 * The queue engine. Every state change happens inside one transaction that
 * locks the rows it touches, so the database is the single source of truth
 * even with many app servers and many agents clicking at once.
 */
export class QueueStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    // A lock stops two booting servers from racing on CREATE OR REPLACE.
    const client = await this.pool.connect();
    try {
      await client.query("select pg_advisory_lock(7240021)");
      await client.query(SCHEMA_SQL);
    } finally {
      await client.query("select pg_advisory_unlock(7240021)").catch(() => {});
      client.release();
    }
  }

  async upsertQueue(q: { id: string; label: string; slaSeconds?: number; position?: number }): Promise<void> {
    await this.pool.query(
      `insert into sb_queues (id, label, sla_seconds, position) values ($1, $2, $3, $4)
       on conflict (id) do update set label = excluded.label, sla_seconds = excluded.sla_seconds, position = excluded.position`,
      [q.id, q.label, q.slaSeconds ?? 20, q.position ?? 0],
    );
  }

  async upsertAgent(a: { id: string; name: string; queues: string[]; isBot?: boolean; role?: AgentRole }): Promise<Agent> {
    const { rows } = await this.pool.query(
      `insert into sb_agents (id, name, queues, is_bot, role) values ($1, $2, $3, $4, $5)
       on conflict (id) do update set name = excluded.name, queues = excluded.queues, is_bot = excluded.is_bot, role = excluded.role
       returning *`,
      [a.id, a.name, a.queues, a.isBot ?? false, a.role ?? "agent"],
    );
    return toAgent(rows[0]!);
  }

  async enqueue(input: {
    queue: string;
    caller: string;
    priority?: number;
    maxWaitSeconds?: number;
    context?: Record<string, string>;
  }): Promise<Call> {
    const { rows } = await this.pool.query(
      `insert into sb_calls (queue, caller, priority, max_wait_seconds, context)
       values ($1, $2, $3, $4, $5) returning *`,
      [input.queue, input.caller, input.priority ?? 0, input.maxWaitSeconds ?? 120, input.context ?? {}],
    );
    return toCall(rows[0]!);
  }

  async getCall(id: string): Promise<Call | null> {
    const { rows } = await this.pool.query("select * from sb_calls where id = $1", [id]);
    return rows[0] ? toCall(rows[0]) : null;
  }

  async getAgent(id: string): Promise<Agent | null> {
    const { rows } = await this.pool.query("select * from sb_agents where id = $1", [id]);
    return rows[0] ? toAgent(rows[0]) : null;
  }

  /** Log in or out. Only allowed while the agent is not handling a call. */
  async setAvailability(agentId: string, available: boolean, by?: Actor): Promise<Agent> {
    return this.tx(async (db) => {
      const agent = await this.lockAgent(db, agentId);
      if (agent.status === "ringing" || agent.status === "on_call") {
        throw new TransitionError(`${agent.name} is ${agent.status.replace("_", " ")} and cannot change availability.`);
      }
      if (by) await this.audit(db, by, available ? "agent.available" : "agent.offline", agent.name);
      return this.setAgent(db, agentId, available ? "available" : "offline", null);
    });
  }

  /** Change which queues an agent serves. Takes effect from their next call. */
  async setQueues(agentId: string, queues: string[], by: Actor): Promise<Agent> {
    return this.tx(async (db) => {
      const agent = await this.lockAgent(db, agentId);
      const unique = [...new Set(queues)];
      if (unique.length === 0) throw new TransitionError("An agent needs at least one queue.");
      const known = await db.query("select id from sb_queues where id = any($1::text[])", [unique]);
      if (known.rowCount !== unique.length) {
        const missing = unique.filter((q) => !known.rows.some((r) => r.id === q));
        throw new TransitionError(`Unknown queue: ${missing.join(", ")}.`);
      }
      const { rows } = await db.query("update sb_agents set queues = $2 where id = $1 returning *", [agentId, unique]);
      await this.audit(db, by, "agent.queues", agent.name, { from: agent.queues, to: unique });
      return toAgent(rows[0]!);
    });
  }

  /**
   * Offer waiting calls to the agents who have been idle longest.
   *
   * Pull based claiming (claimNext) rewards whoever asks first. A dispatcher
   * that walks the line in order and hands each call to the longest idle
   * agent who serves that queue spreads work fairly. Both calls and agents
   * are taken with SKIP LOCKED, so several dispatchers can run at once.
   */
  async dispatch(limit = 25): Promise<{ callId: string; agentId: string }[]> {
    return this.tx(async (db) => {
      const { rows: calls } = await db.query(
        `select id, queue from sb_calls where status = 'waiting'
          order by priority desc, enqueued_at, id
          limit $1 for update skip locked`,
        [limit],
      );
      const offers: { callId: string; agentId: string }[] = [];
      for (const call of calls) {
        const { rows: agents } = await db.query(
          `select id from sb_agents
            where status = 'available' and $1 = any(queues) and ${NOT_MONITORING}
            order by status_since, id
            limit 1 for update skip locked`,
          [call.queue],
        );
        const agentId = agents[0]?.id as string | undefined;
        if (!agentId) continue;
        await db.query(
          `update sb_calls set status = 'offered', agent_id = $2, offered_at = now(), offers = offers + 1 where id = $1`,
          [call.id, agentId],
        );
        await this.setAgent(db, agentId, "ringing", call.id);
        offers.push({ callId: call.id, agentId });
      }
      return offers;
    });
  }

  /**
   * Hand the best waiting call to an available agent.
   *
   * The agent row is locked first so one agent can never be offered two
   * calls. The call is picked with FOR UPDATE SKIP LOCKED, so concurrent
   * agents each take a different call instead of queueing behind one lock.
   * Ordering: priority first, then longest waiting.
   */
  async claimNext(agentId: string): Promise<Call | null> {
    return this.tx(async (db) => {
      const { rows: agents } = await db.query(
        `select * from sb_agents where id = $1 and status = 'available' and ${NOT_MONITORING} for update`,
        [agentId],
      );
      const agent = agents[0];
      if (!agent) return null;

      const { rows: picked } = await db.query(
        `select id from sb_calls
          where status = 'waiting' and queue = any($1::text[])
          order by priority desc, enqueued_at, id
          limit 1
          for update skip locked`,
        [agent.queues],
      );
      const callId = picked[0]?.id as string | undefined;
      if (!callId) return null;

      const { rows } = await db.query(
        `update sb_calls set status = 'offered', agent_id = $2, offered_at = now(), offers = offers + 1
          where id = $1 returning *`,
        [callId, agentId],
      );
      await this.setAgent(db, agentId, "ringing", callId);
      return toCall(rows[0]!);
    });
  }

  /**
   * A supervisor picks up one specific waiting caller, ahead of the line.
   *
   * Works from available or offline, and connects straight away because the
   * supervisor already chose the call. The call row is taken with SKIP LOCKED:
   * if a dispatcher or another desk is handling it, this fails at once instead
   * of waiting and then grabbing a call that has moved on.
   */
  async take(agentId: string, callId: string, by?: Actor): Promise<Call> {
    return this.tx(async (db) => {
      const agent = await this.lockAgent(db, agentId);
      if (agent.role !== "supervisor") throw new TransitionError("Only a supervisor can pick a caller out of the line.");
      if (agent.status !== "available" && agent.status !== "offline") {
        throw new TransitionError(`${agent.name} is ${agent.status.replace("_", " ")} and cannot take another call.`);
      }
      const watching = await db.query("select 1 from sb_monitors where supervisor_id = $1 and ended_at is null", [agentId]);
      if (watching.rowCount) throw new TransitionError("Stop listening to the other call first.");
      const { rows: picked } = await db.query(
        "select queue from sb_calls where id = $1 and status = 'waiting' for update skip locked",
        [callId],
      );
      if (!picked[0]) throw new TransitionError("Someone else got to that caller first.");
      if (!agent.queues.includes(picked[0].queue)) throw new TransitionError(`${agent.name} does not serve that queue.`);
      const { rows } = await db.query(
        `update sb_calls set status = 'connected', agent_id = $2, offered_at = now(), answered_at = now(), offers = offers + 1
          where id = $1 returning *`,
        [callId, agentId],
      );
      await this.setAgent(db, agentId, "on_call", callId);
      const call = toCall(rows[0]!);
      if (by) await this.audit(db, by, "call.take", call.caller, { queue: call.queue });
      return call;
    });
  }

  async answer(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "ringing", callId);
      const call = await this.moveCall(db, callId, "offered", "connected", "answered_at = now()");
      await this.setAgent(db, agentId, "on_call", callId);
      return call;
    });
  }

  /** Agent rejected the offer or let it ring out. The call keeps its place in line. */
  async decline(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "ringing", callId);
      const call = await this.moveCall(db, callId, "offered", "waiting", "agent_id = null, offered_at = null");
      await this.setAgent(db, agentId, "available", null);
      return call;
    });
  }

  async complete(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "on_call", callId);
      const call = await this.moveCall(db, callId, "connected", "completed", "ended_at = now()");
      await this.setAgent(db, agentId, "wrap_up", null);
      await db.query("update sb_monitors set ended_at = now() where call_id = $1 and ended_at is null", [callId]);
      return call;
    });
  }

  async finishWrapUp(agentId: string): Promise<Agent> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "wrap_up", null);
      return this.setAgent(db, agentId, "available", null);
    });
  }

  /** Caller hung up before reaching an agent. Frees a ringing agent if there is one. */
  async abandon(callId: string): Promise<Call | null> {
    return this.tx(async (db) => {
      const { rows } = await db.query(
        `update sb_calls set status = 'abandoned', ended_at = now()
          where id = $1 and status in ('waiting', 'offered') returning *`,
        [callId],
      );
      const row = rows[0];
      if (!row) return null;
      if (row.agent_id) {
        await db.query(
          `update sb_agents set status = 'available', status_since = now(), current_call_id = null
            where id = $1 and current_call_id = $2`,
          [row.agent_id, callId],
        );
      }
      return toCall(row);
    });
  }

  /**
   * Move waiting calls past their max wait to overflowed. Skip locked rows so
   * a sweep never blocks an agent claiming a call at the same moment.
   */
  async sweepOverflow(): Promise<Call[]> {
    const { rows } = await this.pool.query(
      `with expired as (
         select id from sb_calls
          where status = 'waiting' and enqueued_at + make_interval(secs => max_wait_seconds) <= now()
          for update skip locked
       )
       update sb_calls c set status = 'overflowed', ended_at = now()
         from expired where c.id = expired.id
       returning c.*`,
    );
    return rows.map(toCall);
  }

  // -------------------------------------------------------------- callbacks

  /** A caller left a voicemail or asked to be called back. Repeat requests merge into one. */
  async requestCallback(input: { caller: string; queue: string; reason: CallbackReason; sourceCallId?: string }): Promise<Callback | null> {
    const { rows } = await this.pool.query(
      `insert into sb_callbacks (caller, queue, reason, source_call_id) values ($1, $2, $3, $4)
       on conflict do nothing returning *`,
      [input.caller, input.queue, input.reason, input.sourceCallId ?? null],
    );
    return rows[0] ? toCallback(rows[0]) : null;
  }

  /** Give an agent the oldest due callback from their queues. One at a time per agent. */
  async claimCallback(agentId: string, by?: Actor): Promise<Callback | null> {
    return this.tx(async (db) => {
      const agent = await this.lockAgent(db, agentId);
      if (agent.status === "ringing" || agent.status === "on_call") {
        throw new TransitionError(`${agent.name} is busy with a call.`);
      }
      const held = await db.query("select 1 from sb_callbacks where claimed_by = $1 and status = 'claimed'", [agentId]);
      if (held.rowCount) throw new TransitionError(`${agent.name} already has a callback open.`);
      const { rows } = await db.query(
        `update sb_callbacks set status = 'claimed', claimed_by = $1
          where id = (
            select id from sb_callbacks
             where status = 'pending' and not_before <= now() and queue = any($2::text[])
             order by created_at, id
             limit 1 for update skip locked)
         returning *`,
        [agentId, agent.queues],
      );
      if (!rows[0]) return null;
      await this.audit(db, by ?? { actor: agent.name }, "callback.claim", rows[0].caller);
      return toCallback(rows[0]);
    });
  }

  /**
   * Record how a callback went. "no_answer" puts it back in the list after a
   * short delay, until MAX_CALLBACK_ATTEMPTS, then drops it.
   */
  async resolveCallback(agentId: string, callbackId: string, outcome: "reached" | "no_answer", by?: Actor): Promise<Callback> {
    return this.tx(async (db) => {
      const { rows } = await db.query(
        "select * from sb_callbacks where id = $1 and claimed_by = $2 and status = 'claimed' for update",
        [callbackId, agentId],
      );
      const cb = rows[0];
      if (!cb) throw new TransitionError("That callback is not open on your desk.");
      const attempts = cb.attempts + 1;
      const next =
        outcome === "reached"
          ? await db.query(
              `update sb_callbacks set status = 'done', attempts = $2, closed_at = now() where id = $1 returning *`,
              [callbackId, attempts],
            )
          : attempts >= MAX_CALLBACK_ATTEMPTS
            ? await db.query(
                `update sb_callbacks set status = 'dropped', attempts = $2, claimed_by = null, closed_at = now() where id = $1 returning *`,
                [callbackId, attempts],
              )
            : await db.query(
                `update sb_callbacks set status = 'pending', attempts = $2, claimed_by = null,
                        not_before = now() + interval '2 minutes' where id = $1 returning *`,
                [callbackId, attempts],
              );
      await this.audit(db, by ?? { actor: agentId }, `callback.${outcome}`, cb.caller, { attempts });
      return toCallback(next.rows[0]!);
    });
  }

  // ------------------------------------------------------------- monitoring

  /**
   * Attach a supervisor to a connected call, or change how they are attached.
   * Supervisors only, never to their own call, one supervisor per call, and a
   * supervisor watches one call at a time.
   */
  async monitor(supervisorId: string, callId: string, mode: MonitorMode, by?: Actor): Promise<Monitor> {
    return this.tx(async (db) => {
      const sup = await this.lockAgent(db, supervisorId);
      if (sup.role !== "supervisor") throw new TransitionError(`${sup.name} is not a supervisor.`);
      if (sup.status === "ringing" || sup.status === "on_call") {
        throw new TransitionError(`${sup.name} is on a call and cannot monitor another.`);
      }
      const { rows: calls } = await db.query("select * from sb_calls where id = $1 for update", [callId]);
      const call = calls[0];
      if (!call || call.status !== "connected") throw new TransitionError("You can only monitor a call that is connected.");
      if (call.agent_id === supervisorId) throw new TransitionError("You cannot monitor your own call.");

      const { rows: current } = await db.query(
        "select * from sb_monitors where call_id = $1 and ended_at is null for update",
        [callId],
      );
      const who = by ?? { actor: sup.name };
      if (current[0] && current[0].supervisor_id !== supervisorId) {
        throw new TransitionError("Another supervisor is already on this call.");
      }
      if (current[0]) {
        const { rows } = await db.query("update sb_monitors set mode = $2 where id = $1 returning *", [current[0].id, mode]);
        await this.audit(db, who, `monitor.${mode}`, call.caller, { callId, from: current[0].mode });
        return toMonitor(rows[0]!);
      }
      await db.query("update sb_monitors set ended_at = now() where supervisor_id = $1 and ended_at is null", [supervisorId]);
      const { rows } = await db.query(
        "insert into sb_monitors (call_id, supervisor_id, mode) values ($1, $2, $3) returning *",
        [callId, supervisorId, mode],
      );
      await this.audit(db, who, `monitor.${mode}`, call.caller, { callId });
      return toMonitor(rows[0]!);
    });
  }

  async stopMonitoring(supervisorId: string, by?: Actor): Promise<boolean> {
    return this.tx(async (db) => {
      const { rows } = await db.query(
        "update sb_monitors set ended_at = now() where supervisor_id = $1 and ended_at is null returning call_id",
        [supervisorId],
      );
      if (rows[0]) await this.audit(db, by ?? { actor: supervisorId }, "monitor.stop", rows[0].call_id);
      return rows.length > 0;
    });
  }

  async activeMonitor(supervisorId: string): Promise<Monitor | null> {
    const { rows } = await this.pool.query("select * from sb_monitors where supervisor_id = $1 and ended_at is null", [supervisorId]);
    return rows[0] ? toMonitor(rows[0]) : null;
  }

  // ------------------------------------------------------------------ audit

  async audit(db: PoolClient | Pool, by: Actor, action: string, subject?: string, detail: Record<string, unknown> = {}) {
    await db.query("insert into sb_audit (actor, via, action, subject, detail) values ($1, $2, $3, $4, $5)", [
      by.actor,
      by.via ?? "ui",
      action,
      subject ?? null,
      detail,
    ]);
  }

  // ---------------------------------------------------------------- helpers

  async tx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("begin");
      const result = await fn(db);
      await db.query("commit");
      return result;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  }

  private async lockAgent(db: PoolClient, agentId: string): Promise<Agent> {
    const { rows } = await db.query("select * from sb_agents where id = $1 for update", [agentId]);
    if (!rows[0]) throw new TransitionError(`No agent ${agentId}.`);
    return toAgent(rows[0]);
  }

  private async expectAgent(db: PoolClient, agentId: string, status: AgentStatus, callId: string | null) {
    const agent = await this.lockAgent(db, agentId);
    if (agent.status !== status || agent.currentCallId !== callId) {
      throw new TransitionError(`${agent.name} is ${agent.status}, expected ${status}${callId ? ` on call ${callId}` : ""}.`);
    }
    return agent;
  }

  private async setAgent(db: PoolClient, agentId: string, status: AgentStatus, callId: string | null) {
    const { rows } = await db.query(
      `update sb_agents set status = $2, status_since = now(), current_call_id = $3 where id = $1 returning *`,
      [agentId, status, callId],
    );
    return toAgent(rows[0]!);
  }

  private async moveCall(db: PoolClient, callId: string, from: CallStatus, to: CallStatus, extra: string) {
    const { rows } = await db.query(
      `update sb_calls set status = $3, ${extra} where id = $1 and status = $2 returning *`,
      [callId, from, to],
    );
    if (!rows[0]) {
      const current = await db.query("select status from sb_calls where id = $1", [callId]);
      const now = current.rows[0]?.status ?? "missing";
      throw new TransitionError(`Call ${callId} is ${now}, expected ${from}.`);
    }
    return toCall(rows[0]);
  }
}
