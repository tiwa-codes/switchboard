import pg from "pg";
import { snapshot, type WallboardSnapshot } from "@switchboard/queue";
import { databaseUrl, ready, resetFloor, runtime, YOU } from "./db";
import { DEMO_LIMITS, isDemo, lastActivity, markActivity } from "./demo";
import { leases, windDown } from "./desks";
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
/** Demo housekeeping: free idle desks, pause an empty floor, reset a quiet one. */
const UPKEEP_MS = 30_000;
const PAUSE_AFTER_MS = 2 * 60_000;

class Hub {
  private listeners = new Set<Listener>();
  private client: pg.Client | null = null;
  private pending: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private last: WallboardSnapshot | null = null;
  private upkeepTimer: NodeJS.Timeout | null = null;
  private upkeeping = false;
  /** The activity time the floor was last reset for, so a quiet floor resets once, not every pass. */
  private resetFor = 0;
  floor: Floor | null = null;

  async init() {
    const rt = await ready();
    this.floor ??= new Floor(rt.store, rt.pool);
    this.floor.start(); // no-op when running; wakes a floor the demo paused
    if (isDemo() && !this.upkeepTimer) {
      this.upkeepTimer = setInterval(() => void this.upkeep(), UPKEEP_MS);
      this.upkeepTimer.unref?.();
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
    const snap = await snapshot(rt.pool);
    if (!isDemo()) return snap;
    // Unleased guest desks are empty chairs, and "you" is the local desk nobody sits at here: leave them off the board.
    const held = leases().leased();
    const seated = (id: string) => (id.startsWith("guest-") ? held.has(id) : id !== YOU.id);
    return { ...snap, agents: snap.agents.filter((a) => seated(a.id)) };
  }

  /** Demo housekeeping. Runs every UPKEEP_MS while DEMO_MODE is on. */
  async upkeep(now = Date.now()): Promise<void> {
    if (this.upkeeping || !this.floor) return;
    this.upkeeping = true;
    try {
      const { store, pool } = runtime();
      const table = leases();
      for (const id of table.idle(now)) {
        await windDown(store, pool, id);
        table.release(id);
      }
      const quiet = now - lastActivity();
      if (this.listeners.size > 0) return;
      if (quiet > PAUSE_AFTER_MS) this.floor.stop();
      if (quiet > DEMO_LIMITS.idleResetMs && this.resetFor !== lastActivity()) {
        this.resetFor = lastActivity();
        await resetFloor({ store, pool });
        this.floor.reset();
        table.clear();
      }
    } catch (err) {
      console.error("[demo] upkeep failed", err);
    } finally {
      this.upkeeping = false;
    }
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
  markActivity();
  g.__switchboardHub ??= new Hub();
  await g.__switchboardHub.init();
  return g.__switchboardHub;
}
