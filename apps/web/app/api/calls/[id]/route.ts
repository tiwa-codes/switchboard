import { ready } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";
import { limitWrites } from "@/lib/server/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

export const GET = (_: Request, { params }: { params: Promise<{ id: string }> }) =>
  handle(async () => {
    const { id } = await params;
    if (!UUID.test(id)) return json({ error: "Not found" }, 404);
    const { pool } = await ready();
    const { rows } = await pool.query(
      `select c.id, c.status, c.queue, c.enqueued_at, a.name as agent_name,
              (select count(*)::int from sb_calls w
                where w.status = 'waiting' and w.queue = c.queue
                  and (w.priority > c.priority or (w.priority = c.priority and w.enqueued_at < c.enqueued_at))) as ahead
         from sb_calls c left join sb_agents a on a.id = c.agent_id where c.id = $1`,
      [id],
    );
    if (!rows[0]) return json({ error: "Not found" }, 404);
    return json(rows[0]);
  });

/** Caller hung up. */
export const DELETE = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  handle(async () => {
    const limited = limitWrites(request);
    if (limited) return limited;
    const { id } = await params;
    if (!UUID.test(id)) return json({ error: "Not found" }, 404);
    const { store } = await ready();
    return json({ call: await store.abandon(id) });
  });
