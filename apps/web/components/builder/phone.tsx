"use client";

import type { CompiledFlow } from "@switchboard/engine";
import { useEffect, useRef, useState } from "react";
import { playDtmf } from "@/lib/audio";
import { KINDS } from "@/lib/flow-ui";
import type { useSimulator } from "./use-simulator";

const KEYS: [string, string][] = [
  ["1", ""], ["2", "ABC"], ["3", "DEF"],
  ["4", "GHI"], ["5", "JKL"], ["6", "MNO"],
  ["7", "PQRS"], ["8", "TUV"], ["9", "WXYZ"],
  ["*", ""], ["0", "+"], ["#", ""],
];

type Sim = ReturnType<typeof useSimulator>;

export function Phone({ sim, flow, compileError }: { sim: Sim; flow: CompiledFlow | null; compileError: string | null }) {
  const { session, lines, busy } = sim;
  const [buffer, setBuffer] = useState("");
  const [pressed, setPressed] = useState<string | null>(null);
  const screen = useRef<HTMLDivElement>(null);

  const node = session && flow ? flow.nodes[session.nodeId] : null;
  const waitingFor = session?.status === "awaiting_input" ? node?.data.kind : null;
  const inCall = !!session && session.status !== "ended" && session.status !== "connected";

  useEffect(() => {
    screen.current?.scrollTo({ top: screen.current.scrollHeight, behavior: "smooth" });
  }, [lines.length]);

  useEffect(() => setBuffer(""), [session?.nodeId, session?.attempts]);

  const press = (key: string) => {
    playDtmf(key);
    setPressed(key);
    setTimeout(() => setPressed(null), 120);
    if (!inCall || busy) return;
    if (waitingFor === "menu") sim.input({ type: "digits", digits: key });
    if (waitingFor === "collect") {
      if (key === "#") {
        sim.input({ type: "digits", digits: buffer || "#" });
      } else setBuffer((b) => (b + key).slice(0, 32));
    }
  };

  // Typing on the keyboard works like the keypad.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      if (/^[0-9*#]$/.test(e.key)) press(e.key);
      if (e.key === "Enter" && waitingFor === "collect") press("#");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const status = !session
    ? "Ready to dial"
    : session.status === "queued"
      ? sim.live
        ? sim.live.status === "offered"
          ? `Ringing ${sim.live.agent_name ?? "an agent"}…`
          : `In queue · ${sim.live.ahead} ahead`
        : "Joining queue…"
      : session.status === "awaiting_input"
        ? waitingFor === "menu"
          ? "Press a key"
          : "Enter digits, then #"
        : session.status === "connected"
          ? `On a call with ${session.agent}`
          : "Call ended";

  return (
    <div className="bezel flex h-full flex-col overflow-hidden" data-testid="phone">
      <div className="flex items-center gap-2 border-b border-rail px-3 py-2">
        <span className="led" style={{ color: inCall ? "var(--color-signal)" : "var(--color-faint)" }} />
        <span className="label !text-ink">Test call</span>
        <label className="ml-auto flex cursor-pointer items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-dim">
          <input type="checkbox" className="accent-[var(--color-signal)]" checked={sim.voice} onChange={(e) => sim.setVoice(e.target.checked)} />
          Voice
        </label>
      </div>

      <div className="flex gap-1 border-b border-rail px-3 py-2" role="radiogroup" aria-label="Pretend the time is">
        {(
          [
            ["now", "Now"],
            ["open", "Wed 10:00"],
            ["closed", "Sun 23:00"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            role="radio"
            aria-checked={sim.clock === value}
            onClick={() => sim.setClock(value)}
            className={`flex-1 rounded px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition ${
              sim.clock === value ? "bg-wrap/15 text-wrap" : "text-dim hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div ref={screen} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3" data-testid="transcript">
        {lines.length === 0 && (
          <div className="grid h-full place-items-center text-center">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-faint">No call yet</p>
              <p className="mt-2 max-w-[22ch] text-sm text-dim">Dial in and watch the call travel through your flow.</p>
            </div>
          </div>
        )}
        {lines.map((l) => (
          <div
            key={l.id}
            className={`animate-rise ${l.who === "caller" ? "ml-8 text-right" : l.who === "system" ? "text-center" : "mr-6"}`}
          >
            {l.who === "system" ? (
              <span className="font-mono text-[10.5px] text-dim">{l.text}</span>
            ) : (
              <span
                className={`inline-block rounded-lg px-2.5 py-1.5 text-[13px] leading-snug ${
                  l.who === "ivr" ? "rounded-tl-sm bg-signal/10 text-signal" : "rounded-tr-sm bg-ring/10 text-ring"
                }`}
              >
                {l.text}
              </span>
            )}
          </div>
        ))}
      </div>

      <div className="border-t border-rail px-3 pt-2">
        <div className="flex items-baseline justify-between">
          <span className="font-mono text-[10px] uppercase tracking-wider text-dim" data-testid="phone-status">
            {status}
          </span>
          {node && <span className="font-mono text-[10px] text-faint">{KINDS[node.data.kind].label}</span>}
        </div>
        <div className="mt-1 h-7 truncate font-mono text-xl tracking-[0.25em] text-ink" aria-live="polite">
          {waitingFor === "collect" ? buffer || <span className="text-faint">_</span> : ""}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5 px-3 pb-2">
        {KEYS.map(([k, letters]) => (
          <button
            key={k}
            onClick={() => press(k)}
            aria-label={`Key ${k}`}
            className={`group flex h-11 flex-col items-center justify-center rounded-lg border transition ${
              pressed === k
                ? "border-signal bg-signal/20 shadow-[0_0_18px_-2px_rgb(255_178_36_/_0.7)]"
                : "border-rail bg-deck hover:border-rail-hi"
            }`}
          >
            <span className="font-mono text-base leading-none">{k}</span>
            <span className="mt-0.5 font-mono text-[8px] tracking-widest text-faint">{letters}</span>
          </button>
        ))}
      </div>

      <div className="flex gap-1.5 border-t border-rail p-3">
        {inCall ? (
          <>
            <button className="btn flex-1" disabled={busy || !waitingFor} onClick={() => sim.input({ type: "timeout" })}>
              Stay silent
            </button>
            <button
              className="btn flex-1 !border-alert !bg-alert/15 !text-alert hover:!bg-alert hover:!text-void"
              onClick={() => sim.input({ type: "caller_hangup" })}
            >
              Hang up
            </button>
          </>
        ) : (
          <button
            className="btn flex-1 !border-live !bg-live/15 !py-2.5 !text-live hover:!bg-live hover:!text-void"
            disabled={!flow}
            onClick={sim.dial}
            title={compileError ?? undefined}
            data-testid="dial"
          >
            {session ? "Call again" : "Dial in"}
          </button>
        )}
      </div>
      {compileError && !inCall && (
        <p className="-mt-1 px-3 pb-3 text-center font-mono text-[10px] text-alert">{compileError}</p>
      )}
    </div>
  );
}
