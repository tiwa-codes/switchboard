import { TransitionError, type Agent, type QueueStore } from "@switchboard/queue";
import type pg from "pg";
import { screenPop } from "../crm";

/**
 * The simulated call centre floor.
 *
 * Bots play agents with human-ish timings, an arrival process generates
 * callers, impatient callers hang up, and calls that wait too long overflow.
 * Everything goes through the same QueueStore API a real deployment would
 * use, so the wallboard is showing the real engine at work, not an animation.
 *
 * With traffic off the bots log out, so the floor is yours alone.
 */

export type TrafficLevel = "off" | "steady" | "busy" | "surge";

/** Mean arrivals per minute for each level. */
export const TRAFFIC_RATES: Record<TrafficLevel, number> = { off: 0, steady: 8, busy: 18, surge: 40 };

const TICK_MS = 500;
const HUMAN_RING_SECONDS = 20;
const HUMAN_WRAP_SECONDS = 45;

const QUEUE_MIX = [
  { queue: "tokens", weight: 5, priority: 1 },
  { queue: "outages", weight: 3, priority: 2 },
  { queue: "general", weight: 2, priority: 0 },
];

const rand = (min: number, max: number) => min + Math.random() * (max - min);

/** Knuth's method. Fine for the small means used here. */
export function poisson(mean: number, random: () => number = Math.random): number {
  if (mean <= 0) return 0;
  const limit = Math.exp(-mean);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= random();
  } while (p > limit);
  return k - 1;
}

export function fakeCaller(): string {
  const prefix = ["803", "805", "806", "807", "808", "810", "813", "816", "903", "906"][Math.floor(Math.random() * 10)];
  const rest = Math.floor(rand(0, 9_999_999)).toString().padStart(7, "0");
  return `+234${prefix}${rest}`;
}

function pickQueue() {
  const total = QUEUE_MIX.reduce((s, q) => s + q.weight, 0);
  let roll = Math.random() * total;
  for (const q of QUEUE_MIX) {
    roll -= q.weight;
    if (roll <= 0) return q;
  }
  return QUEUE_MIX[0]!;
}

export class Floor {
  level: TrafficLevel = "steady";
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** When each agent's current step is due, keyed by agent, state and call. */
  private due = new Map<string, number>();
  /** How long each generated caller is willing to wait, by call id. */
  private patience = new Map<string, number>();

  constructor(
    private readonly store: QueueStore,
    private readonly pool: pg.Pool,
    /** Tests turn generated callers off to control exactly who calls. */
    private readonly opts: { arrivals?: boolean } = {},
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Forget timers and patience after the database was reset under us. */
  reset() {
    this.due.clear();
    this.patience.clear();
    this.level = "steady";
  }

  async tick(): Promise<void> {
    if (this.busy) return; // never overlap ticks
    this.busy = true;
    try {
      await this.arrivals();
      await this.callersGiveUp();
      await this.store.sweepOverflow();
      await this.staff();
      for (const offer of await this.store.dispatch()) this.patience.delete(offer.callId);
      await this.work();
    } catch (err) {
      console.error("[floor] tick failed", err);
    } finally {
      this.busy = false;
    }
  }

  private async arrivals() {
    if (this.opts.arrivals === false) return;
    const mean = (TRAFFIC_RATES[this.level] / 60) * (TICK_MS / 1000);
    const n = poisson(mean);
    for (let i = 0; i < n; i++) {
      const pick = pickQueue();
      const caller = fakeCaller();
      const vars: Record<string, string> = {};
      if (pick.queue === "tokens") vars.meterNumber = Math.floor(rand(1e10, 9.9e10)).toString();
      const call = await this.store.enqueue({
        queue: pick.queue,
        caller,
        priority: pick.priority,
        maxWaitSeconds: 75,
        context: { ...screenPop(caller, vars), ...vars, source: "traffic" },
      });
      // Most callers would rather wait than hang up; some won't.
      this.patience.set(call.id, Date.now() + rand(25, 140) * 1000);
    }
  }

  private async callersGiveUp() {
    if (this.patience.size === 0) return;
    const now = Date.now();
    for (const [callId, deadline] of this.patience) {
      if (deadline > now) continue;
      this.patience.delete(callId);
      await this.store.abandon(callId); // no-op if the call already reached an agent
    }
  }

  /** Bots log in while traffic runs and log out (after finishing their call) when it stops. */
  private async staff() {
    const on = this.level !== "off";
    await this.pool.query(
      `update sb_agents set status = $1, status_since = now()
        where is_bot and status = $2`,
      on ? ["available", "offline"] : ["offline", "available"],
    );
  }

  private async work() {
    const { rows } = await this.pool.query("select * from sb_agents where status in ('ringing', 'on_call', 'wrap_up')");
    const agents: Agent[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      statusSince: r.status_since,
      queues: r.queues,
      currentCallId: r.current_call_id,
      isBot: r.is_bot,
      role: r.role,
    }));
    const now = Date.now();
    for (const agent of agents) {
      try {
        await (agent.isBot ? this.bot(agent, now) : this.human(agent, now));
      } catch (err) {
        // A caller hanging up mid-step is normal on a busy floor.
        if (!(err instanceof TransitionError)) throw err;
        this.clear(agent.id);
      }
    }
  }

  private async bot(agent: Agent, now: number) {
    switch (agent.status) {
      case "ringing":
        if (this.isDue(agent, now, rand(1.2, 3))) await this.store.answer(agent.id, agent.currentCallId!);
        return;
      case "on_call":
        if (this.isDue(agent, now, rand(10, 30))) await this.store.complete(agent.id, agent.currentCallId!);
        return;
      case "wrap_up":
        if (this.isDue(agent, now, rand(2, 5))) {
          await this.store.finishWrapUp(agent.id);
          if (this.level === "off") await this.store.setAvailability(agent.id, false);
        }
        return;
    }
  }

  /** Human desks are driven from the browser. The floor only handles timeouts. */
  private async human(agent: Agent, now: number) {
    if (agent.status === "ringing" && this.isDue(agent, now, HUMAN_RING_SECONDS)) {
      // An unanswered offer goes back to the queue and the desk goes not ready,
      // the way most contact centre software treats a missed call.
      await this.store.decline(agent.id, agent.currentCallId!);
      await this.store.setAvailability(agent.id, false);
    } else if (agent.status === "wrap_up" && this.isDue(agent, now, HUMAN_WRAP_SECONDS)) {
      await this.store.finishWrapUp(agent.id);
    }
  }

  /** First call starts a timer for this agent's current step; later calls report if it has expired. */
  private isDue(agent: Agent, now: number, seconds: number): boolean {
    const key = `${agent.id}:${agent.status}:${agent.currentCallId ?? ""}`;
    for (const k of this.due.keys()) if (k.startsWith(`${agent.id}:`) && k !== key) this.due.delete(k);
    const due = this.due.get(key);
    if (due === undefined) {
      this.due.set(key, now + seconds * 1000);
      return false;
    }
    if (now < due) return false;
    this.due.delete(key);
    return true;
  }

  private clear(agentId: string) {
    for (const k of this.due.keys()) if (k.startsWith(`${agentId}:`)) this.due.delete(k);
  }
}
