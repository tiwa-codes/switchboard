import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QueueStore, snapshot, TransitionError } from "../src";

const url = process.env.DATABASE_URL;
if (!url) {
  throw new Error("Set DATABASE_URL to a throwaway Postgres database (docker compose up -d db) to run the queue tests.");
}

const pool = new pg.Pool({ connectionString: url, max: 40 });
const store = new QueueStore(pool);

beforeAll(async () => {
  await store.migrate();
});

beforeEach(async () => {
  await pool.query("truncate sb_calls, sb_agents, sb_queues restart identity cascade");
  await store.upsertQueue({ id: "general", label: "General", slaSeconds: 20 });
  await store.upsertQueue({ id: "vip", label: "VIP", slaSeconds: 10 });
});

afterAll(async () => {
  await pool.end();
});

async function agent(id: string, queues = ["general"]) {
  await store.upsertAgent({ id, name: id.toUpperCase(), queues });
  return store.setAvailability(id, true);
}

describe("claiming calls", () => {
  it("serves higher priority first, then the longest waiting caller", async () => {
    const a = await store.enqueue({ queue: "general", caller: "+1", priority: 0 });
    const b = await store.enqueue({ queue: "general", caller: "+2", priority: 0 });
    const urgent = await store.enqueue({ queue: "general", caller: "+3", priority: 5 });
    await agent("ada");

    const order: string[] = [];
    for (let i = 0; i < 3; i++) {
      const call = await store.claimNext("ada");
      order.push(call!.id);
      await store.answer("ada", call!.id);
      await store.complete("ada", call!.id);
      await store.finishWrapUp("ada");
    }
    expect(order).toEqual([urgent.id, a.id, b.id]);
  });

  it("only offers calls from the agent's own queues", async () => {
    await store.enqueue({ queue: "vip", caller: "+1" });
    await agent("ada", ["general"]);
    expect(await store.claimNext("ada")).toBeNull();
    await agent("ngozi", ["general", "vip"]);
    expect(await store.claimNext("ngozi")).toMatchObject({ queue: "vip", status: "offered", agentId: "ngozi" });
  });

  it("does not offer calls to agents who are offline or already ringing", async () => {
    await store.enqueue({ queue: "general", caller: "+1" });
    await store.enqueue({ queue: "general", caller: "+2" });
    await store.upsertAgent({ id: "tunde", name: "Tunde", queues: ["general"] });
    expect(await store.claimNext("tunde")).toBeNull(); // offline by default

    await agent("ada");
    expect(await store.claimNext("ada")).not.toBeNull();
    expect(await store.claimNext("ada")).toBeNull(); // still ringing
  });

  it("gives one agent at most one call even when it asks many times at once", async () => {
    for (let i = 0; i < 10; i++) await store.enqueue({ queue: "general", caller: `+${i}` });
    await agent("ada");
    const results = await Promise.all(Array.from({ length: 10 }, () => store.claimNext("ada")));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("never hands one call to two agents under heavy concurrency", async () => {
    const CALLS = 300;
    const AGENTS = 30;
    await pool.query(
      `insert into sb_calls (queue, caller, priority) select 'general', '+234' || g, g % 3 from generate_series(1, $1) g`,
      [CALLS],
    );
    const ids = Array.from({ length: AGENTS }, (_, i) => `agent-${i}`);
    for (const id of ids) await agent(id);

    const handled = new Map<string, string>();
    const duplicates: string[] = [];

    // Each agent works the queue as fast as it can until nothing is left.
    await Promise.all(
      ids.map(async (id) => {
        for (;;) {
          const call = await store.claimNext(id);
          if (!call) return;
          if (handled.has(call.id)) duplicates.push(call.id);
          handled.set(call.id, id);
          await store.answer(id, call.id);
          await store.complete(id, call.id);
          await store.finishWrapUp(id);
        }
      }),
    );

    expect(duplicates).toEqual([]);
    expect(handled.size).toBe(CALLS);
    const { rows } = await pool.query(
      "select status, count(*)::int as n, max(offers)::int as max_offers from sb_calls group by status",
    );
    expect(rows).toEqual([{ status: "completed", n: CALLS, max_offers: 1 }]);
    // Work was actually shared out, not done by one lucky agent.
    expect(new Set(handled.values()).size).toBeGreaterThan(AGENTS / 2);
  });
});

describe("call lifecycle", () => {
  it("keeps a declined call's place at the front of the line", async () => {
    const first = await store.enqueue({ queue: "general", caller: "+1" });
    await store.enqueue({ queue: "general", caller: "+2" });
    await agent("ada");
    await agent("kemi");

    const offered = await store.claimNext("ada");
    expect(offered!.id).toBe(first.id);
    const back = await store.decline("ada", first.id);
    expect(back).toMatchObject({ status: "waiting", agentId: null, offers: 1 });
    expect(back.enqueuedAt).toEqual(first.enqueuedAt);

    expect((await store.claimNext("kemi"))!.id).toBe(first.id);
    expect(await store.getAgent("ada")).toMatchObject({ status: "available", currentCallId: null });
  });

  it("refuses transitions from the wrong state", async () => {
    const call = await store.enqueue({ queue: "general", caller: "+1" });
    await agent("ada");
    await expect(store.answer("ada", call.id)).rejects.toThrow(TransitionError);
    await store.claimNext("ada");
    await expect(store.complete("ada", call.id)).rejects.toThrow(/ADA is ringing, expected on_call/);
    await store.answer("ada", call.id);
    await expect(store.setAvailability("ada", false)).rejects.toThrow(/on call/);
    await expect(store.answer("ada", call.id)).rejects.toThrow(TransitionError);
  });

  it("frees the ringing agent when the caller hangs up", async () => {
    const call = await store.enqueue({ queue: "general", caller: "+1" });
    await agent("ada");
    await store.claimNext("ada");
    expect(await store.abandon(call.id)).toMatchObject({ status: "abandoned" });
    expect(await store.getAgent("ada")).toMatchObject({ status: "available", currentCallId: null });
    expect(await store.abandon(call.id)).toBeNull();
  });

  it("overflows calls that waited past their limit and leaves the rest", async () => {
    const old = await store.enqueue({ queue: "general", caller: "+1", maxWaitSeconds: 30 });
    const fresh = await store.enqueue({ queue: "general", caller: "+2", maxWaitSeconds: 30 });
    await pool.query("update sb_calls set enqueued_at = now() - interval '31 seconds' where id = $1", [old.id]);
    const swept = await store.sweepOverflow();
    expect(swept.map((c) => c.id)).toEqual([old.id]);
    expect(await store.getCall(fresh.id)).toMatchObject({ status: "waiting" });
  });
});

describe("events and wallboard", () => {
  it("publishes a notification for every change", async () => {
    const listener = await pool.connect();
    const events: { table: string; status: string }[] = [];
    listener.on("notification", (msg) => events.push(JSON.parse(msg.payload!)));
    await listener.query("listen switchboard");
    try {
      const call = await store.enqueue({ queue: "general", caller: "+1" });
      await agent("ada");
      await store.claimNext("ada");
      await store.answer("ada", call.id);
      await new Promise((r) => setTimeout(r, 100));
      expect(events.filter((e) => e.table === "sb_calls").map((e) => e.status)).toEqual([
        "waiting",
        "offered",
        "connected",
      ]);
      expect(events.some((e) => e.table === "sb_agents" && e.status === "on_call")).toBe(true);
    } finally {
      await listener.query("unlisten switchboard");
      listener.release();
    }
  });

  it("summarises queues, agents and the waiting line", async () => {
    const answered = await store.enqueue({ queue: "general", caller: "+1", context: { meterNumber: "45012345678" } });
    await store.enqueue({ queue: "general", caller: "+2" });
    await store.enqueue({ queue: "vip", caller: "+3", priority: 2 });
    await agent("ada");
    await store.claimNext("ada");
    await store.answer("ada", answered.id);
    await pool.query("update sb_calls set enqueued_at = now() - interval '45 seconds' where caller = '+2'");

    const snap = await snapshot(pool);
    const general = snap.queues.find((q) => q.id === "general")!;
    expect(general).toMatchObject({ waiting: 1, connected: 1, answeredToday: 1, serviceLevel: 1 });
    expect(general.longestWaitSeconds).toBeGreaterThanOrEqual(45);
    expect(snap.waiting.map((c) => c.caller)).toEqual(["+3", "+2"]);
    expect(snap.agents).toEqual([
      expect.objectContaining({
        id: "ada",
        status: "on_call",
        call: expect.objectContaining({ caller: "+1", context: { meterNumber: "45012345678" } }),
      }),
    ]);
  });
});
