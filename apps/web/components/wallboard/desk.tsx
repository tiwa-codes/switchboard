"use client";

import type { AgentView, CallbackView, MonitorView, QueueStats } from "@switchboard/queue";
import { useEffect, useState } from "react";
import { playRingback } from "@/lib/audio";
import { deskAction } from "./desk-api";
import { callerName, clock, history, phone, type RankedCall } from "./floor-status";
import { Callbacks } from "./panels";
import { STATUS } from "./status";

const RING_SECONDS = 20;
const WRAP_SECONDS = 45;

/** A caller ID can be spoofed, so a number match alone never counts as knowing who it is. */
const IDENTITY: Record<string, string> = {
  verified: "Verified by meter number",
  phone_match: "Unverified, number match only",
  unknown: "New caller",
};

const MODE_COPY: Record<string, string> = {
  listen: "You hear both sides. Nobody hears you.",
  whisper: "You hear both sides. Only the agent hears you.",
  barge: "You are on the call. Everyone hears you.",
};

const DOT: Record<string, string> = { available: "#6fd6b4", ringing: "#8fadff", on_call: "#ff8a6b", wrap_up: "#e59add", offline: "#7f9aa3" };

const PANEL = "flex min-w-0 flex-col rounded-2xl bg-desk p-6 text-white";

