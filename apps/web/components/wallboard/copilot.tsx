"use client";

import { useEffect, useRef, useState } from "react";

type Role = "supervisor" | "agent";

interface Step {
  tool: string;
  outcome: "read" | "proposed" | "error";
  error?: string;
}

interface Proposal {
  id: string;
  summary: string;
  state: "open" | "running" | "done" | "cancelled" | "failed";
  note?: string;
}

type Entry =
  | { id: number; who: "you"; text: string }
  | { id: number; who: "copilot"; text: string; steps: Step[]; proposals: Proposal[]; engine: string; notice?: string }
  | { id: number; who: "error"; text: string };

const SUGGESTIONS: Record<Role, string[]> = {
  supervisor: ["How's the floor?", "Who is on a call?", "Move Kemi to outages", "Whisper to Ada", "Any callbacks?", "Set traffic to surge"],
  agent: ["How's the floor?", "Anyone waiting in tokens?", "Move Kemi to outages"],
};

const newId = () =>
  typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * A chat column beside the wallboard (an overlay on narrow screens). Reads happen straight away; every change
 * comes back as a card that runs only when you press Confirm.
 */
export function Copilot({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [role, setRole] = useState<Role>("supervisor");
  const [conversationId, setConversationId] = useState(newId);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [entries]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const switchRole = (next: Role) => {
    if (next === role) return;
    setRole(next);
    setConversationId(newId());
    setEntries([]);
  };

  const ask = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setDraft("");
    setBusy(true);
    setEntries((e) => [...e, { id: ++seq.current, who: "you", text: message }]);
    const res = await fetch("/api/copilot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversationId, role, message }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !body) {
      setEntries((e) => [...e, { id: ++seq.current, who: "error", text: body?.error ?? "The copilot is unreachable." }]);
      return;
    }
    setEntries((e) => [
      ...e,
      {
        id: ++seq.current,
        who: "copilot",
        text: body.reply,
        steps: body.steps,
        engine: body.engine,
        notice: body.notice,
        proposals: body.proposals.map((p: { id: string; summary: string }) => ({ ...p, state: "open" as const })),
      },
    ]);
  };

  const decide = async (proposalId: string, confirm: boolean) => {
    const patch = (state: Proposal["state"], note?: string) =>
      setEntries((list) =>
        list.map((e) =>
          e.who === "copilot" ? { ...e, proposals: e.proposals.map((p) => (p.id === proposalId ? { ...p, state, note } : p)) } : e,
        ),
      );
    patch("running");
    const res = await fetch("/api/copilot/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proposalId, conversationId, role, cancel: !confirm }),
    }).catch(() => null);
    const body = await res?.json().catch(() => null);
    if (!confirm) patch("cancelled");
    else if (res?.ok) patch("done");
    else patch("failed", body?.error ?? "Could not reach the server.");
  };

  return (
    <>
      <aside
        className={`fixed bottom-0 right-0 top-14 z-30 w-[420px] max-w-full flex-col border-l border-rail bg-panel lg:sticky lg:h-[calc(100dvh-3.5rem)] lg:shrink-0 ${
          open ? "animate-rise flex" : "hidden"
        }`}
        data-testid="copilot"
      >
        <div className="border-b border-rail p-5">
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-semibold tracking-tight">Ask the floor</h2>
            <div className="ml-auto flex rounded-[10px] bg-rail p-1" role="radiogroup" aria-label="Acting as">
              {(["supervisor", "agent"] as const).map((r) => (
                <button
                  key={r}
                  role="radio"
                  aria-checked={role === r}
                  onClick={() => switchRole(r)}
                  className={`h-7 rounded-[7px] px-2.5 text-sm font-medium capitalize transition ${
                    role === r ? "bg-panel text-ink" : "text-dim hover:text-ink"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <button
              onClick={onClose}
              className="grid size-9 place-items-center rounded-lg text-2xl leading-none text-dim transition hover:bg-deck hover:text-ink"
              aria-label="Close copilot"
              title="Close copilot"
              data-testid="copilot-close"
            >
              ×
            </button>
          </div>
          <p className="mt-2 text-sm leading-snug text-dim">
            Ask about the floor in plain English. Changes come back as cards and only happen when you confirm. Acting as an agent hides the
            supervisor tools on the server, not just in the UI.
          </p>
        </div>

        <div ref={scroller} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5" data-testid="copilot-log">
          {entries.length === 0 && (
            <div className="space-y-2">
              <p className="font-semibold">Try asking</p>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTIONS[role].map((s) => (
                  <button key={s} onClick={() => ask(s)} className="h-9 rounded-full border border-rail-hi bg-panel px-3.5 transition hover:bg-deck">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {entries.map((e) =>
            e.who === "you" ? (
              <div key={e.id} className="animate-rise ml-10 text-right">
                <span className="inline-block rounded-xl rounded-tr-sm bg-desk px-3.5 py-2 text-left text-white">{e.text}</span>
              </div>
            ) : e.who === "error" ? (
              <p key={e.id} className="animate-rise font-medium text-alert">
                {e.text}
              </p>
            ) : (
              <div key={e.id} className="animate-rise space-y-2">
                {e.steps.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {e.steps.map((s, i) => (
                      <span
                        key={i}
                        title={s.error}
                        className="rounded-md px-2 py-0.5 text-[13px]"
                        style={{
                          color: s.outcome === "error" ? "var(--color-alert)" : s.outcome === "proposed" ? "var(--color-signal)" : "var(--color-dim)",
                          background: "var(--color-deck)",
                        }}
                      >
                        {s.outcome === "read" ? "read" : s.outcome === "proposed" ? "proposed" : "refused"} · {s.tool}
                      </span>
                    ))}
                  </div>
                )}
                <p className="leading-relaxed text-ink">{e.text}</p>
                {e.proposals.map((p) => (
                  <div key={p.id} className="rounded-xl border-2 border-signal p-4" data-testid="proposal">
                    <p className="text-dim">Proposed change</p>
                    <p className="mt-0.5 text-base font-semibold">{p.summary}</p>
                    {p.state === "open" || p.state === "running" ? (
                      <div className="mt-2 flex gap-1.5">
                        <button className="h-10 flex-1 rounded-lg bg-desk font-semibold text-white transition hover:bg-desk-2 disabled:opacity-60" disabled={p.state === "running"} onClick={() => decide(p.id, true)} data-testid="confirm">
                          Confirm
                        </button>
                        <button className="fbtn h-10 flex-1" disabled={p.state === "running"} onClick={() => decide(p.id, false)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <p
                        className="mt-1.5 font-medium"
                        style={{ color: p.state === "done" ? "var(--color-live)" : p.state === "failed" ? "var(--color-alert)" : "var(--color-dim)" }}
                      >
                        {p.state === "done" ? "Done. Logged in the audit trail as a copilot action." : p.state === "failed" ? p.note : "Cancelled."}
                      </p>
                    )}
                  </div>
                ))}
                <p className="text-[13px] text-dim">
                  {e.engine === "claude" ? "Claude" : "Offline planner"}
                  {e.notice ? ` · ${e.notice}` : ""}
                </p>
              </div>
            ),
          )}
          {busy && (
            <div className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="size-2 animate-pulse rounded-full bg-current" style={{ color: "var(--color-signal)", animationDelay: `${i * 150}ms` }} />
              ))}
            </div>
          )}
        </div>

        <form
          className="flex gap-2 border-t border-rail p-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            void ask(draft);
          }}
        >
          <input
            ref={input}
            aria-label="Ask the floor"
            className="h-11 min-w-0 flex-1 rounded-lg border border-rail-hi bg-panel px-3.5 placeholder:text-dim"
            placeholder={role === "supervisor" ? "Ask, or tell it what to change" : "Ask about the floor"}
            value={draft}
            maxLength={500}
            onChange={(e) => setDraft(e.target.value)}
            data-testid="copilot-input"
          />
          <button className="h-11 rounded-lg bg-desk px-5 font-semibold text-white transition hover:bg-desk-2 disabled:bg-rail disabled:text-dim" disabled={busy || !draft.trim()}>
            Send
          </button>
        </form>
      </aside>
    </>
  );
}
