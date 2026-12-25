import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { audioRouting, MAX_CALLBACK_ATTEMPTS, QueueStore, snapshot, TransitionError } from "../src";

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
  await pool.query("truncate sb_audit, sb_calls, sb_agents, sb_queues restart identity cascade");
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

describe("longest idle dispatch", () => {
  it("offers the call to whoever has been free longest", async () => {
    await agent("ada");
    await agent("tunde");
    await agent("kemi");
    await pool.query(`update sb_agents set status_since = now() - (interval '1 minute' * case id when 'tunde' then 9 when 'ada' then 3 else 1 end)`);
    const call = await store.enqueue({ queue: "general", caller: "+1" });
    expect(await store.dispatch()).toEqual([{ callId: call.id, agentId: "tunde" }]);
  });

  it("walks the whole line, matching each caller to an agent who serves their queue", async () => {
    const vip = await store.enqueue({ queue: "vip", caller: "+1", priority: 5 });
    const gen = await store.enqueue({ queue: "general", caller: "+2" });
    await agent("ada", ["general"]); // cannot take the VIP caller at the head of the line
    expect(await store.dispatch()).toEqual([{ callId: gen.id, agentId: "ada" }]);
    expect(await store.getCall(vip.id)).toMatchObject({ status: "waiting" });
  });

  it("never double books when several dispatchers race", async () => {
    await pool.query(`insert into sb_calls (queue, caller) select 'general', '+234' || g from generate_series(1, 120) g`);
    for (let i = 0; i < 40; i++) await agent(`a${i}`);
    const results = (await Promise.all(Array.from({ length: 8 }, () => store.dispatch(40)))).flat();
    const calls = new Set(results.map((r) => r.callId));
    const agents = new Set(results.map((r) => r.agentId));
    expect(calls.size).toBe(results.length);
    expect(agents.size).toBe(results.length);
    expect(results.length).toBe(40);
  });
});

describe("taking a specific caller", () => {
  const lead = async (id = "lead") => {
    await store.upsertAgent({ id, name: id, queues: ["general"], role: "supervisor" });
    return id;
  };

  it("connects the chosen caller even when they are not next, and logs who did it", async () => {
    await store.enqueue({ queue: "general", caller: "+1", priority: 5 });
    const chosen = await store.enqueue({ queue: "general", caller: "+2" });
    await lead(); // offline: a supervisor can step in without joining the rota
    const call = await store.take("lead", chosen.id, { actor: "Lead" });
    expect(call).toMatchObject({ id: chosen.id, status: "connected", agentId: "lead", offers: 1 });
    expect(await store.getAgent("lead")).toMatchObject({ status: "on_call", currentCallId: chosen.id });
    const { rows } = await pool.query("select actor, action, subject from sb_audit");
    expect(rows).toEqual([{ actor: "Lead", action: "call.take", subject: "+2" }]);
  });

  it("refuses agents, busy desks, other queues and callers who already left the line", async () => {
    const a = await store.enqueue({ queue: "general", caller: "+1" });
    const b = await store.enqueue({ queue: "general", caller: "+2" });
    const vip = await store.enqueue({ queue: "vip", caller: "+3" });
    await agent("ada");
    await expect(store.take("ada", a.id)).rejects.toThrow(/supervisor/);
    await lead();
    await expect(store.take("lead", vip.id)).rejects.toThrow(/queue/);
    await store.take("lead", a.id);
    await expect(store.take("lead", b.id)).rejects.toThrow(TransitionError);
    await lead("second");
    await expect(store.take("second", a.id)).rejects.toThrow(/first/);
  });

  it("gives a caller to exactly one desk when supervisors and dispatchers race", async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => lead(`lead-${i}`)));
    for (let i = 0; i < 4; i++) await agent(`agent-${i}`);
    for (let round = 0; round < 10; round++) {
      const call = await store.enqueue({ queue: "general", caller: `+${round}` });
      const results = await Promise.allSettled([...ids.map((id) => store.take(id, call.id)), store.dispatch(), store.dispatch()]);
      const taken = results.slice(0, ids.length).filter((r) => r.status === "fulfilled").length;
      const { rows } = await pool.query("select id from sb_agents where current_call_id = $1", [call.id]);
      expect(rows).toHaveLength(1);
      expect(taken).toBeLessThanOrEqual(1);
      await pool.query("update sb_agents set status = 'available', current_call_id = null where current_call_id = $1", [call.id]);
      await pool.query("update sb_calls set status = 'completed', ended_at = now() where id = $1", [call.id]);
    }
  });

  it("puts answered calls on the agent's timeline and counts earlier calls from the same number", async () => {
    const first = await store.enqueue({ queue: "general", caller: "+1" });
    await agent("ada");
    await store.claimNext("ada");
    await store.answer("ada", first.id);
    await store.complete("ada", first.id);
    await store.enqueue({ queue: "general", caller: "+1", context: { plan: "Prepaid" } });
    const snap = await snapshot(pool);
    expect(snap.timeline).toHaveLength(1);
    expect(snap.timeline[0]).toMatchObject({ callId: first.id, agentId: "ada", queue: "general" });
    expect(snap.timeline[0]!.end).not.toBeNull();
    expect(snap.waiting[0]).toMatchObject({ caller: "+1", earlierCalls: 1, context: { plan: "Prepaid" } });
  });
});

