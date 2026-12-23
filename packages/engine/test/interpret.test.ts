import { describe, expect, it } from "vitest";
import { advance, compile, demoFlow, FlowError, interpolate, isOpen, startCall, type CompiledFlow } from "../src";

function flow(): CompiledFlow {
  const r = compile(demoFlow);
  if (!r.ok) throw new Error("demo flow should compile");
  return r.flow;
}

// Wednesday 2026-12-23 10:00 in Lagos (UTC+1) and 22:00 the same day.
const OPEN = new Date("2026-12-23T09:00:00Z");
const CLOSED = new Date("2026-12-23T21:00:00Z");
const SUNDAY = new Date("2026-12-27T11:00:00Z");

describe("opening hours", () => {
  const hours = { timeZone: "Africa/Lagos", days: [1, 2, 3, 4, 5, 6] as const, open: "08:00", close: "20:00" };
  it("respects the time zone, the close boundary and closed days", () => {
    expect(isOpen({ ...hours, days: [...hours.days] }, OPEN)).toBe(true);
    expect(isOpen({ ...hours, days: [...hours.days] }, CLOSED)).toBe(false);
    expect(isOpen({ ...hours, days: [...hours.days] }, new Date("2026-12-23T19:00:00Z"))).toBe(false); // exactly 20:00 local
    expect(isOpen({ ...hours, days: [...hours.days] }, SUNDAY)).toBe(false);
  });
});

describe("interpreter", () => {
  it("walks to the main menu during opening hours", () => {
    const r = startCall(flow(), { callId: "c1", caller: "+2348000000001", now: OPEN });
    expect(r.session).toMatchObject({ nodeId: "main-menu", status: "awaiting_input", attempts: 0 });
    expect(r.trace.map((t) => [t.nodeId, t.via])).toEqual([
      ["start", "next"],
      ["welcome", "next"],
      ["hours", "open"],
      ["main-menu", undefined],
    ]);
    expect(r.actions.map((a) => a.type)).toEqual(["say", "gather"]);
  });

  it("sends after hours callers to voicemail without waiting", () => {
    const r = startCall(flow(), { callId: "c2", caller: "+234", now: CLOSED });
    expect(r.session).toMatchObject({ status: "ended", endReason: "voicemail", nodeId: "voicemail" });
    expect(r.actions.at(-1)).toMatchObject({ type: "record", maxSeconds: 60 });
  });

  it("collects a meter number, reads it back digit by digit and queues the call", () => {
    const f = flow();
    let r = startCall(f, { callId: "c3", caller: "+234", now: OPEN });
    r = advance(f, r.session, { type: "digits", digits: "1" }, { now: OPEN });
    expect(r.session.nodeId).toBe("meter");
    r = advance(f, r.session, { type: "digits", digits: "45012345678#" }, { now: OPEN });
    expect(r.session).toMatchObject({ status: "queued", nodeId: "q-tokens", vars: { meterNumber: "45012345678" } });
    expect(r.actions[0]).toEqual({
      type: "say",
      text: "Thanks. I have meter 4 5 0 1 2 3 4 5 6 7 8. Connecting you to the token desk.",
    });
    expect(r.actions[1]).toMatchObject({ type: "enqueue", queue: "tokens", priority: 1 });
  });

  it("retries a bad key, then falls back after the last attempt", () => {
    const f = flow();
    let r = startCall(f, { callId: "c4", caller: "+234", now: OPEN });
    r = advance(f, r.session, { type: "digits", digits: "7" }, { now: OPEN });
    expect(r.session).toMatchObject({ nodeId: "main-menu", attempts: 1 });
    expect(r.actions.map((a) => a.type)).toEqual(["say", "gather"]);
    r = advance(f, r.session, { type: "timeout" }, { now: OPEN });
    expect(r.session.attempts).toBe(2);
    r = advance(f, r.session, { type: "digits", digits: "8" }, { now: OPEN });
    expect(r.session).toMatchObject({ status: "queued", nodeId: "q-general", attempts: 0 });
    expect(r.trace[0]).toMatchObject({ via: "fallback" });
  });

  it("rejects meter numbers of the wrong length", () => {
    const f = flow();
    let r = startCall(f, { callId: "c5", caller: "+234", now: OPEN });
    r = advance(f, r.session, { type: "digits", digits: "1" }, { now: OPEN });
    r = advance(f, r.session, { type: "digits", digits: "123" }, { now: OPEN });
    expect(r.session).toMatchObject({ nodeId: "meter", attempts: 1 });
    expect(r.session.vars.meterNumber).toBeUndefined();
  });

  it("connects or overflows a queued call", () => {
    const f = flow();
    const r = startCall(f, { callId: "c6", caller: "+234", now: OPEN });
    const queued = advance(f, r.session, { type: "digits", digits: "0" }, { now: OPEN });

    const answered = advance(f, queued.session, { type: "agent_answered", agent: "Ada" });
    expect(answered.session).toMatchObject({ status: "connected", agent: "Ada" });

    const overflowed = advance(f, queued.session, { type: "queue_overflow" });
    expect(overflowed.session).toMatchObject({ status: "ended", endReason: "voicemail" });
    // The original session is never mutated.
    expect(queued.session.status).toBe("queued");
  });

  it("ends on caller hangup from any waiting state and refuses further input", () => {
    const f = flow();
    const r = startCall(f, { callId: "c7", caller: "+234", now: OPEN });
    const gone = advance(f, r.session, { type: "caller_hangup" });
    expect(gone.session).toMatchObject({ status: "ended", endReason: "caller_hangup" });
    expect(() => advance(f, gone.session, { type: "digits", digits: "1" })).toThrow(FlowError);
  });

  it("rejects inputs that make no sense for the current node", () => {
    const f = flow();
    const r = startCall(f, { callId: "c8", caller: "+234", now: OPEN });
    expect(() => advance(f, r.session, { type: "agent_answered", agent: "Ada" })).toThrow(/menu node cannot handle/);
  });
});

describe("interpolate", () => {
  it("fills variables and leaves unknown ones empty", () => {
    expect(interpolate("Hi {{ name }}, ref {{ref}}.{{missing}}", { name: "Bisi", ref: "12" })).toBe("Hi Bisi, ref 12.");
  });
});
