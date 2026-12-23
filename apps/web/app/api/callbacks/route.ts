import { ready } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The builder's simulated voicemail asks for a callback through here. */
export const POST = (request: Request) =>
  handle(async () => {
    const body = (await request.json()) as { caller?: string; queue?: string };
    if (typeof body.caller !== "string" || !/^\+?[0-9]{5,15}$/.test(body.caller)) {
      return json({ error: "A caller number is required." }, 400);
    }
    const { store, pool } = await ready();
    const queue = typeof body.queue === "string" ? body.queue : "general";
    const known = await pool.query("select 1 from sb_queues where id = $1", [queue]);
    const cb = await store.requestCallback({ caller: body.caller, queue: known.rowCount ? queue : "general", reason: "voicemail" });
    return json({ callback: cb, merged: cb === null }, 201);
  });
