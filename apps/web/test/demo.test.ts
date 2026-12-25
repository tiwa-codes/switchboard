import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QueueStore } from "@switchboard/queue";
import { demoFlow } from "@switchboard/engine";

// Switch demo mode on before anything boots the runtime, so guest desks get seeded.
process.env.DEMO_MODE = "1";
process.env.ANTHROPIC_API_KEY = "sk-not-a-real-key"; // the demo must ignore it

const { ready } = await import("@/lib/server/db");
const { hub } = await import("@/lib/server/hub");
const { DEMO_LIMITS, GUEST_DESKS, RateLimiter, markActivity } = await import("@/lib/server/demo");
const { DeskLeases, leases } = await import("@/lib/server/desks");
const desk = await import("@/app/api/desk/route");
const calls = await import("@/app/api/calls/route");
const flows = await import("@/app/api/flows/published/route");
const voice = await import("@/app/api/voice/at/route");
const copilotRoute = await import("@/app/api/copilot/route");

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to a throwaway Postgres database to run the web tests.");

let pool: pg.Pool;
let store: QueueStore;
let ip = 0;

/** A visitor: their own address (so rate limits don't collide between tests) and cookie jar. */
function visitor() {
  const addr = `203.0.113.${++ip}`;
  let cookie = "";
  const send = async (path: string, init: RequestInit = {}) => {
    const req = new Request(`https://demo.test${path}`, {
      ...init,
      headers: { "content-type": "application/json", "x-forwarded-for": addr, cookie, ...(init.headers ?? {}) },
    });
    return req;
  };
  const keep = (res: Response) => {
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return res;
  };
  return {
    addr,
    get cookie() {
      return cookie;
    },
    getDesk: async () => keep(await desk.GET(await send("/api/desk"))),
    act: async (action: string, extra: Record<string, unknown> = {}) =>
      keep(await desk.POST(await send("/api/desk", { method: "POST", body: JSON.stringify({ action, ...extra }) }))),
    placeCall: async () =>
      calls.POST(await send("/api/calls", { method: "POST", body: JSON.stringify({ queue: "tokens", caller: "+2348031234567" }) })),
    ask: async (message: string) =>
      keep(
        await copilotRoute.POST(
          await send("/api/copilot", {
            method: "POST",
            body: JSON.stringify({ conversationId: `conv-${addr.replaceAll(".", "-")}`, role: "supervisor", message }),
          }),
        ),
      ),
  };
}

beforeAll(async () => {
  ({ pool, store } = await ready());
  // Keep the simulated floor still: these tests drive every change themselves.
  const h = await hub();
  h.floor!.stop();
  h.floor!.start = () => {};
});

beforeEach(async () => {
  await pool.query("truncate sb_ivr_sessions, sb_callbacks, sb_monitors, sb_audit, sb_calls cascade");
  await pool.query("delete from sb_agents where id <> 'you' and id not like 'bot-%' and id not like 'guest-%'");
  for (const d of GUEST_DESKS) await store.upsertAgent({ ...d, isBot: false });
  await pool.query("update sb_agents set status = 'offline', current_call_id = null");
  await pool.query("update sb_flows set graph = $1 where id = 'published'", [JSON.stringify(demoFlow)]);
  leases().clear();
});

afterAll(async () => {
  delete process.env.DEMO_MODE;
  delete process.env.ANTHROPIC_API_KEY;
  await pool.end();
});

describe("rate limiter", () => {
  it("allows a burst up to the budget, refuses the next, and refills over time", () => {
    const rl = new RateLimiter(3);
    expect([rl.take("a", 0), rl.take("a", 0), rl.take("a", 0), rl.take("a", 0)]).toEqual([true, true, true, false]);
    expect(rl.take("b", 0)).toBe(true); // other visitors are unaffected
    expect(rl.take("a", 20_000)).toBe(true); // a third of a minute buys one more
    expect(rl.take("a", 20_000)).toBe(false);
  });

  it("forgets the least recently seen visitors past its size limit", () => {
    const rl = new RateLimiter(1, 2);
    rl.take("a", 0);
    rl.take("b", 0);
    rl.take("c", 0); // pushes "a" out
    expect(rl.take("a", 0)).toBe(true);
    expect(rl.take("c", 0)).toBe(false);
  });
});