/** The desk for the person using the floor: a simulated softphone with caller details, supervisor tools and callbacks. */
export function Desk({
  agent,
  next,
  monitor,
  watchedName,
  queues,
  callbacks,
  since,
  onTake,
  note,
}: {
  agent: AgentView | undefined;
  /** The caller who most needs picking up. */
  next: RankedCall | undefined;
  monitor: MonitorView | undefined;
  watchedName: string | null;
  queues: QueueStats[];
  callbacks: CallbackView[];
  since: (iso: string) => number;
  onTake: (callId: string) => Promise<void>;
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

  const run = async (fn: () => Promise<string | null | void>) => {
    setPending(true);
    setError((await fn()) ?? null);
    setPending(false);
  };
  const act = (action: string, extra?: Record<string, unknown>) => run(() => deskAction(action, extra));

  if (!agent) {
    return (
      <aside aria-label="Your desk" className={PANEL}>
        <h2 className="text-xl font-semibold">Your desk</h2>
        <p className="mt-4 text-desk-dim">{note ?? "Finding you a desk."}</p>
      </aside>
    );
  }

  const elapsed = since(agent.statusSince);
  const label = (id: string) => queues.find((q) => q.id === id)?.label ?? id;
  const idle = !monitor && (status === "offline" || status === "available");

  return (
    <aside aria-label="Your desk" className={PANEL} data-testid="desk">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">Your desk</h2>
        <p className="flex items-center gap-2 font-semibold">
          <span className="size-2.5 rounded-full" style={{ background: DOT[status] }} />
          <span data-testid="desk-status">{STATUS[status].label}</span>
        </p>
      </div>

      <div className="mt-8 min-h-[340px]">
        {monitor && (
          <div data-testid="monitor-banner">
            <p className="text-desk-dim">You are in on a call</p>
            <p className="mt-1.5 text-[32px] font-semibold leading-tight tracking-tight">{watchedName ?? "An agent"}</p>
            <p className="mt-2 text-lg text-desk-dim">{MODE_COPY[monitor.mode]}</p>
            <div className="mt-6 grid grid-cols-3 gap-1 rounded-[10px] bg-desk-2 p-1">
              {(["listen", "whisper", "barge"] as const).map((m) => (
                <button
                  key={m}
                  disabled={pending}
                  aria-pressed={m === monitor.mode}
                  onClick={() => m !== monitor.mode && act("monitor", { callId: monitor.callId, mode: m })}
                  className={`h-11 rounded-[7px] font-semibold capitalize transition ${m === monitor.mode ? "bg-white text-ink" : "hover:bg-desk-line"}`}
                >
                  {m}
                </button>
              ))}
            </div>
            <button className="fbtn-desk mt-3 w-full" disabled={pending} onClick={() => act("monitor_stop")}>
              Stop listening
            </button>
          </div>
        )}

        {idle && next && (
          <div data-testid="desk-next">
            <p className="text-desk-dim">{next.over > 0 ? "Longest past target" : "Next in line"}</p>
            <p className="mt-1.5 text-[32px] font-semibold leading-tight tracking-tight tabular-nums">{callerName(next.call)}</p>
            <p className="mt-2 text-lg tabular-nums text-desk-dim">
              {next.queue.label}, waiting {clock(next.wait)}
            </p>
            <button className="fbtn-go mt-6 w-full" disabled={pending} onClick={() => run(() => onTake(next.call.id))} data-testid="take-next">
              Take this call
            </button>
            <Details context={next.call.context ?? {}} earlier={next.call.earlierCalls} />
          </div>
        )}
        {idle && !next && (
          <div>
            <p className="text-[32px] font-semibold leading-tight tracking-tight">Nobody needs you right now</p>
            <p className="mt-3 text-lg text-desk-dim">
              {status === "available"
                ? `You have been free for ${clock(elapsed)}. The next call goes to whoever has been free longest.`
                : "Go available to be offered calls, or stay offline and step in when someone has waited too long."}
            </p>
          </div>
        )}

        {(status === "ringing" || status === "on_call") && agent.call && (
          <div>
            <p className="text-desk-dim">{status === "ringing" ? `Ringing for ${Math.max(0, RING_SECONDS - elapsed)} more seconds` : label(agent.call.queue)}</p>
            {status === "on_call" && (
              <>
                <p className="mt-2 text-[64px] font-medium leading-none tracking-[-0.04em] tabular-nums">{clock(elapsed)}</p>
                <Voice />
              </>
            )}
            <div data-testid="screen-pop" className={status === "on_call" ? "mt-5" : "mt-1.5"}>
              {agent.call.context.customerName && (
                <p className="text-[32px] font-semibold leading-tight tracking-tight">{agent.call.context.customerName}</p>
              )}
              <p
                className={agent.call.context.customerName ? "mt-1 text-lg tabular-nums text-desk-dim" : "text-[32px] font-semibold leading-tight tracking-tight tabular-nums"}
                data-testid="desk-caller"
              >
                {phone(agent.call.caller)}
              </p>
              <Details context={agent.call.context} earlier={agent.call.earlierCalls} />
            </div>
          </div>
        )}

        {status === "wrap_up" && (
          <div>
            <p className="text-[32px] font-semibold leading-tight tracking-tight">Time for your notes</p>
            <p className="mt-3 text-lg tabular-nums text-desk-dim">You go back to available in {Math.max(0, WRAP_SECONDS - elapsed)} seconds.</p>
          </div>
        )}
      </div>

      <div className="mt-5 flex gap-2.5">
        {status === "offline" && !monitor && (
          <button className="fbtn-desk flex-1" disabled={pending} onClick={() => act("available")} data-testid="go-available">
            Go available
          </button>
        )}
        {status === "available" && !monitor && (
          <button className="fbtn-desk flex-1" disabled={pending} onClick={() => act("offline")}>
            Go offline
          </button>
        )}
        {status === "ringing" && (
          <>
            <button className="fbtn-go flex-1" disabled={pending} onClick={() => act("answer")} data-testid="answer">
              Answer
            </button>
            <button className="fbtn-desk flex-1" disabled={pending} onClick={() => act("decline")}>
              Decline
            </button>
          </>
        )}
        {status === "on_call" && (
          <button className="fbtn-go flex-1" disabled={pending} onClick={() => act("hangup")} data-testid="hangup">
            End call
          </button>
        )}
        {status === "wrap_up" && (
          <button className="fbtn-desk flex-1" disabled={pending} onClick={() => act("ready")}>
            I’m ready now
          </button>
        )}
      </div>
      {error && (
        <p className="mt-3 font-medium text-[#ffb39f]" role="alert">
          {error}
        </p>
      )}

      <Callbacks callbacks={callbacks} deskId={agent.id} since={since} queueLabel={label} />
    </aside>
  );
}

function Details({ context, earlier }: { context: Record<string, string>; earlier: number | undefined }) {
  const rows: [string, string | undefined][] = [
    ["Identity", IDENTITY[context.verification ?? "unknown"]],
    ["Plan", context.plan],
    ["Meter", context.meterNumber],
    ["Units left", context.units],
    ["History", history(earlier)],
  ];
  return (
    <dl className="mt-6 grid grid-cols-[80px_minmax(0,1fr)] gap-x-3 gap-y-2.5 tabular-nums">
      {rows.map(([k, v]) =>
        v ? (
          <div key={k} className="contents">
            <dt className="text-desk-dim">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

const BARS = [30, 55, 80, 45, 95, 60, 35, 70, 100, 50, 28, 64, 88, 42, 75, 58, 92, 38, 66, 48, 84, 33, 72, 96, 52, 40, 78, 60];

/** Shows the line is open. The call is simulated, so there is no real audio behind it. */
function Voice() {
  return (
    <div className="mt-5 flex h-9 items-center gap-1" aria-hidden>
      {BARS.map((h, i) => (
        <span key={i} className="voice-bar flex-1 rounded-sm bg-[#8fc3cf]" style={{ height: `${h}%`, animationDelay: `${-(i % 7) * 0.13}s` }} />
      ))}
    </div>
  );
}
