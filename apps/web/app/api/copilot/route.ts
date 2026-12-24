import { copilot, type Role } from "@/lib/server/copilot";
import { handle, json } from "@/lib/server/http";
import { limitWrites } from "@/lib/server/demo";
import { deskFor, withDesk } from "@/lib/server/desks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROLES: Role[] = ["agent", "supervisor"];

export const POST = (request: Request) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const body = (await request.json()) as { conversationId?: string; role?: string; message?: string };
    if (typeof body.conversationId !== "string" || !/^[\w-]{8,64}$/.test(body.conversationId)) {
      return json({ error: "conversationId is required." }, 400);
    }
    if (!ROLES.includes(body.role as Role)) return json({ error: "role must be agent or supervisor." }, 400);
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message || message.length > 500) return json({ error: "Ask something in 500 characters or fewer." }, 400);
    const r = deskFor(request, { lease: true });
    if (!r.desk) return json({ error: "Every demo desk is taken right now. Try again in a few minutes." }, 503);
    return withDesk(json(await copilot().ask(body.conversationId, body.role as Role, message, r.desk)), r);
  });
