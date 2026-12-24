"use client";

import type { AgentView, MonitorView } from "@switchboard/queue";
import { useEffect, useState } from "react";
import { playRingback } from "@/lib/audio";
import { deskAction } from "./desk-api";
import { STATUS } from "./status";
import { clock } from "./use-wallboard";

const RING_SECONDS = 20;
const WRAP_SECONDS = 45;

const VERIFY: Record<string, { label: string; color: string; hint: string }> = {
  verified: { label: "Verified", color: "var(--color-live)", hint: "Keyed in a meter number that belongs to this number" },
  phone_match: { label: "Unverified", color: "var(--color-signal)", hint: "Matched on caller ID only. Confirm who they are first." },
  unknown: { label: "New caller", color: "var(--color-dim)", hint: "No record for this number" },
};

const MODE_COPY: Record<string, string> = {
  listen: "You hear both sides. Nobody hears you.",
  whisper: "You hear both sides. Only the agent hears you.",
  barge: "You are on the call. Everyone hears you.",
};

/** The agent desk for the person using the demo: a simulated softphone with screen pop and supervisor tools. */
export function Desk({
  agent,
  monitor,
  watchedName,
  since,
  note,
}: {
  agent: AgentView | undefined;
  monitor: MonitorView | undefined;
  watchedName: string | null;
  since: (iso: string) => number;
  /** Shown instead of the desk when there is none, such as a full demo. */
  note?: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const status = agent?.status ?? "offline";

  useEffect(() => {
    if (status !== "ringing") return;
    return playRingback();
  }, [status, agent?.call?.id]);

  const act = async (action: string, extra?: Record<string, unknown>) => {
    setPending(true);
    setError(await deskAction(action, extra));
    setPending(false);
  };

  if (!agent) return <div className="bezel p-4 text-sm text-dim">{note ?? "Desk unavailable."}</div>;
  const s = STATUS[status];
  const elapsed = since(agent.statusSince);
  const ctx = agent.call?.context ?? {};
  const verify = VERIFY[ctx.verification ?? "unknown"] ?? VERIFY.unknown!;

  return (
    <div
      className={`bezel flex flex-col p-3 ${status === "ringing" ? "animate-pulse-ring" : ""}`}
      style={{ borderColor: status === "offline" ? undefined : s.color }}
      data-testid="desk"
    >
      <div className="flex items-center gap-2">
        <span className="led" style={{ color: s.color }} />
        <p className="label !text-ink">Your desk</p>
        <span className="rounded bg-wrap/15 px-1.5 font-mono text-[9px] uppercase tracking-wider text-wrap">team lead</span>
        {agent.id !== "you" && <span className="font-mono text-[10px] text-dim">{agent.name}</span>}
        <span className="ml-auto font-mono text-[10px] uppercase tracking-widest" style={{ color: s.color }} data-testid="desk-status">
          {s.label}
        </span>
      </div>

      {monitor && (
        <div className="animate-rise mt-3 rounded-lg border border-wrap/50 bg-wrap/10 p-2.5" data-testid="monitor-banner">
          <div className="flex items-center gap-2">
            <span className="led !size-1.5 animate-pulse" style={{ color: "var(--color-wrap)" }} />
            <span className="font-mono text-[11px] uppercase tracking-wider text-wrap">
              {monitor.mode} · {watchedName ?? "a call"}
            </span>
            <button className="btn ml-auto !px-2 !py-0.5 !text-[10px]" onClick={() => act("monitor_stop")}>
              Stop
            </button>
          </div>
          <p className="mt-1 text-[12px] text-ink/80">{MODE_COPY[monitor.mode]}</p>
          <div className="mt-2 flex gap-1">
            {(["listen", "whisper", "barge"] as const).map((m) => (
              <button
                key={m}
                disabled={pending || m === monitor.mode}
                onClick={() => act("monitor", { callId: monitor.callId, mode: m })}
                className={`flex-1 rounded px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition ${
                  m === monitor.mode ? "bg-wrap/25 text-wrap" : "bg-deck text-dim hover:text-ink"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="my-3 min-h-[160px] rounded-lg border border-rail bg-deck/80 p-3">
        {status === "offline" && (
          <p className="text-sm text-dim">
            You are offline. Go available and the dispatcher offers you callers when you are the agent who has been free longest.
          </p>
        )}
        {status === "available" && (
          <div className="flex h-full flex-col items-center justify-center gap-2 py-4">
            <div className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="led !size-1.5 animate-pulse" style={{ color: "var(--color-live)", animationDelay: `${i * 200}ms` }} />
              ))}
            </div>
            <p className="font-mono text-xs text-dim">Waiting for a call · {clock(elapsed)}</p>
          </div>
        )}
        {(status === "ringing" || status === "on_call") && agent.call && (
          <div className="animate-rise">
            <p className="label" style={{ color: s.color }}>
              {status === "ringing" ? `Incoming · ${Math.max(0, RING_SECONDS - elapsed)}s` : `Talking · ${clock(elapsed)}`}
            </p>
            <p className="mt-1 font-mono text-2xl tracking-wide" data-testid="desk-caller">
              {agent.call.caller}
            </p>
            <p className="font-mono text-[11px] text-dim">from the {agent.call.queue} queue</p>
            <div
              className="mt-3 rounded-md border p-2"
              style={{ borderColor: `color-mix(in oklab, ${verify.color} 40%, transparent)` }}
              data-testid="screen-pop"
            >
              <div className="flex items-center gap-2">
                <span className="led !size-1.5" style={{ color: verify.color }} />
                <span className="font-mono text-[10px] uppercase tracking-wider" style={{ color: verify.color }}>
                  {verify.label}
                </span>
                {ctx.customerName && <span className="ml-auto truncate text-sm font-semibold">{ctx.customerName}</span>}
              </div>
              <p className="mt-0.5 font-mono text-[10px] text-faint">{verify.hint}</p>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[11px]">
                {ctx.plan && (
                  <>
                    <dt className="text-dim">Plan</dt>
                    <dd className="text-ink">{ctx.plan}</dd>
                  </>
                )}
                {ctx.meterNumber && (
                  <>
                    <dt className="text-dim">Meter</dt>
                    <dd className="text-ring">{ctx.meterNumber}</dd>
                  </>
                )}
                {ctx.units && (
                  <>
                    <dt className="text-dim">Units</dt>
                    <dd style={{ color: Number(ctx.units) < 5 ? "var(--color-alert)" : "var(--color-ink)" }}>{ctx.units}</dd>
                  </>
                )}
              </dl>
            </div>
          </div>
        )}
        {status === "wrap_up" && (
          <div>
            <p className="label" style={{ color: s.color }}>
              After call work
            </p>
            <p className="mt-2 text-sm text-dim">Notes time. You go back to available in {Math.max(0, WRAP_SECONDS - elapsed)}s, or press Ready.</p>
          </div>
        )}
      </div>

      <div className="flex gap-1.5">
        {status === "offline" && (
          <button className="btn-hot flex-1 !py-2" disabled={pending} onClick={() => act("available")} data-testid="go-available">
            Go available
          </button>
        )}
        {status === "available" && (
          <button className="btn flex-1 !py-2" disabled={pending} onClick={() => act("offline")}>
            Go offline
          </button>
        )}
        {status === "ringing" && (
          <>
            <button
              className="btn flex-1 !border-live !bg-live/15 !py-2 !text-live hover:!bg-live hover:!text-void"
              disabled={pending}
              onClick={() => act("answer")}
              data-testid="answer"
            >
              Answer
            </button>
            <button className="btn flex-1 !py-2" disabled={pending} onClick={() => act("decline")}>
              Decline
            </button>
          </>
        )}
        {status === "on_call" && (
          <button
            className="btn flex-1 !border-alert !bg-alert/15 !py-2 !text-alert hover:!bg-alert hover:!text-void"
            disabled={pending}
            onClick={() => act("hangup")}
            data-testid="hangup"
          >
            Hang up
          </button>
        )}
        {status === "wrap_up" && (
          <button className="btn-hot flex-1 !py-2" disabled={pending} onClick={() => act("ready")}>
            Ready
          </button>
        )}
      </div>
      {error && <p className="mt-2 font-mono text-[10.5px] text-alert">{error}</p>}
    </div>
  );
}