describe("missed call recovery", () => {
  async function lose(caller: string, how: "abandon" | "overflow", waitedSeconds: number) {
    const call = await store.enqueue({ queue: "general", caller, maxWaitSeconds: 30 });
    await pool.query("update sb_calls set enqueued_at = now() - make_interval(secs => $2) where id = $1", [call.id, waitedSeconds]);
    if (how === "abandon") await store.abandon(call.id);
    else await store.sweepOverflow();
    return call;
  }

  it("creates one callback per lost caller and skips quick misdials", async () => {
    await lose("+111", "abandon", 12);
    await lose("+111", "abandon", 20); // same caller again: still one callback
    await lose("+222", "overflow", 40);
    await lose("+333", "abandon", 2); // hung up after two seconds
    const { rows } = await pool.query("select caller, reason from sb_callbacks order by caller");
    expect(rows).toEqual([
      { caller: "+111", reason: "abandoned" },
      { caller: "+222", reason: "overflowed" },
    ]);
  });

  it("hands callbacks out oldest first, one per agent, and retries unanswered ones", async () => {
    await lose("+111", "abandon", 12);
    await store.requestCallback({ caller: "+444", queue: "general", reason: "voicemail" });
    await agent("ada");
    const first = await store.claimCallback("ada");
    expect(first).toMatchObject({ caller: "+111", status: "claimed" });
    await expect(store.claimCallback("ada")).rejects.toThrow(/already has a callback/);

    const retry = await store.resolveCallback("ada", first!.id, "no_answer");
    expect(retry).toMatchObject({ status: "pending", attempts: 1 });
    // Not due yet, so the next claim gets the voicemail caller instead.
    expect(await store.claimCallback("ada")).toMatchObject({ caller: "+444" });
  });

  it("drops a callback after the last failed attempt", async () => {
    await store.requestCallback({ caller: "+555", queue: "general", reason: "voicemail" });
    await agent("ada");
    let cb = null;
    for (let i = 0; i < MAX_CALLBACK_ATTEMPTS; i++) {
      await pool.query("update sb_callbacks set not_before = now()");
      const claimed = await store.claimCallback("ada");
      cb = await store.resolveCallback("ada", claimed!.id, "no_answer");
    }
    expect(cb).toMatchObject({ status: "dropped", attempts: MAX_CALLBACK_ATTEMPTS });
    // Dropped no longer blocks a new request from the same number.
    expect(await store.requestCallback({ caller: "+555", queue: "general", reason: "voicemail" })).not.toBeNull();
  });
});

describe("supervisor monitoring", () => {
  async function liveCall() {
    const call = await store.enqueue({ queue: "general", caller: "+2348000000001" });
    await agent("ada");
    await store.claimNext("ada");
    await store.answer("ada", call.id);
    await store.upsertAgent({ id: "sup", name: "Sade", queues: ["general"], role: "supervisor" });
    return call;
  }

  it("routes audio correctly for each mode", () => {
    expect(audioRouting("listen")).toEqual({ supervisorHearsCall: true, agentHearsSupervisor: false, callerHearsSupervisor: false });
    expect(audioRouting("whisper")).toEqual({ supervisorHearsCall: true, agentHearsSupervisor: true, callerHearsSupervisor: false });
    expect(audioRouting("barge")).toEqual({ supervisorHearsCall: true, agentHearsSupervisor: true, callerHearsSupervisor: true });
  });

  it("lets a supervisor listen, whisper, then barge, and logs each step", async () => {
    const call = await liveCall();
    const m1 = await store.monitor("sup", call.id, "listen");
    const m2 = await store.monitor("sup", call.id, "whisper");
    await store.monitor("sup", call.id, "barge");
    expect(m2.id).toBe(m1.id); // a mode change, not a second monitor
    const { rows } = await pool.query("select actor, action from sb_audit order by id");
    expect(rows).toEqual([
      { actor: "Sade", action: "monitor.listen" },
      { actor: "Sade", action: "monitor.whisper" },
      { actor: "Sade", action: "monitor.barge" },
    ]);
  });

  it("refuses agents, unconnected calls, own calls and a second supervisor", async () => {
    const call = await liveCall();
    await expect(store.monitor("ada", call.id, "listen")).rejects.toThrow(/not a supervisor/);
    const waiting = await store.enqueue({ queue: "general", caller: "+2" });
    await expect(store.monitor("sup", waiting.id, "listen")).rejects.toThrow(/connected/);
    await store.upsertAgent({ id: "sup2", name: "Femi", queues: ["general"], role: "supervisor" });
    await store.monitor("sup", call.id, "listen");
    await expect(store.monitor("sup2", call.id, "listen")).rejects.toThrow(/Another supervisor/);
  });

  it("keeps a monitoring supervisor out of the queue and ends monitoring when the call ends", async () => {
    const call = await liveCall();
    await store.setAvailability("sup", true);
    await store.monitor("sup", call.id, "listen");
    await store.enqueue({ queue: "general", caller: "+3" });
    expect(await store.dispatch()).toEqual([]);
    expect(await store.claimNext("sup")).toBeNull();

    await store.complete("ada", call.id);
    expect(await store.activeMonitor("sup")).toBeNull();
    expect(await store.dispatch()).toEqual([expect.objectContaining({ agentId: "sup" })]);
  });
});

describe("queue reassignment", () => {
  it("moves an agent between queues and records who asked", async () => {
    await agent("ada", ["general"]);
    await store.setQueues("ada", ["vip", "general", "vip"], { actor: "Sade", via: "copilot" });
    expect((await store.getAgent("ada"))!.queues).toEqual(["vip", "general"]);
    await expect(store.setQueues("ada", ["nope"], { actor: "Sade" })).rejects.toThrow(/Unknown queue: nope/);
    const { rows } = await pool.query("select actor, via, action, subject from sb_audit");
    expect(rows).toEqual([{ actor: "Sade", via: "copilot", action: "agent.queues", subject: "ADA" }]);
  });
});
