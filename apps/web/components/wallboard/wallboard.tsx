"use client";

import type { AgentView, CallView, MonitorView, QueueStats, WallboardSnapshot } from "@switchboard/queue";
import { useEffect, useState } from "react";
import { Copilot } from "./copilot";
import { Desk } from "./desk";
import { deskAction } from "./desk-api";
import { Activity, Callbacks } from "./panels";
import { STATUS } from "./status";
import { useMyDesk } from "./use-desk";
import { clock, useWallboard } from "./use-wallboard";



const QUEUE_COLOR: Record<string, string> = { tokens: "#49d3ff", outages: "#ff8a3d", general: "#a98bff" };

export function Wallboard() {
  const { snap, conn, since } = useWallboard();
  const desk = useMyDesk();

  if (!snap) {
    return (
      <main className="grid h-[calc(100dvh-3rem)] place-items-center p-6 text-center">
        <div className="bezel max-w-md p-6">
          <p className="label" style={{ color: conn === "offline" ? "var(--color-alert)" : undefined }}>
            {conn === "offline" ? "Floor offline" : "Connecting to the floor"}
          </p>
          <p className="mt-3 text-sm text-dim">
            {conn === "offline" ? (
              <>
                The wallboard needs Postgres. Run <code className="font-mono text-ink">docker compose up -d db</code> and reload.
                The IVR builder works without it.
              </>
            ) : (
              "Opening a live stream…"
            )}
          </p>
        </div>
      </main>
    );
  }

  const totals = totalsOf(snap);
  const you = desk.id ? snap.agents.find((a) => a.id === desk.id) : undefined;
  const myMonitor = you ? snap.monitors.find((m) => m.supervisorId === you.id) : undefined;

  return (
    <div className="flex items-start">
    <main className="@container mx-auto min-w-0 max-w-[1600px] flex-1 space-y-3 p-3" data-testid="wallboard">
      <div className="flex items-center gap-3 px-1">
        <h1 className="text-2xl font-semibold tracking-tight">Live floor</h1>
        <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest" style={{ color: conn === "live" ? "var(--color-live)" : "var(--color-alert)" }}>
          <span className="led !size-1.5" />
          {conn === "live" ? "Streaming" : "Reconnecting"}
        </span>
        <Traffic />
      </div>

      <section className="grid grid-cols-2 gap-3 @2xl:grid-cols-3 @5xl:grid-cols-6">
        <Kpi label="Waiting now" value={String(totals.waiting)} tone={totals.waiting > 6 ? "alert" : totals.waiting > 2 ? "signal" : "live"} testId="kpi-waiting" />
        <Kpi label="Longest wait" value={clock(totals.longest)} tone={totals.longest > 60 ? "alert" : totals.longest > 20 ? "signal" : "live"} />
        <Kpi
          label="Service level today"
          value={totals.sl === null ? "n/a" : `${Math.round(totals.sl * 100)}%`}
          tone={totals.sl === null ? "dim" : totals.sl < 0.7 ? "alert" : totals.sl < 0.85 ? "signal" : "live"}
          sub="answered within target"
        />
        <Kpi label="Agents free" value={`${totals.free}/${totals.staffed}`} tone={totals.free === 0 ? "signal" : "live"} sub={`${totals.onCall} on calls`} />
        <Kpi label="Answered today" value={String(totals.answered)} tone="ink" />
        <Kpi label="Lost today" value={String(totals.lost)} tone={totals.lost ? "alert" : "dim"} sub="hung up or overflowed" />
      </section>

      <section className="grid gap-3 @5xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="bezel p-3">
          <div className="mb-2 flex items-baseline justify-between">
            <p className="label">Queues · next caller on the left</p>
            <p className="font-mono text-[10px] text-faint">priority first, then longest wait · offered to the longest idle agent</p>
          </div>
          <div className="space-y-2">
            {snap.queues.map((q) => (
              <Lane key={q.id} queue={q} calls={snap.waiting.filter((c) => c.queue === q.id)} since={since} />
            ))}
          </div>
        </div>
        <Desk
          agent={you}
          monitor={myMonitor}
          watchedName={snap.agents.find((a) => a.id === myMonitor?.agentId)?.name ?? null}
          since={since}
          note={desk.note}
        />
      </section>

      <section className="grid gap-3 @5xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="bezel p-3">
          <div className="mb-2 flex items-baseline justify-between">
            <p className="label">Agents</p>
            <p className="font-mono text-[10px] text-faint">L listen · W whisper · B barge, on any live call</p>
          </div>
          <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-3">
            {snap.agents.map((a) => (
              <AgentTile
                key={a.id}
                agent={a}
                mine={a.id === you?.id}
                since={since}
                monitor={snap.monitors.find((m) => m.agentId === a.id)}
                canMonitor={you?.role === "supervisor" && a.id !== you.id && you.status !== "on_call" && you.status !== "ringing"}
              />
            ))}
          </div>
        </div>
        <Callbacks callbacks={snap.callbacks} deskId={you?.id ?? null} since={since} />
      </section>

      <section className="grid gap-3 @5xl:grid-cols-2">
        <Recent calls={snap.recent} />
        <Activity audit={snap.audit} since={since} />
      </section>
    </main>
    <Copilot />
    </div>
  );
}

