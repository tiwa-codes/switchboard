import type { Planner } from "./copilot";
import type { ToolDef } from "./tools";

/**
 * A rule based planner for when no Claude credentials are set. It covers the
 * common requests with the same tools, the same role filtering and the same
 * confirm cards, so the copilot is always demoable.
 */

type Call = { tool: string; input: Record<string, unknown> };

const QUEUES = ["tokens", "outages", "general"];
const LEVELS = ["off", "steady", "busy", "surge"];

/** Turn a message into tool calls. Exported for tests. */
export function planOffline(message: string): Call[] {
  const m = message.toLowerCase().replace(/[?.!,]/g, " ").replace(/\s+/g, " ").trim();
  const name = (s: string | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
  const queuesIn = (s: string) => QUEUES.filter((q) => new RegExp(`\\b${q}\\b`).test(s));

  let r: RegExpExecArray | null;
  if ((r = /\b(listen|whisper|barge)(?: in)?(?: (?:to|on|into))? (\w+)/.exec(m))) {
    return [{ tool: "monitor_agent", input: { agent: name(r[2]), mode: r[1] } }];
  }
  if ((r = /\b(?:move|put|switch|assign) (\w+) (?:to|on|onto|into) (.+)/.exec(m)) && queuesIn(r[2]!).length) {
    return [{ tool: "move_agent_queues", input: { agent: name(r[1]), queues: queuesIn(r[2]!) } }];
  }
  if ((r = /\b(?:log|sign|put|take) (\w+) (out|off|offline)\b/.exec(m)) || (r = /\b(?:log|sign) (?:out|off) (\w+)/.exec(m))) {
    return [{ tool: "set_agent_availability", input: { agent: name(r[1]), available: false } }];
  }
  if ((r = /\b(?:log|sign|bring|put) (\w+) (in|on|online|back)\b/.exec(m))) {
    return [{ tool: "set_agent_availability", input: { agent: name(r[1]), available: true } }];
  }
  const level = LEVELS.find((l) => new RegExp(`\\b(traffic|callers|calls)\\b.*\\b${l}\\b|\\b${l}\\b.*\\b(traffic|mode)\\b`).test(m));
  if (level && /\b(set|turn|switch|make|start|stop|go)\b/.test(m)) {
    return [{ tool: "set_simulated_traffic", input: { level } }];
  }
  if (/\bcall ?backs?\b/.test(m)) return [{ tool: "list_callbacks", input: {} }];
  if (/\b(activity|audit|log|what happened|who changed)\b/.test(m)) return [{ tool: "recent_activity", input: { limit: 8 } }];
  if ((r = /\bwho(?:'s| is| are)? (available|free|ringing|on (?:a )?calls?|in wrap ?up|offline|logged out)\b/.exec(m))) {
    const s = r[1]!;
    const status = /avail|free/.test(s) ? "available" : /ring/.test(s) ? "ringing" : /call/.test(s) ? "on_call" : /wrap/.test(s) ? "wrap_up" : "offline";
    return [{ tool: "list_agents", input: { status } }];
  }
  if (/\b(agents|team|staff)\b/.test(m)) return [{ tool: "list_agents", input: { status: "any" } }];
  const q = queuesIn(m);
  if (q.length === 1) return [{ tool: "queue_details", input: { queue: q[0] } }];
  return [{ tool: "floor_summary", input: {} }];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Turn a tool result into a sentence or two. */
function describe(call: Call, raw: string, isError: boolean): string {
  if (isError) return raw.replace(/^Invalid input: /, "");
  const data = JSON.parse(raw);
  switch (call.tool) {
    case "floor_summary": {
      const queues = data.queues as { queue: string; waiting: number; longestWaitSeconds: number; hungUpToday: number; overflowedToday: number; answeredToday: number }[];
      const waiting = queues.reduce((n, q) => n + q.waiting, 0);
      const worst = [...queues].sort((a, b) => b.longestWaitSeconds - a.longestWaitSeconds)[0];
      const lost = queues.reduce((n, q) => n + q.hungUpToday + q.overflowedToday, 0);
      const answered = queues.reduce((n, q) => n + q.answeredToday, 0);
      const free = data.agentsByStatus.available ?? 0;
      return [
        `${plural(waiting, "caller")} waiting${waiting && worst ? `, longest ${mmss(worst.longestWaitSeconds)} in ${worst.queue}` : ""}.`,
        `${answered} answered and ${lost} lost today, ${plural(free, "agent")} free, ${plural(data.openCallbacks, "callback")} open.`,
      ].join(" ");
    }
    case "queue_details": {
      const free = data.agents.filter((a: { status: string }) => a.status === "available").length;
      return `${data.stats.label}: ${plural(data.waiting.length, "caller")} waiting, longest ${mmss(data.stats.longestWaitSeconds)}. ${plural(data.agents.length, "agent")} serve it and ${free} ${free === 1 ? "is" : "are"} free.`;
    }
    case "list_agents":
      return data.length
        ? data.map((a: { name: string; status: string; secondsInStatus: number }) => `${a.name} (${a.status.replace("_", " ")} ${mmss(a.secondsInStatus)})`).join(", ") + "."
        : "No agents match that.";
    case "list_callbacks":
      return data.length
        ? `${plural(data.length, "callback")} open: ${data.map((c: { caller: string; reason: string }) => `${c.caller} (${c.reason})`).join(", ")}.`
        : "No callbacks waiting.";
    case "recent_activity":
      return data.length
        ? data.map((e: { actor: string; via: string; action: string; subject: string | null }) => `${e.actor}${e.via === "copilot" ? " via copilot" : ""}: ${e.action}${e.subject ? ` ${e.subject}` : ""}`).join("; ") + "."
        : "Nothing logged yet.";
    default:
      return `I've proposed this: ${data.proposal}. Press Confirm on the card to go ahead.`;
  }
}

export class OfflinePlanner implements Planner {
  readonly engine = "offline" as const;

  async turn({ message, tools, execute }: Parameters<Planner["turn"]>[0]): Promise<string> {
    const lines: string[] = [];
    for (const call of planOffline(message)) {
      if (!tools.some((t: ToolDef) => t.name === call.tool)) {
        lines.push(`That needs a supervisor. As an agent you can ask about the floor and the queues.`);
        continue;
      }
      const out = await execute(call.tool, call.input);
      lines.push(describe(call, out.content, out.isError));
    }
    return lines.join(" ");
  }
}
