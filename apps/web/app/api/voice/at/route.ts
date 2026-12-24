import { ready } from "@/lib/server/db";
import { hub } from "@/lib/server/hub";
import { handleAtCallback } from "@/lib/server/voice";
import { isDemo } from "@/lib/server/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * In mock mode (the default) a ?clock=open or ?clock=closed query pins the
 * time of day, so the opening hours branch can be tried at any hour. Set
 * AT_MODE=live when a real Africa's Talking number points here.
 */
const CLOCKS: Record<string, string> = {
  open: "2026-12-23T09:00:00Z", // Wednesday 10:00 in Lagos
  closed: "2026-12-27T22:00:00Z", // Sunday 23:00 in Lagos
};

/**
 * Africa's Talking voice callback. Point your number's callback URL here, or
 * drive it locally with `pnpm mock-call`.
 */
export async function POST(request: Request) {
  // No phone line is attached to the public demo. Try it with the builder's simulator instead.
  if (isDemo()) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const live = process.env.AT_MODE === "live";
  const clock = !live ? CLOCKS[url.searchParams.get("clock") ?? ""] : undefined;
  const base = (process.env.PUBLIC_URL ?? url.origin).replace(/\/$/, "");
  const callbackUrl = `${base}/api/voice/at${clock ? `?clock=${url.searchParams.get("clock")}` : ""}`;
  try {
    await hub();
    const deps = await ready();
    const form = new URLSearchParams(await request.text());
    const xml = await handleAtCallback(deps, form, url.searchParams, callbackUrl, clock ? new Date(clock) : new Date());
    return new Response(xml, { headers: { "Content-Type": "application/xml" } });
  } catch (err) {
    const bad = err instanceof Error && /sessionId/.test(err.message);
    if (!bad) console.error("[voice] callback failed", err);
    return new Response(bad ? "Bad request" : "Server error", { status: bad ? 400 : 500 });
  }
}
