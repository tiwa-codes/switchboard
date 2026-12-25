"use client";

import type { AgentView, CallView, MonitorView, QueueStats, TimelineView, WallboardSnapshot } from "@switchboard/queue";
import { useEffect, useState, type CSSProperties } from "react";
import { Copilot } from "./copilot";
import { Desk } from "./desk";
import { deskAction } from "./desk-api";
import { callerName, clock, floorStatus, phone, rankWaiting } from "./floor-status";
import { Activity } from "./panels";
import { STATUS } from "./status";
import { useMyDesk } from "./use-desk";
import { useWallboard } from "./use-wallboard";

const QUEUE_COLOR: Record<string, string> = { tokens: "#2d5bd7", outages: "#8c3f86", general: "#0f776d" };
const SPARE_COLORS = ["#a35a00", "#4b5cc4", "#5d6b2f"];
const colorOf = (queues: QueueStats[], id: string) =>
  QUEUE_COLOR[id] ?? SPARE_COLORS[Math.max(0, queues.findIndex((q) => q.id === id)) % SPARE_COLORS.length]!;

/** Callers drawn per queue before the rest are counted. Keeps the board still when calls pour in. */
const LANE_ROWS = 3;
const CARD = "rounded-2xl bg-panel px-6 pb-4 pt-5";

type Since = (iso: string) => number;