function totalsOf(s: WallboardSnapshot) {
  const sum = (f: (q: QueueStats) => number) => s.queues.reduce((n, q) => n + f(q), 0);
  const answered = sum((q) => q.answeredToday);
  const lost = sum((q) => q.abandonedToday + q.overflowedToday);
  const withinSla = s.queues.reduce((n, q) => n + (q.serviceLevel ?? 0) * (q.answeredToday + q.abandonedToday + q.overflowedToday), 0);
  return {
    waiting: sum((q) => q.waiting),
    longest: Math.max(0, ...s.queues.map((q) => q.longestWaitSeconds)),
    sl: answered + lost === 0 ? null : withinSla / (answered + lost),
    answered,
    lost,
    staffed: s.agents.filter((a) => a.status !== "offline").length,
    free: s.agents.filter((a) => a.status === "available").length,
    onCall: s.agents.filter((a) => a.status === "on_call").length,
  };
}

const TONE: Record<string, string> = {
  live: "var(--color-live)",
  signal: "var(--color-signal)",
  alert: "var(--color-alert)",
  ink: "var(--color-ink)",
  dim: "var(--color-dim)",
};

function Kpi({ label, value, tone, sub, testId }: { label: string; value: string; tone: string; sub?: string; testId?: string }) {
  return (
    <div className="bezel relative overflow-hidden p-3">
      <p className="label">{label}</p>
      <p className="mt-1 font-mono text-4xl font-semibold tabular-nums tracking-tight transition-colors" style={{ color: TONE[tone] }} data-testid={testId}>
        {value}
      </p>
      {sub && <p className="mt-0.5 font-mono text-[10px] text-faint">{sub}</p>}
      <div className="absolute inset-x-0 bottom-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${TONE[tone]}, transparent)`, opacity: 0.5 }} />
    </div>
  );
}

