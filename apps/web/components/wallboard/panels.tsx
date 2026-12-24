"use client";

import type { AuditView, CallbackView } from "@switchboard/queue";
import { useState } from "react";
import { deskAction } from "./desk-api";
import { clock } from "./use-wallboard";

const REASON: Record<string, { label: string; color: string }> = {
  abandoned: { label: "hung up", color: "var(--color-alert)" },
  overflowed: { label: "overflow", color: "var(--color-wrap)" },
  voicemail: { label: "voicemail", color: "var(--color-ring)" },
};

/** Lost callers waiting for a call back, worked from your desk. */
export function Callbacks({
  callbacks,
  deskId,
  since,
}: {
  callbacks: CallbackView[];
  deskId: string | null;
  since: (iso: string) => number;
}) {
  const [error, setError] = useState<string | null>(null);
  const mine = callbacks.find((c) => c.status === "claimed" && c.claimedBy === deskId);
  const due = callbacks.filter((c) => c.status === "pending" && c.due).length;

  const act = async (action: string, extra?: Record<string, unknown>) => setError(await deskAction(action, extra));

  return (
    <div className="bezel flex flex-col p-3" data-testid="callbacks">
      <div className="mb-2 flex items-center gap-2">
        <p className="label">Callbacks</p>
        <span className="rounded-full bg-ring/15 px-2 font-mono text-[10px] text-ring">{due} due</span>
        {!mine && (
          <button className="btn ml-auto !px-2 !py-0.5 !text-[10px]" disabled={due === 0} onClick={() => act("callback_next")} data-testid="callback-next">
            Call back next
          </button>
        )}
      </div>

      {mine && (
        <div className="animate-rise mb-2 rounded-lg border border-ring/50 bg-ring/10 p-2.5">
          <p className="font-mono text-[10px] uppercase tracking-wider text-ring">Calling back · attempt {mine.attempts + 1}</p>
          <p className="mt-1 font-mono text-lg">{mine.caller}</p>
          <p className="font-mono text-[10px] text-dim">
            {REASON[mine.reason]?.label} in {mine.queue}, {clock(since(mine.createdAt))} ago
          </p>
          <div className="mt-2 flex gap-1.5">
            <button className="btn flex-1 !border-live !text-live" onClick={() => act("callback_reached", { callbackId: mine.id })}>
              Reached
            </button>
            <button className="btn flex-1" onClick={() => act("callback_no_answer", { callbackId: mine.id })}>
              No answer
            </button>
          </div>
        </div>
      )}

      <ul className="max-h-48 space-y-1 overflow-y-auto">
        {callbacks.filter((c) => c !== mine).length === 0 && (
          <li className="font-mono text-[11px] text-faint">Nobody waiting for a call back.</li>
        )}
        {callbacks
          .filter((c) => c !== mine)
          .map((c) => (
            <li key={c.id} className="animate-rise grid grid-cols-[1fr_auto_auto] items-center gap-2 font-mono text-[11px]">
              <span className={`truncate ${c.due ? "text-ink/90" : "text-faint"}`}>
                {c.caller} <span className="text-faint">· {c.queue}</span>
              </span>
              <span className="text-faint">{c.attempts ? `×${c.attempts}` : ""}</span>
              <span className="w-16 text-right uppercase tracking-wider" style={{ color: REASON[c.reason]?.color }}>
                {c.status === "claimed" ? "calling" : REASON[c.reason]?.label}
              </span>
            </li>
          ))}
      </ul>
      {error && <p className="mt-2 font-mono text-[10.5px] text-alert">{error}</p>}
    </div>
  );
}

/** The audit log: what changed and who did it, a person or the copilot on their behalf. */
export function Activity({ audit, since }: { audit: AuditView[]; since: (iso: string) => number }) {
  return (
    <div className="bezel p-3" data-testid="activity">
      <p className="label mb-2">Audit log</p>
      <ul className="space-y-1">
        {audit.length === 0 && <li className="font-mono text-[11px] text-faint">No changes yet.</li>}
        {audit.map((e) => (
          <li key={e.id} className="animate-rise grid grid-cols-[auto_1fr_auto] items-center gap-2 font-mono text-[11px]">
            <span className="text-faint tabular-nums">{clock(since(e.at))}</span>
            <span className="truncate">
              <span className="text-ink">{e.actor}</span> <span className="text-dim">{e.action}</span>{" "}
              {e.subject && <span className="text-ink/80">{e.subject}</span>}
            </span>
            {e.via === "copilot" ? (
              <span className="rounded bg-signal/15 px-1.5 text-[9px] uppercase tracking-wider text-signal">copilot</span>
            ) : (
              <span className="text-[9px] uppercase tracking-wider text-faint">{e.via}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