export function Wallboard() {
  const { snap, conn, since } = useWallboard();
  const desk = useMyDesk();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  if (!snap) {
    return (
      <main className="grid min-h-[70dvh] place-items-center p-8">
        <div className="max-w-md">
          <h1 className="text-3xl font-semibold tracking-tight">{conn === "offline" ? "The floor is offline" : "Connecting to the floor"}</h1>
          <p className="mt-3 text-lg text-dim">
            {conn === "offline" ? (
              <>
                It needs Postgres. Run <code className="rounded bg-panel px-1.5 py-0.5 text-base text-ink">pnpm db:up</code> and reload. The call
                flow builder works without it.
              </>
            ) : (
              "This takes a moment."
            )}
          </p>
        </div>
      </main>
    );
  }

  const totals = totalsOf(snap);
  const you = desk.id ? snap.agents.find((a) => a.id === desk.id) : undefined;
  const myMonitor = you ? snap.monitors.find((m) => m.supervisorId === you.id) : undefined;
  const canTake = !!you && !myMonitor && (you.status === "available" || you.status === "offline");
  const canMonitor = you?.role === "supervisor" && you.status !== "on_call" && you.status !== "ringing";
  const status = floorStatus(snap, since, you?.id ?? null);
  const top = rankWaiting(snap, since)[0];
  const take = async (callId: string) => setError(await deskAction("take", { callId }));

  return (
    <div className="flex items-start">
      <main className="@container mx-auto min-w-0 max-w-[1560px] flex-1 px-4 pb-10 pt-4 sm:px-8" data-testid="wallboard">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="flex items-center gap-2 font-medium" style={{ color: conn === "live" ? "var(--color-live)" : "var(--color-alert)" }}>
            <span className="size-2 rounded-full bg-current" />
            {conn === "live" ? "Live" : "Reconnecting"}
          </p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Traffic />
            {!asking && (
              <button
                className="h-10 rounded-[10px] bg-desk px-5 font-semibold text-white transition hover:bg-desk-2"
                onClick={() => setAsking(true)}
                aria-expanded={false}
                data-testid="copilot-toggle"
              >
                Ask the floor
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 grid gap-5 @4xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-5">
            <section className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5 pb-2 pt-3">
              <div className="min-h-[104px] min-w-0 flex-[1_1_420px]">
                <h1 className="text-balance text-4xl font-semibold leading-[1.08] tracking-[-0.03em] sm:text-[44px]" data-testid="floor-headline">
                  {status.headline}
                </h1>
                <p className="mt-2.5 max-w-[56ch] text-lg leading-snug text-dim">{status.detail}</p>
              </div>
              <dl className="flex gap-7">
                <Stat label="Waiting" value={String(totals.waiting)} testId="kpi-waiting" />
                <Stat label="In target" value={totals.sl === null ? "None yet" : `${Math.round(totals.sl * 100)}%`} />
                <Stat label="Answered" value={String(totals.answered)} />
                <Stat label="Lost" value={String(totals.lost)} />
              </dl>
            </section>

            <Waiting snap={snap} since={since} canTake={canTake} onTake={take} error={error} />

            <section className={CARD}>
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4">
                <h2 className="text-xl font-semibold tracking-tight">Agents, last {snap.timelineMinutes} minutes</h2>
                <p className="hidden text-dim @xl:block">Each block is a call</p>
              </div>
              <div>
                <div>
                  {snap.agents.map((a) => (
                    <AgentRow
                      key={a.id}
                      agent={a}
                      mine={a.id === you?.id}
                      queues={snap.queues}
                      calls={snap.timeline.filter((t) => t.agentId === a.id)}
                      windowSeconds={snap.timelineMinutes * 60}
                      since={since}
                      monitor={snap.monitors.find((m) => m.agentId === a.id)}
                      canMonitor={canMonitor && a.id !== you?.id}
                    />
                  ))}
                  <div className="hidden grid-cols-[104px_minmax(0,1fr)_220px] border-t border-rail pt-2 @xl:grid text-[13px] text-dim">
                    <span />
                    <span className="flex justify-between">
                      <span>{snap.timelineMinutes} min ago</span>
                      <span>Now</span>
                    </span>
                    <span />
                  </div>
                </div>
              </div>
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-5">
          <Desk
            agent={you}
            next={top}
            monitor={myMonitor}
            watchedName={snap.agents.find((a) => a.id === myMonitor?.agentId)?.name ?? null}
            queues={snap.queues}
            callbacks={snap.callbacks}
            since={since}
            onTake={take}
            note={desk.note}
          />
          <Activity audit={snap.audit} since={since} />
          </div>
        </div>

        <Recent calls={snap.recent} queues={snap.queues} />
      </main>
      <Copilot open={asking} onClose={() => setAsking(false)} />
    </div>
  );
}

function totalsOf(s: WallboardSnapshot) {
  const sum = (f: (q: QueueStats) => number) => s.queues.reduce((n, q) => n + f(q), 0);
  const answered = sum((q) => q.answeredToday);
  const lost = sum((q) => q.abandonedToday + q.overflowedToday);
  const withinSla = sum((q) => (q.serviceLevel ?? 0) * (q.answeredToday + q.abandonedToday + q.overflowedToday));
  return { waiting: sum((q) => q.waiting), sl: answered + lost === 0 ? null : withinSla / (answered + lost), answered, lost };
}

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="text-dim">{label}</dt>
      <dd className="text-[28px] font-semibold leading-tight tracking-tight tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function Waiting({
  snap,
  since,
  canTake,
  onTake,
  error,
}: {
  snap: WallboardSnapshot;
  since: Since;
  canTake: boolean;
  onTake: (callId: string) => void;
  error: string | null;
}) {
  const longest = Math.max(0, ...snap.waiting.map((c) => since(c.enqueuedAt)));
  // Two fixed scales, so bars grow steadily instead of the axis sliding under them.
  const span = longest > 85 ? 180 : 90;
  const ticks = [0, 1, 2, 3].map((i) => (span / 3) * i);
  return (
    <section className={CARD}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="text-xl font-semibold tracking-tight">Waiting now</h2>
        <p className={error ? "font-medium text-alert" : "text-dim"} role={error ? "alert" : undefined}>
          {error ?? "Red is time past the queue’s target"}
        </p>
      </div>
      <div>
        <div>
          {snap.queues.map((q) => (
            <Lane
              key={q.id}
              queue={q}
              color={colorOf(snap.queues, q.id)}
              calls={snap.waiting.filter((c) => c.queue === q.id)}
              span={span}
              since={since}
              canTake={canTake}
              onTake={onTake}
            />
          ))}
          <div className="hidden grid-cols-[116px_minmax(0,1fr)_84px] border-t @xl:grid border-rail pt-2 text-[13px] tabular-nums text-dim">
            <span />
            <span className="relative h-5">
              {ticks.map((t, i) => (
                <span key={t} className="absolute" style={i === 3 ? { right: 0 } : { left: `${(t / span) * 100}%` }}>
                  {clock(t)}
                </span>
              ))}
            </span>
            <span />
          </div>
        </div>
      </div>
    </section>
  );
}

