import { snapshot, type QueueStore } from "@switchboard/queue";
import type pg from "pg";
import type { Floor, TrafficLevel } from "../floor";

/**
 * The copilot's tools. Each one is a thin wrapper over the same queue engine
 * calls the wallboard uses, so the copilot can do nothing a person at the
 * wallboard could not.
 *
 * Two safety rules live here rather than in the prompt, so no wording can talk
 * the model past them:
 *   1. Tools are filtered by role on the server before the model sees them.
 *   2. Write tools never run when the model calls them. They return a
 *      proposal, and only the person pressing Confirm runs it.
 */

export type Role = "agent" | "supervisor";

export interface ToolContext {
  store: QueueStore;
  pool: pg.Pool;
  floor: Floor | null;
  /** Display name recorded in the audit log, e.g. "You". */
  actor: string;
  /** Agent id of the person using the copilot, used for monitoring. */
  selfId: string;
}

type Json = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  kind: "read" | "write";
  roles: Role[];
  schema: { type: "object"; properties: Json; required: string[]; additionalProperties: false };
  /** Throws ToolInputError on bad input. */
  validate: (input: unknown) => Json;
  /** Reads run straight away. Writes run only on confirm. */
  run: (input: Json, ctx: ToolContext) => Promise<unknown>;
  /** One line a person reads on the confirm card. Writes only. */
  describe?: (input: Json) => string;
}

export class ToolInputError extends Error {}

const QUEUES = ["tokens", "outages", "general"] as const;
const STATUSES = ["any", "available", "ringing", "on_call", "wrap_up", "offline"] as const;
const MODES = ["listen", "whisper", "barge"] as const;
const LEVELS = ["off", "steady", "busy", "surge"] as const;

const obj = (input: unknown): Json => {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ToolInputError("Expected an object.");
  return input as Json;
};
const str = (v: unknown, field: string, max = 60) => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new ToolInputError(`${field} must be a short string.`);
  return v.trim();
};
const oneOf = <T extends string>(v: unknown, field: string, values: readonly T[]): T => {
  if (typeof v !== "string" || !values.includes(v as T)) throw new ToolInputError(`${field} must be one of ${values.join(", ")}.`);
  return v as T;
};

/** Match an agent by name: exact first, then a unique prefix. Refuses ambiguity rather than guessing. */
export async function findAgent(pool: pg.Pool, name: string) {
  const { rows } = await pool.query("select id, name, status, current_call_id, queues from sb_agents order by name");
  const n = name.trim().toLowerCase();
  const exact = rows.filter((r) => r.name.toLowerCase() === n || r.id.toLowerCase() === n);
  const matches = exact.length ? exact : rows.filter((r) => r.name.toLowerCase().startsWith(n));
  if (matches.length === 0) throw new ToolInputError(`No agent called "${name}". Agents: ${rows.map((r) => r.name).join(", ")}.`);
  if (matches.length > 1) throw new ToolInputError(`"${name}" could mean ${matches.map((r) => r.name).join(" or ")}.`);
  return matches[0] as { id: string; name: string; status: string; current_call_id: string | null; queues: string[] };
}

