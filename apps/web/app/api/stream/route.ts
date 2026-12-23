import { hub } from "@/lib/server/hub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Server-sent events: a fresh wallboard snapshot whenever the floor changes. */
export async function GET(request: Request) {
  let h;
  try {
    h = await hub();
  } catch {
    return new Response("Database unavailable", { status: 503 });
  }
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      unsubscribe = h.subscribe((snap) => {
        try {
          controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`));
        } catch {
          unsubscribe();
        }
      });
      request.signal.addEventListener("abort", () => {
        unsubscribe();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      unsubscribe();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
