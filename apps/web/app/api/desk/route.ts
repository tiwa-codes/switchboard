import { TransitionError, type MonitorMode } from "@switchboard/queue";
import { ready, YOU } from "@/lib/server/db";
import { hub } from "@/lib/server/hub";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DeskAction =
  | "available"
  | "offline"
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

/** Controls for the human desk on the wallboard. The demo desk is a team lead: an agent who can also supervise. */
export const POST = (request: Request) =>
  handle(async () => {
    const body = (await request.json()) as { action?: DeskAction; callId?: string; callbackId?: string; mode?: string };
    await hub(); // make sure the floor is running so calls get offered
    const { store } = await ready();
    const agent = await store.getAgent(YOU.id);
    if (!agent) return json({ error: "Desk not found" }, 404);
    const by = { actor: agent.name };
    const callId = agent.currentCallId;
    const needCall = () => {
      if (!callId) throw new TransitionError("There is no call on your desk.");
      return callId;
    };
    switch (body.action) {
      case "available":
        return json(await store.setAvailability(YOU.id, true));
      case "offline":
        return json(await store.setAvailability(YOU.id, false));
      case "answer":
        return json(await store.answer(YOU.id, needCall()));
      case "decline":
        return json(await store.decline(YOU.id, needCall()));
      case "hangup":
        return json(await store.complete(YOU.id, needCall()));
      case "ready":
        return json(await store.finishWrapUp(YOU.id));
      case "callback_next": {
        const cb = await store.claimCallback(YOU.id, by);
        return cb ? json(cb) : json({ error: "No callbacks are due right now." }, 404);
      }
      case "callback_reached":
      case "callback_no_answer":
        if (typeof body.callbackId !== "string") return json({ error: "callbackId is required." }, 400);
        return json(
          await store.resolveCallback(YOU.id, body.callbackId, body.action === "callback_reached" ? "reached" : "no_answer", by),
        );
      case "monitor":
        if (typeof body.callId !== "string" || !MODES.includes(body.mode as MonitorMode)) {
          return json({ error: "callId and a mode of listen, whisper or barge are required." }, 400);
        }
        return json(await store.monitor(YOU.id, body.callId, body.mode as MonitorMode, by));
      case "monitor_stop":
        return json({ stopped: await store.stopMonitoring(YOU.id, by) });
      default:
        return json({ error: "Unknown desk action." }, 400);
    }
  });
