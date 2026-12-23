import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QueueStore } from "@switchboard/queue";
import { demoFlow } from "@switchboard/engine";
import { ready } from "@/lib/server/db";
import { handleAtCallback } from "@/lib/server/voice";
import { Floor, poisson } from "@/lib/server/floor";

if (!process.env.DATABASE_URL) {
  throw new Error("Set DATABASE_URL to a throwaway Postgres database to run the web tests.");
}

const CB = "https://switchboard.test/api/voice/at";
const OPEN = new Date("2026-12-23T09:00:00Z"); // Wednesday 10:00 in Lagos
let pool: pg.Pool;
let store: QueueStore;

beforeAll(async () => {
  ({ pool, store } = await ready());
  // Tests assume the current sample flow is the one on the line.
  await pool.query("update sb_flows set graph = $1 where id = 'published'", [JSON.stringify(demoFlow)]);
});

beforeEach(async () => {
  await pool.query("truncate sb_ivr_sessions, sb_callbacks, sb_monitors, sb_audit, sb_calls cascade");
  // Only the seeded demo staff: tests elsewhere may have left agents in a shared database.
  await pool.query("delete from sb_agents where id <> 'you' and id not like 'bot-%'");
  await pool.query("update sb_agents set status = 'offline', current_call_id = null");
});

afterAll(async () => {
  await pool.end();
});

function callback(session: string, fields: Record<string, string> = {}, query = "") {
  const form = new URLSearchParams({ sessionId: session, isActive: "1", callerNumber: "+2348031234567", ...fields });
  return handleAtCallback({ pool, store }, form, new URLSearchParams(query), CB, OPEN);
}

describe("Africa's Talking callback handler", () => {
  it("greets a known caller, reads back their balance and queues them as verified", async () => {
    const first = await callback("s1");
    expect(first).toContain("<Say>Hello Bisi, good to hear from you.</Say>");
    expect(first).toContain("For token problems, press 1.");

    expect(await callback("s1", { dtmfDigits: "1" })).toContain("Enter your 11 digit meter number");
    const queued = await callback("s1", { dtmfDigits: "45012345678" });
    expect(queued).toContain("has 3.2 units left");
    expect(queued).toContain('<Enqueue name="tokens"/>');

    const { rows } = await pool.query("select queue, caller, status, context from sb_calls");
    expect(rows).toEqual([
      {
        queue: "tokens",
        caller: "+2348031234567",
        status: "waiting",
        context: expect.objectContaining({
          meterNumber: "45012345678",
          customerName: "Bisi Adeyemi",
          verification: "verified",
          source: "africastalking",
        }),
      },
    ]);
  });

  it("marks a caller who only matches on phone number as unverified", async () => {
    await callback("s1b");
    await callback("s1b", { dtmfDigits: "1" });
    await callback("s1b", { dtmfDigits: "45098765432" }); // someone else's meter
    const { rows } = await pool.query("select context from sb_calls");
    expect(rows[0].context).toMatchObject({ verification: "phone_match", customerName: "Bisi Adeyemi" });
  });

  it("puts a voicemail caller on the callback list", async () => {
    const closed = new Date("2026-12-27T22:00:00Z");
    const form = new URLSearchParams({ sessionId: "vm1", isActive: "1", callerNumber: "+2348051112233" });
    expect(await handleAtCallback({ pool, store }, form, new URLSearchParams(), CB, closed)).toContain("<Record");
    const { rows } = await pool.query("select caller, reason, status from sb_callbacks");
    expect(rows).toEqual([{ caller: "+2348051112233", reason: "voicemail", status: "pending" }]);
  });

  it("follows the timeout redirect and falls back after too many silent attempts", async () => {
    await callback("s2");
    expect(await callback("s2", {}, "event=timeout")).toContain("Sorry, I didn&apos;t get that.");
    await callback("s2", {}, "event=timeout");
    const fallback = await callback("s2", {}, "event=timeout");
    expect(fallback).toContain('<Enqueue name="general"/>');
  });

  it("marks the queued call abandoned when the caller hangs up", async () => {
    await callback("s3");
    await callback("s3", { dtmfDigits: "0" });
    expect(await callback("s3", { isActive: "0", durationInSeconds: "30" })).toBe(
      '<?xml version="1.0" encoding="UTF-8"?><Response></Response>',
    );
    const { rows } = await pool.query("select status from sb_calls");
    expect(rows).toEqual([{ status: "abandoned" }]);
  });

  it("ignores a hangup for a call it never saw", async () => {
    expect(await callback("never-seen", { isActive: "0" })).toContain("<Response></Response>");
    const { rowCount } = await pool.query("select 1 from sb_ivr_sessions");
    expect(rowCount).toBe(0);
  });

  it("keeps a call on the flow it started with after a new flow is published", async () => {
    await callback("s4");
    const original = await pool.query("select graph from sb_flows where id = 'published'");
    try {
      const changed = structuredClone(original.rows[0].graph);
      changed.nodes.find((n: { id: string }) => n.id === "meter").data.minDigits = 4;
      changed.nodes.find((n: { id: string }) => n.id === "meter").data.maxDigits = 4;
      await pool.query("update sb_flows set graph = $1 where id = 'published'", [JSON.stringify(changed)]);
      await callback("s4", { dtmfDigits: "1" });
      // Four digits would satisfy the new flow, but this call keeps the old 11 digit rule.
      expect(await callback("s4", { dtmfDigits: "1234" })).toContain("Sorry, I didn&apos;t get that.");
    } finally {
      await pool.query("update sb_flows set graph = $1 where id = 'published'", [JSON.stringify(original.rows[0].graph)]);
    }
  });
});

describe("simulated floor", () => {
  it("draws Poisson arrivals with the right mean", () => {
    let seed = 42;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const n = 20_000;
    let total = 0;
    for (let i = 0; i < n; i++) total += poisson(0.3, random);
    expect(total / n).toBeCloseTo(0.3, 1);
  });

  it("logs bots in while traffic runs and hands a waiting call to one", async () => {
    const floor = new Floor(store, pool, { arrivals: false });
    floor.level = "steady";
    const call = await store.enqueue({ queue: "general", caller: "+2348000000009" });
    await floor.tick();
    const offered = await store.getCall(call.id);
    expect(offered?.status).toBe("offered");
    expect(offered?.agentId).toMatch(/^bot-/);
  });

  it("sends the bots home when traffic stops, so calls come to your desk", async () => {
    const floor = new Floor(store, pool, { arrivals: false });
    floor.level = "steady";
    await floor.tick();
    floor.level = "off";
    await floor.tick();
    const { rows } = await pool.query("select count(*)::int as n from sb_agents where is_bot and status <> 'offline'");
    expect(rows[0].n).toBe(0);
    await store.setAvailability("you", true);
    const call = await store.enqueue({ queue: "tokens", caller: "+2348000000010" });
    await floor.tick();
    expect(await store.getCall(call.id)).toMatchObject({ status: "offered", agentId: "you" });
  });
});
