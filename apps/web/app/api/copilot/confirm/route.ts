import { copilot, type Role } from "@/lib/server/copilot";
import { handle, json } from "@/lib/server/http";
import { limitWrites } from "@/lib/server/demo";
import { deskFor } from "@/lib/server/desks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The only way a copilot proposal runs: a person pressing Confirm (or Cancel) on its card. */
export const POST = (request: Request) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const body = (await request.json()) as { proposalId?: string; conversationId?: string; role?: string; cancel?: boolean };
    if (typeof body.proposalId !== "string" || typeof body.conversationId !== "string") {
      return json({ error: "proposalId and conversationId are required." }, 400);
    }
    if (body.cancel) return json({ cancelled: copilot().cancel(body.proposalId, body.conversationId) });
    if (body.role !== "agent" && body.role !== "supervisor") return json({ error: "role is required." }, 400);
    const { desk } = deskFor(request, { lease: false });
    if (!desk) return json({ error: "Your demo desk timed out. Reload the page to get a new one." }, 409);
    return json(await copilot().confirm(body.proposalId, body.conversationId, body.role as Role, desk));
  });
