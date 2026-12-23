import { describe, expect, it } from "vitest";
import {
  advance,
  compile,
  demoFlow,
  demoLookup,
  FlowError,
  interpolate,
  isOpen,
  resolveLookups,
  startCall,
  type CallInput,
  type CallSession,
  type CompiledFlow,
} from "../src";

function flow(): CompiledFlow {
  const r = compile(demoFlow);
  if (!r.ok) throw new Error("demo flow should compile");
  return r.flow;
}

/** Start a call and settle any lookups against the demo records, as a host would. */
const dial = (f: CompiledFlow, now: Date, caller = "+2348031234567") =>
  resolveLookups(f, startCall(f, { callId: "c", caller, now }), demoLookup, { now });
const send = (f: CompiledFlow, s: CallSession, input: CallInput, now = OPEN) =>
  resolveLookups(f, advance(f, s, input, { now }), demoLookup, { now });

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
  it("greets a known caller by name and walks to the main menu during opening hours", async () => {
    const r = await dial(flow(), OPEN);
    expect(r.session).toMatchObject({ nodeId: "main-menu", status: "awaiting_input", attempts: 0 });
    expect(r.trace.map((t) => [t.nodeId, t.via])).toEqual([
      ["start", "next"],
      ["welcome", "next"],
      ["lookup-caller", undefined],
      ["lookup-caller", "found"],
      ["greet", "next"],
      ["hours", "open"],
      ["main-menu", undefined],
    ]);
    expect(r.session.vars).toMatchObject({ customer_firstName: "Bisi", customer_meterNumber: "45012345678" });
    expect(r.actions.map((a) => a.type)).toEqual(["say", "say", "gather"]);
    expect(r.actions[1]).toEqual({ type: "say", text: "Hello Bisi, good to hear from you." });
  });

  it("skips the greeting for an unknown number", async () => {
    const r = await dial(flow(), OPEN, "+2347000000000");
    expect(r.trace.find((t) => t.nodeId === "lookup-caller" && t.via)).toMatchObject({ via: "not_found" });
    expect(r.actions.map((a) => a.type)).toEqual(["say", "gather"]);
  });

  it("parks on a lookup until the host answers, and never sends it to the phone network", () => {
    const r = startCall(flow(), { callId: "c", caller: "+2348031234567", now: OPEN });
    expect(r.session.status).toBe("awaiting_lookup");
    expect(r.actions.at(-1)).toEqual({ type: "lookup", source: "customers", key: "caller", value: "+2348031234567" });
  });

  it("treats a failing data source as not found instead of dropping the call", async () => {
    const f = flow();
    const r = await resolveLookups(f, startCall(f, { callId: "c", caller: "+234", now: OPEN }), async () => {
      throw new Error("CRM is down");
    }, { now: OPEN });
    expect(r.session.nodeId).toBe("main-menu");
  });

  it("sends after hours callers to voicemail without waiting", async () => {
    const r = await dial(flow(), CLOSED);
    expect(r.session).toMatchObject({ status: "ended", endReason: "voicemail", nodeId: "voicemail" });
    expect(r.actions.at(-1)).toMatchObject({ type: "record", maxSeconds: 60 });
  });

  it("collects a meter number, reads back its balance digit by digit and queues the call", async () => {
    const f = flow();
    let r = await dial(f, OPEN);
    r = await send(f, r.session, { type: "digits", digits: "1" });
    expect(r.session.nodeId).toBe("meter");
    r = await send(f, r.session, { type: "digits", digits: "45012345678#" });
    expect(r.session).toMatchObject({ status: "queued", nodeId: "q-tokens", vars: { meterNumber: "45012345678", meter_units: "3.2" } });
    expect(r.actions[0]).toEqual({
      type: "say",
      text: "Thanks. Meter 4 5 0 1 2 3 4 5 6 7 8 has 3.2 units left. Connecting you to the token desk.",
    });
    expect(r.actions[1]).toMatchObject({ type: "enqueue", queue: "tokens", priority: 1 });
  });

  it("still queues a caller whose meter is not on file", async () => {
    const f = flow();
    let r = await dial(f, OPEN);
    r = await send(f, r.session, { type: "digits", digits: "1" });
    r = await send(f, r.session, { type: "digits", digits: "99999999999" });
    expect(r.trace.some((t) => t.nodeId === "meter-unknown")).toBe(true);
    expect(r.session).toMatchObject({ status: "queued", nodeId: "q-tokens" });
  });

  it("retries a bad key, then falls back after the last attempt", async () => {
    const f = flow();
    let r = await dial(f, OPEN);
    r = await send(f, r.session, { type: "digits", digits: "7" });
    expect(r.session).toMatchObject({ nodeId: "main-menu", attempts: 1 });
    expect(r.actions.map((a) => a.type)).toEqual(["say", "gather"]);
    r = await send(f, r.session, { type: "timeout" });
    expect(r.session.attempts).toBe(2);
    r = await send(f, r.session, { type: "digits", digits: "8" });
    expect(r.session).toMatchObject({ status: "queued", nodeId: "q-general", attempts: 0 });
    expect(r.trace[0]).toMatchObject({ via: "fallback" });
  });

  it("rejects meter numbers of the wrong length", async () => {
    const f = flow();
    let r = await dial(f, OPEN);
    r = await send(f, r.session, { type: "digits", digits: "1" });
    r = await send(f, r.session, { type: "digits", digits: "123" });
    expect(r.session).toMatchObject({ nodeId: "meter", attempts: 1 });
    expect(r.session.vars.meterNumber).toBeUndefined();
  });

  it("connects or overflows a queued call", async () => {
    const f = flow();
    const r = await dial(f, OPEN);
    const queued = await send(f, r.session, { type: "digits", digits: "0" });

    const answered = advance(f, queued.session, { type: "agent_answered", agent: "Ada" });
    expect(answered.session).toMatchObject({ status: "connected", agent: "Ada" });

    const overflowed = advance(f, queued.session, { type: "queue_overflow" });
    expect(overflowed.session).toMatchObject({ status: "ended", endReason: "voicemail" });
    // The original session is never mutated.
    expect(queued.session.status).toBe("queued");
  });

  it("ends on caller hangup from any waiting state and refuses further input", async () => {
    const f = flow();
    const r = await dial(f, OPEN);
    const gone = advance(f, r.session, { type: "caller_hangup" });
    expect(gone.session).toMatchObject({ status: "ended", endReason: "caller_hangup" });
    expect(() => advance(f, gone.session, { type: "digits", digits: "1" })).toThrow(FlowError);
  });

  it("rejects inputs that make no sense for the current node", async () => {
    const f = flow();
    const r = await dial(f, OPEN);
    expect(() => advance(f, r.session, { type: "agent_answered", agent: "Ada" })).toThrow(/menu node cannot handle/);
  });
});

describe("interpolate", () => {
  it("fills variables and leaves unknown ones empty", () => {
    expect(interpolate("Hi {{ name }}, ref {{ref}}.{{missing}}", { name: "Bisi", ref: "12" })).toBe("Hi Bisi, ref 12.");
  });
});
