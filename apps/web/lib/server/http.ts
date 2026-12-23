import { TransitionError } from "@switchboard/queue";

export const json = (body: unknown, status = 200) => Response.json(body, { status });

/** Turn known failures into clean HTTP errors and let the rest surface as 500s. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof TransitionError) return json({ error: err.message }, 409);
    if (err instanceof SyntaxError) return json({ error: "Request body is not valid JSON." }, 400);
    const message = err instanceof Error ? err.message : String(err);
    if (/ECONNREFUSED|connect|password authentication/i.test(message)) {
      return json({ error: "Database unavailable. Start Postgres with docker compose up -d db." }, 503);
    }
    console.error(err);
    return json({ error: "Something went wrong." }, 500);
  }
}
