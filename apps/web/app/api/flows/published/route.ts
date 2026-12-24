import { compile, type FlowGraph } from "@switchboard/engine";
import { publishedFlow, ready } from "@/lib/server/db";
import { handle, json } from "@/lib/server/http";
import { isDemo, switchedOff } from "@/lib/server/demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () =>
  handle(async () => {
    const { pool } = await ready();
    return json(await publishedFlow(pool));
  });

/** Publish a flow to the phone line. Flows with errors are refused. */
export const PUT = (request: Request) =>
  handle(async () => {
    // The phone line is off in the demo, so there is nothing to publish to,
    // and one visitor's flow would greet the next. The builder keeps edits in
    // the browser and the simulator runs them from there.
    if (isDemo()) {
      return switchedOff("Publishing is off in the live demo. Your flow is saved in this browser, and the phone simulator runs it from there.");
    }
    const graph = (await request.json()) as FlowGraph;
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return json({ error: "Expected a flow with nodes and edges." }, 400);
    }
    if (JSON.stringify(graph).length > 200_000) return json({ error: "Flow is too large." }, 413);
    const result = compile(graph);
    if (!result.ok) return json({ error: "The flow has errors.", issues: result.issues }, 422);
    const { pool } = await ready();
    await pool.query(
      `insert into sb_flows (id, graph, published_at) values ('published', $1, now())
       on conflict (id) do update set graph = excluded.graph, published_at = now()`,
      [JSON.stringify(graph)],
    );
    return json({ ok: true, warnings: result.issues });
  });
