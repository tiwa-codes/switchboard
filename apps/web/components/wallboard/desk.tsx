"use client";

import type { AgentView } from "@switchboard/queue";
import { useEffect, useState } from "react";
import { playRingback } from "@/lib/audio";
import { clock } from "./use-wallboard";
import { STATUS } from "./status";

const RING_SECONDS = 20;
const WRAP_SECONDS = 45;

const LABELS: Record<string, string> = { meterNumber: "Meter", accountNumber: "Account", caller: "Caller" };

/** The agent desk for the person using the demo: a simulated softphone. */
export function Desk({ agent, since }: { agent: AgentView | undefined; since: (iso: string) => number }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const status = agent?.status ?? "offline";

  useEffect(() => {
    if (status !== "ringing") return;
    return playRingback();
  }, [status, agent?.call?.id]);

  const act = async (action: string) => {
    setPending(true);
    setError(null);
    const res = await fetch("/api/desk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    if (!res?.ok) setError((await res?.json().catch(() => null))?.error ?? "Could not reach the server.");
    setPending(false);
  };

  if (!agent) return <div className="bezel p-4 text-sm text-dim">Desk unavailable.</div>;
  const s = STATUS[status];
  const elapsed = since(agent.statusSince);
  const pop = agent.call ? Object.entries(agent.call.context).filter(([k]) => k !== "source" && k !== "caller") : [];

  return (
    <div
      className={`bezel flex flex-col p-3 ${status === "ringing" ? "animate-pulse-ring" : ""}`}
      style={{ borderColor: status === "offline" ? undefined : s.color }}
      data-testid="desk"
    >
      <div className="flex items-center gap-2">
        <span className="led" style={{ color: s.color }} />
        <p className="label !text-ink">Your desk</p>
        <span className="ml-auto font-mono text-[10px] uppercase tracking-widest" style={{ color: s.color }} data-testid="desk-status">
          {s.label}
        </span>
      </div>

      <div className="my-3 min-h-[148px] rounded-lg border border-rail bg-deck/80 p-3">
        {status === "offline" && (
          <p className="text-sm text-dim">You are offline. Go available and the queue engine will offer you the next caller from any queue.</p>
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
            <p className="mt-1 font-mono text-2xl tracking-wide" data-testid="desk-caller">{agent.call.caller}</p>
            <p className="font-mono text-[11px] text-dim">from the {agent.call.queue} queue</p>
            {pop.length > 0 && (
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-ring/5 p-2 font-mono text-[11px]">
                {pop.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="text-dim">{LABELS[k] ?? k}</dt>
                    <dd className="text-ring">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
        {status === "wrap_up" && (
          <div>
            <p className="label" style={{ color: s.color }}>After call work</p>
            <p className="mt-2 text-sm text-dim">
              Notes time. You go back to available in {Math.max(0, WRAP_SECONDS - elapsed)}s, or press Ready.
            </p>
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
