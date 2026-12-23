import { TransitionError } from "@switchboard/queue";
import { ready, YOU } from "@/lib/server/db";
import { hub } from "@/lib/server/hub";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DeskAction = "available" | "offline" | "answer" | "decline" | "hangup" | "ready";

/** Controls for the human agent desk in the wallboard. */
export const POST = (request: Request) =>
  handle(async () => {
    const { action } = (await request.json()) as { action?: DeskAction };
    await hub(); // make sure the floor is running so calls get offered
    const { store } = await ready();
    const agent = await store.getAgent(YOU.id);
    if (!agent) return json({ error: "Desk not found" }, 404);
    const callId = agent.currentCallId;
    const needCall = () => {
      if (!callId) throw new TransitionError("There is no call on your desk.");
      return callId;
    };
    switch (action) {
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
      default:
        return json({ error: "Unknown desk action." }, 400);
    }
  });
