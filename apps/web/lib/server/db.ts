import pg from "pg";
import { QueueStore } from "@switchboard/queue";
import { demoFlow, type FlowGraph } from "@switchboard/engine";
import { GUEST_DESKS, isDemo, markActivity } from "./demo";

/** Tables the web app owns on top of the queue engine's schema. */
const APP_SCHEMA = /* sql */ `
create table if not exists sb_flows (
  id           text primary key,
  graph        jsonb not null,
  published_at timestamptz not null default now()
);

-- One row per live phone call walking an IVR. The graph is copied in at the
-- start of the call so publishing a new flow never breaks a call in progress.
create table if not exists sb_ivr_sessions (
  id         text primary key,
  graph      jsonb not null,
  session    jsonb not null,
  call_id    uuid references sb_calls(id),
  updated_at timestamptz not null default now()
);
`;

export const QUEUES = [
  { id: "tokens", label: "Tokens", slaSeconds: 20, position: 0 },
  { id: "outages", label: "Outages", slaSeconds: 15, position: 1 },
  { id: "general", label: "General", slaSeconds: 30, position: 2 },
];

/** Simulated colleagues. Names are made up for the demo. */
export const BOTS = [
  { id: "bot-ada", name: "Ada", queues: ["tokens", "general"] },
  { id: "bot-tunde", name: "Tunde", queues: ["outages", "general"] },
  { id: "bot-ngozi", name: "Ngozi", queues: ["tokens", "outages"] },
  { id: "bot-ibrahim", name: "Ibrahim", queues: ["general"] },
  { id: "bot-kemi", name: "Kemi", queues: ["tokens", "outages", "general"] },
];

/** The person using the demo gets a desk of their own. */
export const YOU = { id: "you", name: "You", queues: ["tokens", "outages", "general"], role: "supervisor" as const };

interface Runtime {
  pool: pg.Pool;
  store: QueueStore;
  ready: Promise<void>;
}

const g = globalThis as unknown as { __switchboard?: Runtime };

export function databaseUrl(): string {
  return process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/switchboard";
}

/**
 * One pool per server process, kept on globalThis so hot reload in dev does
 * not leak connections.
 */
export function runtime(): Runtime {
  if (!g.__switchboard) {
    const pool = new pg.Pool({ connectionString: databaseUrl(), max: Number(process.env.PG_POOL_MAX ?? 15) });
    const store = new QueueStore(pool);
    const ready = (async () => {
      await store.migrate();
      await pool.query(APP_SCHEMA);
      for (const q of QUEUES) await store.upsertQueue(q);
      for (const b of BOTS) await store.upsertAgent({ ...b, isBot: true });
      // In demo mode visitors lease guest desks instead of sharing "you".
      await seedHumanDesks(store, pool);
      // Bots start logged out; the floor logs them in when traffic runs.
      await pool.query("update sb_agents set status = 'offline', current_call_id = null where is_bot and status = 'available'");
      await pool.query(
        "insert into sb_flows (id, graph) values ('published', $1) on conflict (id) do nothing",
        [JSON.stringify(demoFlow)],
      );
    })();
    ready.catch(() => {
      // Let the next request try again instead of caching a failed boot.
      g.__switchboard = undefined;
    });
    g.__switchboard = { pool, store, ready };
  }
  return g.__switchboard;
}

export async function ready(): Promise<Runtime> {
  markActivity();
  const rt = runtime();
  await rt.ready;
  return rt;
}

export async function publishedFlow(pool: pg.Pool): Promise<FlowGraph> {
  const { rows } = await pool.query("select graph from sb_flows where id = 'published'");
  return (rows[0]?.graph as FlowGraph | undefined) ?? demoFlow;
}

/**
 * Put the floor back to how a fresh start finds it: no calls, callbacks,
 * monitors or audit trail, the seeded staff on their original queues and
 * logged out, and the sample flow on the line. The demo uses this when it has
 * been idle for a while.
 */
export async function resetFloor(rt: Pick<Runtime, "pool" | "store">): Promise<void> {
  const { pool, store } = rt;
  await pool.query("truncate sb_ivr_sessions, sb_callbacks, sb_monitors, sb_audit, sb_calls cascade");
  await pool.query("update sb_agents set status = 'offline', current_call_id = null, status_since = now()");
  for (const b of BOTS) await store.upsertAgent({ ...b, isBot: true });
  await seedHumanDesks(store, pool);
  await pool.query(
    `insert into sb_flows (id, graph, published_at) values ('published', $1, now())
     on conflict (id) do update set graph = excluded.graph, published_at = now()`,
    [JSON.stringify(demoFlow)],
  );
}

/** Locally there is one human desk, "you". The demo has guest desks instead, so "you" would sit there unused. */
async function seedHumanDesks(store: QueueStore, pool: pg.Pool): Promise<void> {
  if (!isDemo()) {
    await store.upsertAgent({ ...YOU, isBot: false });
    return;
  }
  for (const d of GUEST_DESKS) await store.upsertAgent({ ...d, isBot: false });
  // A database that started outside demo mode still has "you". Leave its history alone and only take it off the floor.
  await pool.query("update sb_agents set status = 'offline', current_call_id = null where id = $1", [YOU.id]);
}
