import { hub } from "@/lib/server/hub";
import { ready } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";
import { screenPop } from "@/lib/crm";
import { DEMO_LIMITS, isDemo, limitWrites } from "@/lib/server/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The builder's simulator hands a caller to the live queue through this route. */
export const POST = (request: Request) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const body = (await request.json()) as {
      queue?: string;
      caller?: string;
      priority?: number;
      maxWaitSeconds?: number;
      context?: Record<string, unknown>;
    };
    if (typeof body.queue !== "string" || typeof body.caller !== "string") {
      return json({ error: "queue and caller are required." }, 400);
    }
    await hub();
    const { pool, store } = await ready();
    const known = await pool.query("select 1 from sb_queues where id = $1", [body.queue]);
    if (known.rowCount === 0) {
      return json({ error: `There is no "${body.queue}" queue on the floor. Try tokens, outages or general.` }, 422);
    }
    if (isDemo()) {
      const { rows } = await pool.query("select count(*)::int as n from sb_calls where status in ('waiting', 'offered')");
      if (rows[0].n >= DEMO_LIMITS.waitingCalls) {
        return json({ error: "The demo floor is full of callers right now. Try again in a minute." }, 429);
      }
    }
    const vars: Record<string, string> = {};
    for (const [k, v] of Object.entries(body.context ?? {})) {
      if (typeof v === "string" && k.length <= 40) vars[k] = v.slice(0, 200);
    }
    const caller = body.caller.slice(0, 20);
    const context = { ...screenPop(caller, vars), source: "builder" };
    const call = await store.enqueue({
      queue: body.queue,
      caller,
      priority: Math.max(0, Math.min(9, Math.round(body.priority ?? 0))),
      maxWaitSeconds: Math.max(10, Math.min(600, Math.round(body.maxWaitSeconds ?? 120))),
      context,
    });
    return json(call, 201);
  });
