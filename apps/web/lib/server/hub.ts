import pg from "pg";
import { snapshot, type WallboardSnapshot } from "@switchboard/queue";
import { databaseUrl, ready } from "./db";
import { Floor } from "./floor";

type Listener = (snap: WallboardSnapshot) => void;

/**
 * Turns Postgres notifications into wallboard snapshots.
 *
 * One LISTEN connection per server process. Bursts of changes (a busy tick
 * can touch dozens of rows) are coalesced into at most one snapshot every
 * THROTTLE_MS, and a heartbeat keeps idle streams alive through proxies.
 */
const THROTTLE_MS = 150;
const HEARTBEAT_MS = 5000;

class Hub {
  private listeners = new Set<Listener>();
  private client: pg.Client | null = null;
  private pending: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private last: WallboardSnapshot | null = null;
  floor: Floor | null = null;

  async init() {
    const rt = await ready();
    if (!this.floor) {
      this.floor = new Floor(rt.store, rt.pool);
      this.floor.start();
    }
    if (!this.client) await this.connect();
    if (!this.heartbeat) {
      this.heartbeat = setInterval(() => this.listeners.size && this.schedule(), HEARTBEAT_MS);
      this.heartbeat.unref?.();
    }
  }

  private async connect() {
    const client = new pg.Client({ connectionString: databaseUrl() });
    this.client = client;
    client.on("notification", () => this.schedule());
    client.on("error", (err) => {
      console.error("[hub] listen connection lost, reconnecting", err.message);
      this.client = null;
      setTimeout(() => void this.connect().catch(() => {}), 1000);
    });
    await client.connect();
    await client.query("listen switchboard");
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    if (this.last) fn(this.last);
    this.schedule();
    return () => this.listeners.delete(fn);
  }

  async current(): Promise<WallboardSnapshot> {
    const rt = await ready();
    return snapshot(rt.pool);
  }

  private schedule() {
    if (this.pending || this.listeners.size === 0) return;
    this.pending = setTimeout(async () => {
      this.pending = null;
      try {
        const snap = await this.current();
        this.last = snap;
        for (const fn of this.listeners) fn(snap);
      } catch (err) {
        console.error("[hub] snapshot failed", err);
      }
    }, THROTTLE_MS);
  }
}

const g = globalThis as unknown as { __switchboardHub?: Hub };

export async function hub(): Promise<Hub> {
  g.__switchboardHub ??= new Hub();
  await g.__switchboardHub.init();
  return g.__switchboardHub;
}
