import { runtime as db } from "@/lib/server/db";
import { isDemo } from "@/lib/server/demo";
import { handle, json } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * For the host's health check: answers once the database is migrated and
 * seeded. It skips ready() on purpose, so health checks don't count as a
 * visitor and keep an idle demo from resetting.
 */
export const GET = () =>
  handle(async () => {
    const { pool, ready } = db();
    await ready;
    await pool.query("select 1");
    return json({ ok: true, demo: isDemo() });
  });
