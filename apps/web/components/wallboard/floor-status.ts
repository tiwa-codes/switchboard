import type { AgentView, CallView, QueueStats, WallboardSnapshot } from "@switchboard/queue";

/** What the floor needs from you right now, worked out from a snapshot. Pure, so it can be tested without a browser. */

export interface RankedCall {
  call: CallView;
  queue: QueueStats;
  wait: number;
  /** Seconds past the queue's target. Negative while the caller is still inside it. */
  over: number;
}

type Since = (iso: string) => number;

/** Callers nobody is picking up yet, the most overdue first. */
export function rankWaiting(snap: Pick<WallboardSnapshot, "waiting" | "queues">, since: Since): RankedCall[] {
  return snap.waiting
    .filter((c) => c.status === "waiting")
    .flatMap((call) => {
      const queue = snap.queues.find((q) => q.id === call.queue);
      if (!queue) return [];
      const wait = since(call.enqueuedAt);
      return [{ call, queue, wait, over: wait - queue.slaSeconds }];
    })
    .sort((a, b) => b.over - a.over || b.call.priority - a.call.priority);
}

export function floorStatus(
  snap: Pick<WallboardSnapshot, "waiting" | "queues" | "agents">,
  since: Since,
  myId: string | null,
): { headline: string; detail: string } {
  const ranked = rankWaiting(snap, since);
  const others = snap.agents.filter((a) => a.id !== myId && a.status !== "offline");
  const top = ranked[0];
  if (!top) return { headline: "Nobody is waiting", detail: staffing(others) };
  if (top.over <= 0) {
    const n = ranked.length;
    return { headline: "Every caller is inside target", detail: `${capital(words(n))} ${n === 1 ? "caller is" : "callers are"} waiting. ${staffing(others)}` };
  }
  return {
    headline: `${top.queue.label} needs someone now`,
    detail: `${callerName(top.call)} has waited ${clock(top.wait)} against a ${top.queue.slaSeconds} second target. ${staffing(
      others.filter((a) => a.queues.includes(top.queue.id)),
      top.queue.label,
    )}`,
  };
}

/** Who could help. Given a queue, pass only the agents who serve it: someone free elsewhere can't take the call. */
function staffing(agents: Pick<AgentView, "status">[], queue?: string): string {
  const n = agents.length;
  const free = agents.filter((a) => a.status === "available").length;
  const on = queue ? ` on ${queue}` : "";
  if (n === 0) return queue ? `No other agent serves ${queue} right now.` : "No other agents are logged in.";
  if (n === 1) return `The only agent${on} is ${free ? "free" : "busy"}.`;
  if (free === 0) return n === 2 ? `Both agents${on} are busy.` : `All ${words(n)} agents${on} are busy.`;
  return `${capital(words(free))} of ${words(n)} agents${on} ${free === 1 ? "is" : "are"} free.`;
}

/** The customer's name when the number is on record, otherwise the number. */
export function callerName(c: { caller: string; context?: Record<string, string> }): string {
  return c.context?.customerName || phone(c.caller);
}

/** Nigerian numbers read the way people say them. Anything else is left alone. */
export function phone(raw: string): string {
  const m = /^\+234(\d{3})(\d{3})(\d{4})$/.exec(raw);
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : raw;
}

export function history(earlier: number | undefined): string {
  if (!earlier) return "First call this week";
  if (earlier === 1) return "Called once already this week";
  return `Called ${earlier === 2 ? "twice" : `${words(earlier)} times`} already this week`;
}

export function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const words = (n: number) => WORDS[n] ?? String(n);
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