function Lane({ queue, calls, since }: { queue: QueueStats; calls: CallView[]; since: (iso: string) => number }) {
  const color = QUEUE_COLOR[queue.id] ?? "var(--color-signal)";
  return (
    <div className="grid grid-cols-[150px_1fr] items-center gap-3 rounded-lg border border-rail bg-deck/70 p-2" data-testid={`lane-${queue.id}`}>
      <div>
        <div className="flex items-center gap-2">
          <span className="h-4 w-1 rounded-full" style={{ background: color }} />
          <span className="font-semibold">{queue.label}</span>
        </div>
        <p className="mt-1 font-mono text-[10px] text-dim">
          target {queue.slaSeconds}s · SL {queue.serviceLevel === null ? "n/a" : `${Math.round(queue.serviceLevel * 100)}%`}
        </p>
      </div>
      <div className="relative flex h-12 items-center gap-1.5 overflow-hidden">
        {/* The lane's centre line. */}
        <div className="absolute inset-x-0 top-1/2 h-px bg-rail" />
        {calls.length === 0 && <span className="relative bg-deck pr-2 font-mono text-[10.5px] text-faint">no one waiting</span>}
        {calls.map((c) => {
          const wait = since(c.enqueuedAt);
          const offered = c.status === "offered";
          const hot = wait > queue.slaSeconds;
          return (
            <div
              key={c.id}
              className={`animate-rise relative flex shrink-0 flex-col rounded-md border px-2 py-1 ${offered ? "animate-pulse-ring" : ""}`}
              style={{
                borderColor: offered ? "var(--color-ring)" : hot ? "var(--color-alert)" : color,
                background: offered ? "rgb(73 211 255 / 0.12)" : hot ? "rgb(255 77 125 / 0.1)" : "var(--color-panel)",
              }}
              title={c.caller}
            >
              <span className="font-mono text-[11px] tabular-nums" style={{ color: hot && !offered ? "var(--color-alert)" : "var(--color-ink)" }}>
                {clock(wait)}
              </span>
              <span className="font-mono text-[9px] text-dim">
                {offered ? `→ ${c.agentName}` : `…${c.caller.slice(-4)}${c.priority ? ` · P${c.priority}` : ""}`}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function AgentTile({
  agent,
  mine,
  since,
  monitor,
  canMonitor,
}: {
  agent: AgentView;
  mine: boolean;
  since: (iso: string) => number;
  monitor: MonitorView | undefined;
  canMonitor: boolean;
}) {
  const s = STATUS[agent.status];
  const [error, setError] = useState<string | null>(null);
  const live = agent.status === "on_call" && agent.call;
  const watch = async (mode: string) => setError(await deskAction("monitor", { callId: agent.call!.id, mode }));
  return (
    <div
      className={`relative overflow-hidden rounded-lg border bg-deck/70 p-2.5 transition-colors ${agent.status === "ringing" ? "animate-pulse-ring" : ""}`}
      style={{
        borderColor: monitor
          ? "var(--color-wrap)"
          : agent.status === "offline"
            ? "var(--color-rail)"
            : `color-mix(in oklab, ${s.color} 45%, var(--color-rail))`,
        boxShadow: monitor ? "0 0 24px -8px var(--color-wrap)" : undefined,
      }}
      data-testid={`agent-${agent.id}`}
    >
      <div className="absolute inset-y-0 left-0 w-1" style={{ background: s.color }} />
      <div className="flex items-center gap-2 pl-1.5">
        <span className="font-semibold">{agent.name}</span>
        {mine && <span className="rounded bg-signal/15 px-1.5 font-mono text-[9px] uppercase tracking-wider text-signal">you</span>}
        <span className="ml-auto font-mono text-[11px] tabular-nums text-dim">{clock(since(agent.statusSince))}</span>
      </div>
      <div className="mt-1 flex items-center gap-2 pl-1.5">
        <p className="font-mono text-[10px] uppercase tracking-wider" style={{ color: s.color }}>
          {s.label}
        </p>
        {monitor && (
          <span className="rounded bg-wrap/20 px-1.5 font-mono text-[9px] uppercase tracking-wider text-wrap">
            {monitor.supervisorName} · {monitor.mode}
          </span>
        )}
      </div>
      <div className="mt-0.5 flex h-5 items-center gap-1 pl-1.5">
        <p className="min-w-0 flex-1 truncate font-mono text-[10px] text-dim">
          {agent.call ? `${agent.call.caller} · ${agent.call.queue}` : agent.queues.join(" · ")}
        </p>
        {live && canMonitor && (
          <div className="flex gap-0.5">
            {(["listen", "whisper", "barge"] as const).map((m) => (
              <button
                key={m}
                onClick={() => watch(m)}
                title={m}
                aria-label={`${m} on ${agent.name}'s call`}
                className={`grid size-5 place-items-center rounded font-mono text-[9px] uppercase transition ${
                  monitor?.mode === m ? "bg-wrap text-void" : "bg-panel text-dim hover:bg-wrap/30 hover:text-ink"
                }`}
              >
                {m[0]}
              </button>
            ))}
          </div>
        )}
      </div>
      {error && <p className="mt-1 pl-1.5 font-mono text-[9.5px] text-alert">{error}</p>}
    </div>
  );
}

const OUTCOME: Record<string, { label: string; color: string }> = {
  connected: { label: "talking", color: "var(--color-signal)" },
  completed: { label: "resolved", color: "var(--color-live)" },
  abandoned: { label: "hung up", color: "var(--color-alert)" },
  overflowed: { label: "overflow", color: "var(--color-wrap)" },
};

function Recent({ calls }: { calls: CallView[] }) {
  return (
    <div className="bezel p-3">
      <p className="label mb-2">Recent calls</p>
      <ul className="space-y-1">
        {calls.length === 0 && <li className="font-mono text-[11px] text-faint">Nothing yet</li>}
        {calls.map((c) => {
          const o = OUTCOME[c.status] ?? { label: c.status, color: "var(--color-dim)" };
          return (
            <li key={c.id} className="animate-rise grid grid-cols-[1fr_auto_auto] items-center gap-3 font-mono text-[11px]">
              <span className="truncate text-ink/90">
                {c.caller} <span className="text-faint">· {c.queue}</span>
              </span>
              <span className="tabular-nums text-dim">{clock(c.waitSeconds)}</span>
              <span className="w-16 text-right uppercase tracking-wider" style={{ color: o.color }}>
                {o.label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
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
    await fetch("/api/traffic", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level: next }) });
  };
  return (
    <div className="ml-auto flex items-center gap-2">
      <span className="label">Simulated floor</span>
      <div className="flex rounded-md border border-rail bg-deck p-0.5" role="radiogroup" aria-label="Simulated traffic">
        {LEVELS.map((l) => (
          <button
            key={l}
            role="radio"
            aria-checked={level === l}
            onClick={() => choose(l)}
            className={`rounded px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider transition ${
              level === l ? (l === "surge" ? "bg-alert/20 text-alert" : "bg-signal/15 text-signal") : "text-dim hover:text-ink"
            }`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}
