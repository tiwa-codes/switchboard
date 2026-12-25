import { TransitionError, type MonitorMode } from "@switchboard/queue";
import { ready } from "@/lib/server/db";
import { limitWrites } from "@/lib/server/demo";
import { deskFor, withDesk } from "@/lib/server/desks";
import { hub } from "@/lib/server/hub";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DeskAction =
  | "available"
  | "offline"
  | "take"
  | "answer"
  | "decline"
  | "hangup"
  | "ready"
  | "callback_next"
  | "callback_reached"
  | "callback_no_answer"
  | "monitor"
  | "monitor_stop";

const MODES: MonitorMode[] = ["listen", "whisper", "barge"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Which desk is mine. In demo mode this hands the visitor a desk of their own
 * (or says the floor is full); otherwise it is always the one "you" desk.
 * The wallboard calls it on load and every minute, which keeps the lease alive.
 */
export const GET = (request: Request) =>
  handle(async () => {
    const r = deskFor(request, { lease: true });
    if (!r.desk) {
      return json({ desk: null, error: "Every demo desk is taken right now. You can still watch the floor, or try again in a few minutes." }, 200);
    }
    if (r.setCookie) await hub(); // a new visitor: make sure the floor is awake
    return withDesk(json({ desk: { id: r.desk.id, name: r.desk.name } }), r);
  });

/** Controls for the human desk on the wallboard. The desk is a team lead: an agent who can also supervise. */
export const POST = (request: Request) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const body = (await request.json()) as { action?: DeskAction; callId?: string; callbackId?: string; mode?: string };
    const r = deskFor(request, { lease: true });
    if (!r.desk) return json({ error: "Every demo desk is taken right now. Try again in a few minutes." }, 503);
    // A brand new lease must reach the browser even when the action fails.
    const res = await act(r.desk.id, body).catch((err) => handle(() => Promise.reject(err)));
    return withDesk(res, r);
  });

async function act(deskId: string, body: { action?: DeskAction; callId?: string; callbackId?: string; mode?: string }): Promise<Response> {
  await hub(); // make sure the floor is running so calls get offered
  const { store } = await ready();
  const agent = await store.getAgent(deskId);
  if (!agent) return json({ error: "Desk not found" }, 404);
  const by = { actor: agent.name };
  const callId = agent.currentCallId;
  const needCall = () => {
    if (!callId) throw new TransitionError("There is no call on your desk.");
    return callId;
  };
  switch (body.action) {
    case "available":
      return json(await store.setAvailability(deskId, true));
    case "offline":
      return json(await store.setAvailability(deskId, false));
    case "take":
      if (typeof body.callId !== "string" || !UUID.test(body.callId)) return json({ error: "callId is required." }, 400);
      return json(await store.take(deskId, body.callId, by));
    case "answer":
      return json(await store.answer(deskId, needCall()));
    case "decline":
      return json(await store.decline(deskId, needCall()));
    case "hangup":
      return json(await store.complete(deskId, needCall()));
    case "ready":
      return json(await store.finishWrapUp(deskId));
    case "callback_next": {
      const cb = await store.claimCallback(deskId, by);
      return cb ? json(cb) : json({ error: "No callbacks are due right now." }, 404);
    }
    case "callback_reached":
    case "callback_no_answer":
      if (typeof body.callbackId !== "string") return json({ error: "callbackId is required." }, 400);
      return json(
        await store.resolveCallback(deskId, body.callbackId, body.action === "callback_reached" ? "reached" : "no_answer", by),
      );
    case "monitor":
      if (typeof body.callId !== "string" || !MODES.includes(body.mode as MonitorMode)) {
        return json({ error: "callId and a mode of listen, whisper or barge are required." }, 400);
      }
      return json(await store.monitor(deskId, body.callId, body.mode as MonitorMode, by));
    case "monitor_stop":
      return json({ stopped: await store.stopMonitoring(deskId, by) });
    default:
      return json({ error: "Unknown desk action." }, 400);
  }
}
