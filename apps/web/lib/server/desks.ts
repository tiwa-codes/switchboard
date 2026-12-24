import { randomBytes, timingSafeEqual } from "node:crypto";
import type { QueueStore } from "@switchboard/queue";
import type pg from "pg";
import { DEMO_LIMITS, GUEST_DESKS, isDemo } from "./demo";
import { YOU } from "./db";

/**
 * Who is sitting at which desk.
 *
 * Run locally, there is one human desk ("you") and whoever opens the
 * wallboard sits at it. In demo mode strangers share the floor, so each
 * visitor leases a guest desk from a small pool. The lease lives in an
 * HttpOnly cookie holding the desk id and a random token, so a visitor can't
 * drive someone else's desk by guessing its id.
 */

export const DESK_COOKIE = "sb_desk";

export interface Desk {
  id: string;
  name: string;
}

interface Lease {
  token: string;
  seen: number;
}

/** The lease table. Pure, so the rules can be tested without a server. */
export class DeskLeases {
  private leases = new Map<string, Lease>();

  constructor(
    private readonly desks: readonly Desk[],
    private readonly idleMs: number,
  ) {}

  /** The desk this cookie holds, refreshed, or null if the lease is gone. */
  check(cookie: string | undefined, now = Date.now()): Desk | null {
    const [id, token] = (cookie ?? "").split(".");
    if (!id || !token) return null;
    const lease = this.leases.get(id);
    if (!lease || !sameToken(lease.token, token)) return null;
    lease.seen = now;
    return this.desks.find((d) => d.id === id) ?? null;
  }

  /** Lease a free desk. Returns null when every desk is taken. */
  take(now = Date.now()): { desk: Desk; cookie: string } | null {
    const desk = this.desks.find((d) => !this.leases.has(d.id));
    if (!desk) return null;
    const token = randomBytes(16).toString("hex");
    this.leases.set(desk.id, { token, seen: now });
    return { desk, cookie: `${desk.id}.${token}` };
  }

  /** Desks whose visitor has gone quiet. The caller winds them down, then releases them. */
  idle(now = Date.now()): string[] {
    return [...this.leases].filter(([, l]) => now - l.seen > this.idleMs).map(([id]) => id);
  }

  release(id: string) {
    this.leases.delete(id);
  }

  clear() {
    this.leases.clear();
  }

  leased(): Set<string> {
    return new Set(this.leases.keys());
  }
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const g = globalThis as unknown as { __switchboardLeases?: DeskLeases };

export function leases(): DeskLeases {
  g.__switchboardLeases ??= new DeskLeases(GUEST_DESKS, DEMO_LIMITS.deskIdleMs);
  return g.__switchboardLeases;
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function cookieHeader(request: Request, value: string): string {
  const secure = request.headers.get("x-forwarded-proto") === "https" || request.url.startsWith("https:");
  return `${DESK_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure ? "; Secure" : ""}`;
}

export interface DeskResolution {
  desk: Desk | null;
  /** Set-Cookie value when a new lease was handed out. */
  setCookie?: string;
}

/**
 * The desk for this request. Outside demo mode that is always "you". In demo
 * mode it is the visitor's leased desk, or a new one if `lease` is set and a
 * desk is free.
 */
export function deskFor(request: Request, opts: { lease: boolean }): DeskResolution {
  if (!isDemo()) return { desk: { id: YOU.id, name: YOU.name } };
  const table = leases();
  const held = table.check(readCookie(request, DESK_COOKIE));
  if (held) return { desk: held };
  if (!opts.lease) return { desk: null };
  const taken = table.take();
  if (!taken) return { desk: null };
  return { desk: taken.desk, setCookie: cookieHeader(request, taken.cookie) };
}

/** Attach a new lease's cookie, and the desk id, to a response. */
export function withDesk(res: Response, r: DeskResolution): Response {
  if (r.setCookie) res.headers.append("Set-Cookie", r.setCookie);
  if (r.desk) res.headers.set("X-Switchboard-Desk", r.desk.id);
  return res;
}

/**
 * Put a desk back the way a new visitor should find it: no call, no
 * monitoring, no claimed callback, logged out.
 */
export async function windDown(store: QueueStore, pool: pg.Pool, deskId: string): Promise<void> {
  const by = { actor: "Demo", via: "system" as const };
  await store.stopMonitoring(deskId, by).catch(() => false);
  const { rows } = await pool.query("select id from sb_callbacks where claimed_by = $1 and status = 'claimed'", [deskId]);
  for (const r of rows) await store.resolveCallback(deskId, r.id, "no_answer", by).catch(() => {});
  const agent = await store.getAgent(deskId);
  if (agent?.currentCallId) {
    if (agent.status === "ringing") await store.decline(deskId, agent.currentCallId).catch(() => {});
    if (agent.status === "on_call") await store.complete(deskId, agent.currentCallId).catch(() => {});
  }
  const after = await store.getAgent(deskId);
  if (after?.status === "wrap_up") await store.finishWrapUp(deskId).catch(() => {});
  await store.setAvailability(deskId, false).catch(() => {});
}
