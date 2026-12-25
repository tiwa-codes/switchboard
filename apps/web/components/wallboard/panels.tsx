"use client";

import type { AuditView, CallbackView } from "@switchboard/queue";
import { useState } from "react";
import { deskAction } from "./desk-api";
import { clock, phone } from "./floor-status";

const REASON: Record<string, string> = { abandoned: "Hung up", overflowed: "Waited too long", voicemail: "Left a voicemail" };
const SHOWN = 4;

/** Lost callers waiting for a call back, worked from your desk. */
export function Callbacks({
  callbacks,
  deskId,
  since,
  queueLabel,
}: {
  callbacks: CallbackView[];
  deskId: string | null;
  since: (iso: string) => number;
  queueLabel: (id: string) => string;
}) {
  const [error, setError] = useState<string | null>(null);
  const mine = callbacks.find((c) => c.status === "claimed" && c.claimedBy === deskId);
  const others = callbacks.filter((c) => c !== mine);
  const due = callbacks.filter((c) => c.status === "pending" && c.due).length;
  const act = async (action: string, extra?: Record<string, unknown>) => setError(await deskAction(action, extra));

  return (
    <section className="pt-8" data-testid="callbacks">
      <div className="mb-2 flex min-h-10 items-center justify-between gap-3">
        <h3 className="text-base font-semibold">To call back</h3>
        {!mine && due > 0 && (
          <button className="fbtn-desk h-10 px-4 text-[15px]" onClick={() => act("callback_next")} data-testid="callback-next">
            Call next
          </button>
        )}
      </div>

      {mine && (
        <div className="mb-3 rounded-xl bg-desk-2 p-4">
          <p className="text-desk-dim">Calling back, attempt {mine.attempts + 1}</p>
          <p className="mt-0.5 text-xl font-semibold tabular-nums">{phone(mine.caller)}</p>
          <p className="mt-0.5 text-desk-dim">
            {REASON[mine.reason] ?? mine.reason} in {queueLabel(mine.queue)}, {clock(since(mine.createdAt))} ago
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button className="h-11 rounded-[10px] bg-white font-semibold text-ink transition hover:bg-deck" onClick={() => act("callback_reached", { callbackId: mine.id })}>
              Reached them
            </button>
            <button className="h-11 rounded-[10px] bg-desk font-semibold transition hover:bg-desk-line" onClick={() => act("callback_no_answer", { callbackId: mine.id })}>
              No answer
            </button>
          </div>
        </div>
      )}

      {others.length === 0 && !mine && <p className="border-t border-desk-line pt-3 text-desk-dim">Nobody is owed a call.</p>}
      <ul>
        {others.slice(0, SHOWN).map((c) => (
          <li key={c.id} className="flex items-baseline justify-between gap-3 border-t border-desk-line py-2.5">
            <span className="font-semibold tabular-nums">{phone(c.caller)}</span>
            <span className="text-right text-sm text-desk-dim">
              {c.status === "claimed" ? "Being called" : c.due ? REASON[c.reason] ?? c.reason : "Trying again later"}
            </span>
          </li>
        ))}
      </ul>
      {others.length > SHOWN && <p className="border-t border-desk-line pt-2.5 text-desk-dim">and {others.length - SHOWN} more</p>}
      {error && (
        <p className="mt-2 font-medium text-[#ffb39f]" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const ACTIONS: Record<string, (subject: string) => string> = {
  "call.take": (s) => `took the call from ${phone(s)}`,
  "traffic.set": (s) => `set simulated calls to ${s}`,
  "agent.queues": (s) => `changed the queues ${s} serves`,
  "agent.available": (s) => `made ${s} available`,
  "agent.offline": (s) => `took ${s} offline`,
  "monitor.listen": (s) => `listened to the call from ${phone(s)}`,
  "monitor.whisper": (s) => `whispered on the call from ${phone(s)}`,
  "monitor.barge": (s) => `joined the call from ${phone(s)}`,
  "monitor.stop": () => "stopped listening",
  "callback.claim": (s) => `started calling back ${phone(s)}`,
  "callback.reached": (s) => `reached ${phone(s)}`,
  "callback.no_answer": (s) => `got no answer from ${phone(s)}`,
};
const describe = (e: AuditView) => ACTIONS[e.action]?.(e.subject ?? "") ?? `${e.action} ${e.subject ?? ""}`;

/** The audit log: what changed and who did it, a person or the copilot on their behalf. */
export function Activity({ audit, since }: { audit: AuditView[]; since: (iso: string) => number }) {
  return (
    <section className="flex-1 rounded-2xl bg-panel px-6 pb-4 pt-5" data-testid="activity">
      <h2 className="mb-3 text-xl font-semibold tracking-tight">Who changed what</h2>
      {audit.length === 0 && <p className="border-t border-rail py-3 text-dim">No changes yet</p>}
      <ul>
        {audit.slice(0, 5).map((e) => (
          <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-rail py-2.5">
            <span className="leading-snug">
              <span className="font-semibold">{e.actor}</span> {describe(e)}
              {e.via === "copilot" && <span className="text-dim">, asked by copilot</span>}
            </span>
            <span className="tabular-nums text-dim">{clock(since(e.at))}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