describe("desk leases", () => {
  const desks = [
    { id: "guest-1", name: "Guest 1" },
    { id: "guest-2", name: "Guest 2" },
  ];

  it("hands out each desk once, then says the floor is full", () => {
    const t = new DeskLeases(desks, 1000);
    const a = t.take(0)!;
    const b = t.take(0)!;
    expect([a.desk.id, b.desk.id]).toEqual(["guest-1", "guest-2"]);
    expect(t.take(0)).toBeNull();
  });

  it("only honours a cookie with the right token", () => {
    const t = new DeskLeases(desks, 1000);
    const a = t.take(0)!;
    expect(t.check(a.cookie, 10)?.id).toBe("guest-1");
    expect(t.check("guest-1.0000", 10)).toBeNull();
    expect(t.check("guest-1", 10)).toBeNull();
    expect(t.check(undefined, 10)).toBeNull();
  });

  it("reports desks that went quiet, and a released desk can be leased again", () => {
    const t = new DeskLeases(desks, 1000);
    const a = t.take(0)!;
    t.take(0);
    t.check(a.cookie, 900); // the first visitor is still around
    expect(t.idle(1500)).toEqual(["guest-2"]);
    t.release("guest-2");
    expect(t.take(1500)?.desk.id).toBe("guest-2");
  });
});

describe("demo mode routes", () => {
  it("gives each visitor a desk of their own, and desk actions only touch that desk", async () => {
    const ann = visitor();
    const ben = visitor();
    const a = await (await ann.getDesk()).json();
    const b = await (await ben.getDesk()).json();
    expect(a.desk.id).toMatch(/^guest-/);
    expect(b.desk.id).toMatch(/^guest-/);
    expect(a.desk.id).not.toBe(b.desk.id);
    expect(ann.cookie).toMatch(/^sb_desk=/);

    // Asking again with the cookie keeps the same desk.
    expect((await (await ann.getDesk()).json()).desk.id).toBe(a.desk.id);

    const res = await ann.act("available");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-switchboard-desk")).toBe(a.desk.id);
    expect((await store.getAgent(a.desk.id))?.status).toBe("available");
    expect((await store.getAgent(b.desk.id))?.status).toBe("offline");
    expect((await store.getAgent("you"))?.status ?? "offline").toBe("offline");
  });

  it("sets the cookie as Secure and HttpOnly", async () => {
    const res = await visitor().getDesk();
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax; Max-Age=86400; Secure/);
  });

  it("says the floor is full once every desk is taken", async () => {
    for (let i = 0; i < DEMO_LIMITS.desks; i++) expect((await (await visitor().getDesk()).json()).desk).not.toBeNull();
    const late = await (await visitor().getDesk()).json();
    expect(late.desk).toBeNull();
    expect(late.error).toMatch(/Every demo desk is taken/);
  });

  it("leaves empty guest desks and the local \"you\" desk off the wallboard", async () => {
    const ann = visitor();
    const mine = (await (await ann.getDesk()).json()).desk.id;
    const snap = await (await hub()).current();
    const guests = snap.agents.filter((a) => a.id.startsWith("guest-")).map((a) => a.id);
    expect(guests).toEqual([mine]);
    expect(snap.agents.map((a) => a.id)).not.toContain("you");
  });

  it("does not put the local \"you\" desk back on the floor when it resets", async () => {
    const { resetFloor } = await import("@/lib/server/db");
    // A database first used outside demo mode has a "you" desk, possibly logged in.
    await store.upsertAgent({ id: "you", name: "You", queues: ["tokens"], isBot: false });
    await pool.query("update sb_agents set status = 'available' where id = 'you'");
    await resetFloor({ store, pool });
    expect((await store.getAgent("you"))?.status).toBe("offline");
  });

  it("switches off publishing and the phone line webhook", async () => {
    const put = await flows.PUT(new Request("https://demo.test/api/flows/published", { method: "PUT", body: JSON.stringify(demoFlow) }));
    expect(put.status).toBe(403);
    expect((await put.json()).error).toMatch(/Publishing is off in the live demo/);

    const call = await voice.POST(
      new Request("https://demo.test/api/voice/at", { method: "POST", body: "sessionId=s1&isActive=1&callerNumber=%2B2348031234567" }),
    );
    expect(call.status).toBe(404);
  });

  it("caps how many callers can wait at once", async () => {
    await pool.query(
      `insert into sb_calls (queue, caller) select 'general', '+2348000000000' from generate_series(1, $1)`,
      [DEMO_LIMITS.waitingCalls],
    );
    const res = await visitor().placeCall();
    expect(res.status).toBe(429);
  });

  it("rate limits a visitor who writes too fast", async () => {
    const v = visitor();
    const codes: number[] = [];
    for (let i = 0; i < DEMO_LIMITS.writesPerMinute + 1; i++) codes.push((await v.placeCall()).status);
    expect(codes.slice(0, -1).every((c) => c === 201)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    expect((await visitor().placeCall()).status).toBe(201); // someone else still gets through
  });

  it("uses the offline copilot even when an API key is set", async () => {
    const res = await visitor().ask("how's the floor?");
    expect(res.status).toBe(200);
    expect((await res.json()).engine).toBe("offline");
  });

  it("runs a copilot change as the visitor's desk", async () => {
    const ann = visitor();
    const mine = (await (await ann.getDesk()).json()).desk;
    const turn = await (await ann.ask("log Tunde out")).json();
    expect(turn.proposals).toHaveLength(1);
    const confirm = await import("@/app/api/copilot/confirm/route");
    const res = await confirm.POST(
      new Request("https://demo.test/api/copilot/confirm", {
        method: "POST",
        headers: { "x-forwarded-for": ann.addr, cookie: ann.cookie },
        body: JSON.stringify({ proposalId: turn.proposals[0].id, conversationId: `conv-${ann.addr.replaceAll(".", "-")}`, role: "supervisor" }),
      }),
    );
    expect(res.status).toBe(200);
    const { rows } = await pool.query("select actor, via from sb_audit order by at desc limit 1");
    expect(rows[0]).toEqual({ actor: mine.name, via: "copilot" });
  });
});

