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
export function Copilot() {
  const [open, setOpen] = useState(false);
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
      {!open && (
      <button
        onClick={() => setOpen(true)}
        className="group fixed bottom-5 right-5 z-40 flex items-center gap-3 rounded-full border border-signal/60 bg-void/90 py-2 pl-2 pr-4 shadow-[0_0_40px_-8px_rgb(255_178_36_/_0.6)] backdrop-blur transition hover:border-signal"
        aria-expanded={false}
        data-testid="copilot-toggle"
      >
        <span className="relative grid size-8 place-items-center rounded-full bg-signal text-void">
          <span className="absolute inset-0 animate-ping rounded-full bg-signal/40" />
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <path d="M8 1v3M8 12v3M1 8h3M12 8h3M3 3l2 2M11 11l2 2M13 3l-2 2M5 11l-2 2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </span>
        <span className="font-mono text-xs uppercase tracking-widest text-signal">Ask the floor</span>
      </button>
      )}

      <aside
        className={`fixed bottom-0 right-0 top-12 z-30 w-[420px] max-w-full flex-col border-l border-rail bg-deck/95 backdrop-blur-md lg:sticky lg:h-[calc(100dvh-3rem)] lg:shrink-0 ${
          open ? "animate-rise flex" : "hidden"
        }`}
        data-testid="copilot"
      >
        <div className="border-b border-rail p-3">
          <div className="flex items-center gap-2">
            <span className="led" style={{ color: "var(--color-signal)" }} />
            <p className="font-semibold">Floor copilot</p>
            <div className="ml-auto flex rounded-md border border-rail bg-panel p-0.5" role="radiogroup" aria-label="Acting as">
              {(["supervisor", "agent"] as const).map((r) => (
                <button
                  key={r}
                  role="radio"
                  aria-checked={role === r}
                  onClick={() => switchRole(r)}
                  className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition ${
                    role === r ? "bg-signal/15 text-signal" : "text-dim hover:text-ink"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <button
              onClick={() => setOpen(false)}
              className="grid size-6 place-items-center rounded-md border border-rail font-mono text-sm text-dim transition hover:border-signal hover:text-signal"
              aria-label="Close copilot"
              title="Close copilot"
              data-testid="copilot-close"
            >
              ×
            </button>
          </div>
          <p className="mt-1.5 text-[11.5px] leading-snug text-dim">
            Ask about the floor in plain English. Changes come back as cards and only happen when you confirm. Acting as an agent hides the
            supervisor tools on the server, not just in the UI.
          </p>
        </div>

        <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3" data-testid="copilot-log">
          {entries.length === 0 && (
            <div className="space-y-2">
              <p className="label">Try</p>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTIONS[role].map((s) => (
                  <button key={s} onClick={() => ask(s)} className="rounded-full border border-rail bg-panel px-3 py-1 text-[12px] text-ink/90 transition hover:border-signal hover:text-signal">
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {entries.map((e) =>
            e.who === "you" ? (
              <div key={e.id} className="animate-rise ml-10 text-right">
                <span className="inline-block rounded-lg rounded-tr-sm bg-ring/10 px-3 py-1.5 text-[13px] text-ring">{e.text}</span>
              </div>
            ) : e.who === "error" ? (
              <p key={e.id} className="animate-rise font-mono text-[11px] text-alert">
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
                        className="rounded px-1.5 py-0.5 font-mono text-[9.5px]"
                        style={{
                          color: s.outcome === "error" ? "var(--color-alert)" : s.outcome === "proposed" ? "var(--color-signal)" : "var(--color-dim)",
                          background: "var(--color-panel)",
                        }}
                      >
                        {s.outcome === "read" ? "read" : s.outcome === "proposed" ? "proposed" : "refused"} · {s.tool}
                      </span>
                    ))}
                  </div>
                )}
                <p className="text-[13.5px] leading-relaxed text-ink">{e.text}</p>
                {e.proposals.map((p) => (
                  <div key={p.id} className="rounded-lg border border-signal/50 bg-signal/5 p-2.5" data-testid="proposal">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-signal">Proposed change</p>
                    <p className="mt-1 text-sm font-semibold">{p.summary}</p>
                    {p.state === "open" || p.state === "running" ? (
                      <div className="mt-2 flex gap-1.5">
                        <button className="btn-hot flex-1" disabled={p.state === "running"} onClick={() => decide(p.id, true)} data-testid="confirm">
                          Confirm
                        </button>
                        <button className="btn flex-1" disabled={p.state === "running"} onClick={() => decide(p.id, false)}>
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <p
                        className="mt-1 font-mono text-[11px]"
                        style={{ color: p.state === "done" ? "var(--color-live)" : p.state === "failed" ? "var(--color-alert)" : "var(--color-dim)" }}
                      >
                        {p.state === "done" ? "Done. Logged in the audit trail as a copilot action." : p.state === "failed" ? p.note : "Cancelled."}
                      </p>
                    )}
                  </div>
                ))}
                <p className="font-mono text-[9.5px] uppercase tracking-wider text-faint">
                  {e.engine === "claude" ? "Claude" : "Offline planner"}
                  {e.notice ? ` · ${e.notice}` : ""}
                </p>
              </div>
            ),
          )}
          {busy && (
            <div className="flex gap-1">
              {[0, 1, 2].map((i) => (
                <span key={i} className="led !size-1.5 animate-pulse" style={{ color: "var(--color-signal)", animationDelay: `${i * 150}ms` }} />
              ))}
            </div>
          )}
        </div>

        <form
          className="flex gap-2 border-t border-rail p-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            void ask(draft);
          }}
        >
          <input
            ref={input}
            className="field !py-2 !text-[13px] !font-display"
            placeholder={role === "supervisor" ? "Ask, or tell it what to change" : "Ask about the floor"}
            value={draft}
            maxLength={500}
            onChange={(e) => setDraft(e.target.value)}
            data-testid="copilot-input"
          />
          <button className="btn-hot" disabled={busy || !draft.trim()}>
            Send
          </button>
        </form>
      </aside>
    </>
  );
}
