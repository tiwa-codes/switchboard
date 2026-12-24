/**
 * Public demo mode.
 *
 * Set DEMO_MODE=1 to run Switchboard as a hosted demo that strangers can try
 * without breaking it for the next visitor or running up a bill:
 *
 * - every visitor gets a desk of their own on the shared floor (see desks.ts)
 * - the copilot always uses the offline planner, so no model calls are made
 * - the phone line webhook and flow publishing are switched off
 * - writes are rate limited per visitor, and the floor has hard caps
 * - the floor resets itself after a quiet spell
 *
 * Read the environment on every call so tests can switch it on and off.
 */
export function isDemo(): boolean {
  return /^(1|true|yes|on)$/i.test(process.env.DEMO_MODE ?? "");
}

export const DEMO_LIMITS = {
  /** Visitor desks on the floor at once. */
  desks: 8,
  /** A desk with no activity for this long goes back to the pool. */
  deskIdleMs: 15 * 60_000,
  /** Callers waiting at once, across all queues. */
  waitingCalls: 120,
  /** Open callbacks (pending or claimed). */
  openCallbacks: 60,
  /** Writes per visitor per minute. */
  writesPerMinute: 40,
  /** Reset the floor after this long with nobody watching or clicking. */
  idleResetMs: 10 * 60_000,
};

/** The visitor desks. Each is a team lead: an agent who can also supervise. */
export const GUEST_DESKS = Array.from({ length: DEMO_LIMITS.desks }, (_, i) => ({
  id: `guest-${i + 1}`,
  name: `Guest ${i + 1}`,
  queues: ["tokens", "outages", "general"],
  role: "supervisor" as const,
}));

const json = (body: unknown, status: number) => Response.json(body, { status });

/** The reply for a feature the demo switches off. */
export function switchedOff(message: string): Response {
  return json({ error: message, demo: true }, 403);
}

/**
 * Token bucket per key. Each key may spend `perMinute` tokens, refilled
 * smoothly, so a short burst of clicks is fine but a script hammering the
 * API is not.
 */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly perMinute: number,
    private readonly maxKeys = 5000,
  ) {}

  take(key: string, now = Date.now()): boolean {
    const rate = this.perMinute / 60_000;
    const b = this.buckets.get(key) ?? { tokens: this.perMinute, at: now };
    b.tokens = Math.min(this.perMinute, b.tokens + (now - b.at) * rate);
    b.at = now;
    const ok = b.tokens >= 1;
    if (ok) b.tokens -= 1;
    this.buckets.delete(key); // re-insert so the map stays in least-recently-used order
    this.buckets.set(key, b);
    while (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value!);
    return ok;
  }
}

const g = globalThis as unknown as { __switchboardLimiter?: RateLimiter; __switchboardActivity?: number };

/** Who is asking. Hosts like Render put the visitor's address first in X-Forwarded-For. */
export function visitorKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "local";
}

/**
 * Call at the top of every write route. Outside demo mode it does nothing.
 * In demo mode it returns a 429 once a visitor goes over their budget.
 */
export function limitWrites(request: Request): Response | null {
  markActivity();
  if (!isDemo()) return null;
  g.__switchboardLimiter ??= new RateLimiter(DEMO_LIMITS.writesPerMinute);
  if (g.__switchboardLimiter.take(visitorKey(request))) return null;
  return json({ error: "That's a lot of clicks. Give the demo a few seconds and try again.", demo: true }, 429);
}

/** Last time a visitor did anything. The idle reset uses it. */
export function markActivity(now = Date.now()) {
  g.__switchboardActivity = now;
}

export function lastActivity(): number {
  return g.__switchboardActivity ?? Date.now();
}