export const TOOLS: ToolDef[] = [
  {
    name: "floor_summary",
    description:
      "Live numbers for the whole floor: callers waiting, longest wait, service level, answered and lost today per queue, and how many agents are in each state.",
    kind: "read",
    roles: ["agent", "supervisor"],
    schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    validate: (i) => (obj(i), {}),
    run: async (_, ctx) => {
      const s = await snapshot(ctx.pool);
      const states: Record<string, number> = {};
      for (const a of s.agents) states[a.status] = (states[a.status] ?? 0) + 1;
      return {
        queues: s.queues.map((q) => ({
          queue: q.id,
          waiting: q.waiting,
          longestWaitSeconds: q.longestWaitSeconds,
          serviceLevelToday: q.serviceLevel === null ? null : Math.round(q.serviceLevel * 100) / 100,
          targetSeconds: q.slaSeconds,
          answeredToday: q.answeredToday,
          hungUpToday: q.abandonedToday,
          overflowedToday: q.overflowedToday,
        })),
        agentsByStatus: states,
        openCallbacks: s.callbacks.length,
      };
    },
  },
  {
    name: "queue_details",
    description: "Detail for one queue: who is waiting (masked numbers, wait times) and which agents serve it.",
    kind: "read",
    roles: ["agent", "supervisor"],
    schema: {
      type: "object",
      properties: { queue: { type: "string", enum: [...QUEUES] } },
      required: ["queue"],
      additionalProperties: false,
    },
    validate: (i) => ({ queue: oneOf(obj(i).queue, "queue", QUEUES) }),
    run: async ({ queue }, ctx) => {
      const s = await snapshot(ctx.pool);
      return {
        stats: s.queues.find((q) => q.id === queue),
        waiting: s.waiting
          .filter((c) => c.queue === queue)
          .map((c) => ({ caller: `…${c.caller.slice(-4)}`, waitSeconds: c.waitSeconds, priority: c.priority, status: c.status })),
        agents: s.agents.filter((a) => a.queues.includes(String(queue))).map((a) => ({ name: a.name, status: a.status })),
      };
    },
  },
  {
    name: "list_agents",
    description: "Agents with their status, how long they have been in it, and their queues. Filter by status if useful.",
    kind: "read",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: { status: { type: "string", enum: [...STATUSES] } },
      required: ["status"],
      additionalProperties: false,
    },
    validate: (i) => ({ status: oneOf(obj(i).status, "status", STATUSES) }),
    run: async ({ status }, ctx) => {
      const s = await snapshot(ctx.pool);
      const now = Date.parse(s.at);
      return s.agents
        .filter((a) => status === "any" || a.status === status)
        .map((a) => ({
          name: a.name,
          status: a.status,
          secondsInStatus: Math.round((now - Date.parse(a.statusSince)) / 1000),
          queues: a.queues,
          onCallWith: a.call ? `…${a.call.caller.slice(-4)} (${a.call.queue})` : null,
          monitoredBy: s.monitors.find((m) => m.agentId === a.id)?.supervisorName ?? null,
        }));
    },
  },
  {
    name: "list_callbacks",
    description: "Callers waiting for a call back because they hung up, overflowed or left a voicemail.",
    kind: "read",
    roles: ["supervisor"],
    schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    validate: (i) => (obj(i), {}),
    run: async (_, ctx) =>
      (await snapshot(ctx.pool)).callbacks.map((c) => ({
        caller: `…${c.caller.slice(-4)}`,
        queue: c.queue,
        reason: c.reason,
        attempts: c.attempts,
        status: c.status,
        due: c.due,
      })),
  },
  {
    name: "recent_activity",
    description: "The latest entries in the audit log: who changed what, and whether a person or the copilot did it.",
    kind: "read",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 20 } },
      required: ["limit"],
      additionalProperties: false,
    },
    validate: (i) => {
      const limit = obj(i).limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 20) {
        throw new ToolInputError("limit must be a whole number from 1 to 20.");
      }
      return { limit };
    },
    run: async ({ limit }, ctx) => {
      const { rows } = await ctx.pool.query(
        "select at, actor, via, action, subject from sb_audit order by at desc, id desc limit $1",
        [limit],
      );
      return rows;
    },
  },
  {
    name: "move_agent_queues",
    description:
      "Change which queues an agent answers. Needs the user's confirmation before it happens; calling this only creates a proposal.",
    kind: "write",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: {
        agent: { type: "string", description: "Agent's name, e.g. Kemi" },
        queues: { type: "array", items: { type: "string", enum: [...QUEUES] }, minItems: 1 },
      },
      required: ["agent", "queues"],
      additionalProperties: false,
    },
    validate: (i) => {
      const o = obj(i);
      if (!Array.isArray(o.queues) || o.queues.length === 0) throw new ToolInputError("queues must list at least one queue.");
      return { agent: str(o.agent, "agent"), queues: [...new Set(o.queues.map((q) => oneOf(q, "queue", QUEUES)))] };
    },
    describe: (i) => `Set ${i.agent}'s queues to ${(i.queues as string[]).join(" and ")}`,
    run: async ({ agent, queues }, ctx) => {
      const a = await findAgent(ctx.pool, String(agent));
      const updated = await ctx.store.setQueues(a.id, queues as string[], { actor: ctx.actor, via: "copilot" });
      return { agent: updated.name, queues: updated.queues };
    },
  },
  {
    name: "set_agent_availability",
    description: "Log an agent in or out. Not possible while they are ringing or on a call. Needs the user's confirmation.",
    kind: "write",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: { agent: { type: "string" }, available: { type: "boolean" } },
      required: ["agent", "available"],
      additionalProperties: false,
    },
    validate: (i) => {
      const o = obj(i);
      if (typeof o.available !== "boolean") throw new ToolInputError("available must be true or false.");
      return { agent: str(o.agent, "agent"), available: o.available };
    },
    describe: (i) => `${i.available ? "Log in" : "Log out"} ${i.agent}`,
    run: async ({ agent, available }, ctx) => {
      const a = await findAgent(ctx.pool, String(agent));
      const updated = await ctx.store.setAvailability(a.id, Boolean(available), { actor: ctx.actor, via: "copilot" });
      return { agent: updated.name, status: updated.status };
    },
  },
  {
    name: "monitor_agent",
    description:
      "Join the call an agent is on: listen (silent), whisper (only the agent hears you) or barge (everyone hears you). Needs the user's confirmation.",
    kind: "write",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: { agent: { type: "string" }, mode: { type: "string", enum: [...MODES] } },
      required: ["agent", "mode"],
      additionalProperties: false,
    },
    validate: (i) => {
      const o = obj(i);
      return { agent: str(o.agent, "agent"), mode: oneOf(o.mode, "mode", MODES) };
    },
    describe: (i) => `${String(i.mode)[0]!.toUpperCase()}${String(i.mode).slice(1)} on ${i.agent}'s call`,
    run: async ({ agent, mode }, ctx) => {
      const a = await findAgent(ctx.pool, String(agent));
      if (!a.current_call_id || a.status !== "on_call") throw new ToolInputError(`${a.name} is not on a call right now.`);
      const m = await ctx.store.monitor(ctx.selfId, a.current_call_id, mode as (typeof MODES)[number], {
        actor: ctx.actor,
        via: "copilot",
      });
      return { agent: a.name, mode: m.mode };
    },
  },
  {
    name: "set_simulated_traffic",
    description: "Demo only: set the simulated caller arrival rate. off also logs the simulated agents out. Needs confirmation.",
    kind: "write",
    roles: ["supervisor"],
    schema: {
      type: "object",
      properties: { level: { type: "string", enum: [...LEVELS] } },
      required: ["level"],
      additionalProperties: false,
    },
    validate: (i) => ({ level: oneOf(obj(i).level, "level", LEVELS) }),
    describe: (i) => `Set simulated traffic to ${i.level}`,
    run: async ({ level }, ctx) => {
      if (!ctx.floor) throw new ToolInputError("The simulated floor is not running.");
      ctx.floor.level = level as TrafficLevel;
      await ctx.store.audit(ctx.pool, { actor: ctx.actor, via: "copilot" }, "traffic.set", String(level));
      return { level };
    },
  },
];

export function toolsFor(role: Role): ToolDef[] {
  return TOOLS.filter((t) => t.roles.includes(role));
}