describe("demo upkeep", () => {
  it("winds down a desk whose visitor left, and gives it back to the pool", async () => {
    const ann = visitor();
    const mine = (await (await ann.getDesk()).json()).desk.id;
    await ann.act("available");
    const call = await store.enqueue({ queue: "tokens", caller: "+2348031234567" });
    await store.dispatch();
    expect((await store.getAgent(mine))?.status).toBe("ringing");

    const h = await hub();
    const later = Date.now() + DEMO_LIMITS.deskIdleMs + 1000;
    markActivity(later); // other visitors are still about, so this is not an idle reset
    await h.upkeep(later);

    expect((await store.getAgent(mine))?.status).toBe("offline");
    expect((await store.getCall(call.id))?.status).toBe("waiting"); // the caller goes back in line, not lost
    expect(leases().leased().has(mine)).toBe(false);
  });

  it("resets a floor nobody has touched for a while, once", async () => {
    const ann = visitor();
    await ann.getDesk();
    await store.enqueue({ queue: "tokens", caller: "+2348031234567" });
    await pool.query("update sb_agents set queues = '{general}' where id = 'bot-kemi'");
    await pool.query("update sb_flows set graph = '{\"nodes\":[],\"edges\":[]}' where id = 'published'");

    const h = await hub();
    h.floor!.level = "surge";
    const quietSince = Date.now();
    markActivity(quietSince);
    await h.upkeep(quietSince + DEMO_LIMITS.idleResetMs + 1000);

    const { rows: callRows } = await pool.query("select count(*)::int as n from sb_calls");
    expect(callRows[0].n).toBe(0);
    expect((await store.getAgent("bot-kemi"))?.queues).toEqual(["tokens", "outages", "general"]);
    const { rows: flowRows } = await pool.query("select graph from sb_flows where id = 'published'");
    expect(flowRows[0].graph.id).toBe(demoFlow.id);
    expect(h.floor!.level).toBe("steady");
    expect(leases().leased().size).toBe(0);

    // A second pass in the same quiet spell leaves new work alone.
    await store.enqueue({ queue: "tokens", caller: "+2348031234567" });
    await h.upkeep(quietSince + DEMO_LIMITS.idleResetMs + 60_000);
    const { rows: again } = await pool.query("select count(*)::int as n from sb_calls");
    expect(again[0].n).toBe(1);
  });
});