function Lane({
  queue,
  color,
  calls,
  span,
  since,
  canTake,
  onTake,
}: {
  queue: QueueStats;
  color: string;
  calls: CallView[];
  span: number;
  since: Since;
  canTake: boolean;
  onTake: (callId: string) => void;
}) {
  const more = calls.length - LANE_ROWS;
  const target = Math.min(100, (queue.slaSeconds / span) * 100);
  return (
    <div className="border-t border-rail @xl:grid @xl:grid-cols-[116px_minmax(0,1fr)]" data-testid={`lane-${queue.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 pt-3.5 @xl:block @xl:pb-3.5">
        <p className="flex items-center gap-2 text-base font-semibold">
          <span className="size-2.5 rounded-[3px]" style={{ background: color }} />
          {queue.label}
        </p>
        <p className="mt-0.5 text-sm text-dim">{queue.slaSeconds}s target</p>
        {more > 0 && <p className="mt-0.5 text-sm font-semibold text-alert">{more} more waiting</p>}
      </div>
      <div className="relative py-2 @xl:min-h-[96px]">
        <div className="absolute inset-y-0 left-0 right-[84px] hidden @xl:block" aria-hidden>
          <div className="absolute inset-y-0 border-l-2 border-dashed border-rail-hi" style={{ left: `${target}%` }} />
        </div>
        {calls.length === 0 && (
          <p className="relative flex h-10 items-center text-dim">
            <span className="bg-panel pr-3">Nobody waiting</span>
          </p>
        )}
        {calls.slice(0, LANE_ROWS).map((c) => (
          <WaitingRow key={c.id} call={c} queue={queue} color={color} span={span} target={target} wait={since(c.enqueuedAt)} canTake={canTake} onTake={onTake} />
        ))}
      </div>
    </div>
  );
}

function WaitingRow({
  call,
  queue,
  color,
  span,
  target,
  wait,
  canTake,
  onTake,
}: {
  call: CallView;
  queue: QueueStats;
  color: string;
  span: number;
  target: number;
  wait: number;
  canTake: boolean;
  onTake: (callId: string) => void;
}) {
  const end = Math.min(100, (wait / span) * 100);
  const late = wait > queue.slaSeconds;
  const offered = call.status === "offered";
  const inside = end > 60;
  const name = callerName(call);
  const grow = "absolute bottom-0 h-3 transition-[width] @xl:h-7 duration-1000 ease-linear motion-reduce:transition-none";
  return (
    <div className="grid h-12 grid-cols-[minmax(0,1fr)_72px] items-center gap-3 @xl:h-10">
      <div className="relative h-10 @xl:h-7">
        <div className={`${grow} left-0 ${late ? "rounded-l-md" : "rounded-md"}`} style={{ width: `${Math.min(end, target)}%`, background: color }} />
        <div className={`${grow} rounded-r-md bg-alert`} style={{ left: `${target}%`, width: `${Math.max(0, end - target)}%` }} />
        <p
          className={`absolute left-0 top-0 flex h-6 items-center gap-2.5 whitespace-nowrap tabular-nums @xl:h-7 ${
            inside ? "@xl:left-auto @xl:right-[var(--at)] @xl:pr-3 @xl:text-white" : "@xl:left-[var(--at)] @xl:ml-2.5 @xl:bg-panel @xl:pr-2"
          } transition-[left,right] duration-1000 ease-linear motion-reduce:transition-none`}
          style={{ "--at": `${inside ? 100 - end : end}%` } as CSSProperties}
        >
          <span className="font-semibold">{name}</span>
          <span>{clock(wait)}</span>
          {offered && <span className={inside ? "" : "text-dim"}>ringing {call.agentName === "You" ? "you" : call.agentName}</span>}
        </p>
      </div>
      {!offered && (
        <button className="fbtn h-9 px-0" disabled={!canTake} onClick={() => onTake(call.id)} aria-label={`Take the call from ${name}`} data-testid="take">
          Take
        </button>
      )}
    </div>
  );
}

function AgentRow({
  agent,
  mine,
  queues,
  calls,
  windowSeconds,
  since,
  monitor,
  canMonitor,
}: {
  agent: AgentView;
  mine: boolean;
  queues: QueueStats[];
  calls: TimelineView[];
  windowSeconds: number;
  since: Since;
  monitor: MonitorView | undefined;
  canMonitor: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const at = (iso: string) => Math.max(0, 100 - (since(iso) / windowSeconds) * 100);
  const offline = agent.status === "offline";
  const doing = agent.call && agent.status === "on_call" ? (queues.find((q) => q.id === agent.call!.queue)?.label ?? agent.call.queue) : STATUS[agent.status].label;
  return (
    <div className="grid h-12 grid-cols-[84px_minmax(0,1fr)] items-center @xl:grid-cols-[104px_minmax(0,1fr)_220px] border-t border-rail" data-testid={`agent-${agent.id}`}>
      <p className={`truncate pr-3 text-base font-semibold ${offline ? "text-dim" : ""}`}>{mine ? "You" : agent.name}</p>
      <div className="relative hidden h-6 overflow-hidden rounded-[5px] bg-deck @xl:block">
        {calls.map((c) => {
          const left = at(c.start);
          const right = c.end ? at(c.end) : 100;
          return (
            <span
              key={c.callId}
              className="absolute inset-y-0 rounded-[3px]"
              style={{ left: `${left}%`, width: `max(3px, calc(${right - left}% - 1px))`, background: colorOf(queues, c.queue) }}
            />
          );
        })}
      </div>
      <div className="flex items-center gap-3 pl-4">
        <p className="min-w-0 flex-1 truncate" title={error ?? undefined}>
          {error ? (
            <span className="text-alert">{error}</span>
          ) : monitor ? (
            <span className="font-semibold">{monitor.supervisorName} listening in</span>
          ) : (
            <span className={agent.status === "available" ? "font-semibold text-live" : "text-dim"}>{doing}</span>
          )}
        </p>
        <p className={`tabular-nums ${offline ? "text-dim" : "font-semibold"}`}>{offline ? "" : clock(since(agent.statusSince))}</p>
        <span className="w-[68px]">
          {agent.status === "on_call" && agent.call && canMonitor && !monitor && (
            <button
              className="fbtn h-8 w-full px-0 text-sm"
              onClick={async () => setError(await deskAction("monitor", { callId: agent.call!.id, mode: "listen" }))}
              aria-label={`Listen to ${agent.name}'s call`}
            >
              Listen
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

const OUTCOME: Record<string, string> = { connected: "Talking", completed: "Finished", abandoned: "Hung up", overflowed: "Waited too long" };

function Recent({ calls, queues }: { calls: CallView[]; queues: QueueStats[] }) {
  return (
    <section className={`${CARD} mt-5`}>
      <h2 className="mb-3 text-xl font-semibold tracking-tight">Recent calls</h2>
      {calls.length === 0 && <p className="border-t border-rail py-3 text-dim">Nothing yet</p>}
      <ul className="grid gap-x-12 @3xl:grid-cols-2">
        {calls.slice(0, 8).map((c) => (
          <li key={c.id} className="grid grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-x-3 border-t @xl:grid-cols-[10px_minmax(0,1fr)_auto_112px] border-rail py-2.5 tabular-nums">
            <span className="size-2.5 rounded-[3px]" style={{ background: colorOf(queues, c.queue) }} title={c.queue} />
            <span className="truncate font-medium">{phone(c.caller)}</span>
            <span className="hidden text-dim @xl:block">waited {clock(c.waitSeconds)}</span>
            <span className={`text-right ${c.status === "abandoned" || c.status === "overflowed" ? "font-medium text-alert" : ""}`}>
              {OUTCOME[c.status] ?? c.status}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const LEVELS = ["off", "steady", "busy", "surge"] as const;

function Traffic() {
  const [level, setLevel] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/traffic")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => b && setLevel(b.level))
      .catch(() => {});
  }, []);
  const choose = async (next: string) => {
    setLevel(next);
    await fetch("/api/traffic", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level: next }) }).catch(() => {});
  };
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="text-dim">Simulated calls</span>
      <div className="flex rounded-[10px] bg-rail p-1" role="radiogroup" aria-label="Simulated calls">
        {LEVELS.map((l) => (
          <button
            key={l}
            role="radio"
            aria-checked={level === l}
            onClick={() => choose(l)}
            className={`h-8 rounded-[7px] px-3.5 font-medium capitalize transition ${level === l ? "bg-panel text-ink" : "text-dim hover:text-ink"}`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}
