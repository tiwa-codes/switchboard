"use client";

import {
  advance,
  demoLookup,
  resolveLookups,
  startCall,
  type Action,
  type CallInput,
  type CallSession,
  type CompiledFlow,
  type StepResult,
  type TraceStep,
} from "@switchboard/engine";
import { useCallback, useEffect, useRef, useState } from "react";
import { playRingback, speak, stopSpeaking } from "@/lib/audio";

export type Line = { id: number; who: "ivr" | "caller" | "system"; text: string };

export type ClockMode = "now" | "open" | "closed";

/** Fixed instants so reviewers can see both sides of an opening hours node. */
const CLOCKS: Record<Exclude<ClockMode, "now">, string> = {
  open: "2026-12-23T09:00:00Z", // Wednesday 10:00 in Lagos
  closed: "2026-12-27T22:00:00Z", // Sunday 23:00 in Lagos
};

export interface LiveCall {
  id: string;
  status: string;
  ahead: number;
  agent_name: string | null;
}

interface Options {
  flow: CompiledFlow | null;
  /** Called with each hop as it animates. */
  onHop: (step: TraceStep) => void;
  onReset: () => void;
}

const HOP_MS = 420;

export function useSimulator({ flow, onHop, onReset }: Options) {
  const [session, setSession] = useState<CallSession | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false);
  const [clock, setClock] = useState<ClockMode>("now");
  const [live, setLive] = useState<LiveCall | null>(null);
  const lineId = useRef(0);
  const flowRef = useRef(flow);
  const sessionRef = useRef(session);
  const generation = useRef(0);
  const stopRing = useRef<() => void>(() => {});
  const liveId = useRef<string | null>(null);
  flowRef.current = flow;
  sessionRef.current = session;

  const say = useCallback((who: Line["who"], text: string) => {
    setLines((l) => [...l.slice(-60), { id: ++lineId.current, who, text }]);
  }, []);

  const now = useCallback(() => (clock === "now" ? new Date() : new Date(CLOCKS[clock])), [clock]);

  /** Play a step: animate the hops, then show and speak what the IVR said. */
  const play = useCallback(
    async (result: StepResult) => {
      const gen = generation.current;
      setBusy(true);
      for (const hop of result.trace) {
        if (gen !== generation.current) return;
        onHop(hop);
        await new Promise((r) => setTimeout(r, HOP_MS));
      }
      if (gen !== generation.current) return;
      for (const hop of result.trace) {
        if (hop.via === "found" || hop.via === "not_found") say("system", hop.note);
      }
      for (const action of result.actions) narrate(action);
      setSession(result.session);
      setBusy(false);
      if (result.session.endReason === "voicemail") {
        // On a real line the recording would land here; the demo asks for a callback instead.
        void fetch("/api/callbacks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ caller: result.session.caller }),
        })
          .then((r) => r.ok && say("system", "Added to the callback list on the wallboard."))
          .catch(() => {});
      }
      if (result.session.status === "queued") await joinLiveQueue(result, gen);
      if (result.session.status === "ended" || result.session.status === "connected") {
        say("system", endLine(result.session));
      }
    },
    [onHop, voice],
  );

  function narrate(action: Action) {
    const spoken = action.type === "say" ? action.text : action.type === "gather" ? action.prompt : action.type === "enqueue" ? action.holdMessage : action.type === "record" ? action.prompt : action.type === "dial" ? action.announce : "";
    if (spoken) {
      say("ivr", spoken);
      if (voice) speak(spoken);
    }
    if (action.type === "record") say("system", "Beep. Recording up to " + action.maxSeconds + " seconds.");
    if (action.type === "dial") say("system", `Dialling ${action.to}`);
  }

  /** Hand the caller to the real queue engine and follow the call until it resolves. */
  async function joinLiveQueue(result: StepResult, gen: number) {
    const enqueue = result.actions.find((a) => a.type === "enqueue");
    if (!enqueue || enqueue.type !== "enqueue") return;
    stopRing.current = playRingback();
    let res: Response;
    try {
      res = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queue: enqueue.queue,
          caller: result.session.caller,
          priority: enqueue.priority,
          maxWaitSeconds: enqueue.maxWaitSeconds,
          context: result.session.vars,
        }),
      });
    } catch {
      res = new Response(null, { status: 503 });
    }
    if (!res.ok) {
      const detail = (await res.json().catch(() => null))?.error ?? "The live floor is offline.";
      say("system", `${detail} Simulating an agent instead.`);
      await new Promise((r) => setTimeout(r, 2500));
      if (gen !== generation.current) return;
      stopRing.current();
      return input({ type: "agent_answered", agent: "a simulated agent" }, true);
    }
    const call = (await res.json()) as { id: string };
    liveId.current = call.id;
    say("system", `Joined the live ${enqueue.queue} queue. Open the wallboard to watch it.`);
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      if (gen !== generation.current) return;
      const poll = await fetch(`/api/calls/${call.id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!poll) continue;
      setLive(poll);
      if (poll.status === "connected" || poll.status === "completed") {
        stopRing.current();
        return input({ type: "agent_answered", agent: poll.agent_name ?? "an agent" }, true);
      }
      if (poll.status === "overflowed") {
        stopRing.current();
        return input({ type: "queue_overflow" }, true);
      }
      if (poll.status === "abandoned") {
        stopRing.current();
        return;
      }
    }
  }

  const dial = useCallback(() => {
    if (!flow) return;
    reset();
    say("system", `Calling ${flow.name}…`);
    const at = now();
    void resolveLookups(flow, startCall(flow, { callId: newCallId(), caller: "+2348031234567", now: at }), demoLookup, { now: at }).then(play);
  }, [flow, now, play]);

  const input = useCallback(
    (value: CallInput, fromQueue = false) => {
      const f = flowRef.current;
      const s = sessionRef.current;
      if (!f || !s) return;
      if (busy && !fromQueue) return;
      if (value.type === "digits") say("caller", `Pressed ${value.digits}`);
      if (value.type === "timeout") say("caller", "(silence)");
      if (value.type === "caller_hangup") {
        say("caller", "Hung up");
        stopRing.current();
        if (liveId.current && s.status === "queued") void fetch(`/api/calls/${liveId.current}`, { method: "DELETE" });
      }
      const at = now();
      const fail = (err: unknown) => say("system", err instanceof Error ? err.message : String(err));
      try {
        resolveLookups(f, advance(f, s, value, { now: at }), demoLookup, { now: at }).then(play).catch(fail);
      } catch (err) {
        fail(err);
      }
    },
    [busy, now, play, say],
  );

  const reset = useCallback(() => {
    generation.current++;
    stopRing.current();
    stopSpeaking();
    setSession(null);
    setLines([]);
    setLive(null);
    liveId.current = null;
    setBusy(false);
    onReset();
  }, [onReset]);

  useEffect(() => () => stopRing.current(), []);

  return { session, lines, busy, voice, setVoice, clock, setClock, live, dial, input, reset };
}

function endLine(s: CallSession): string {
  switch (s.endReason) {
    case "connected":
      return `Connected to ${s.agent}. The IVR's job is done.`;
    case "voicemail":
      return "Call ended in voicemail.";
    case "transfer":
      return "Call transferred out.";
    case "caller_hangup":
      return "You hung up.";
    default:
      return "Call ended.";
  }
}

/** randomUUID only exists in secure contexts; plain http on a LAN address has none. */
function newCallId(): string {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `sim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
