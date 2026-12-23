import type { Pool, PoolClient, QueryResultRow } from "pg";
import { SCHEMA_SQL } from "./schema";

export type AgentStatus = "offline" | "available" | "ringing" | "on_call" | "wrap_up";
export type CallStatus = "waiting" | "offered" | "connected" | "completed" | "abandoned" | "overflowed";

export interface Call {
  id: string;
  queue: string;
  caller: string;
  priority: number;
  status: CallStatus;
  context: Record<string, string>;
  maxWaitSeconds: number;
  enqueuedAt: Date;
  offeredAt: Date | null;
  answeredAt: Date | null;
  endedAt: Date | null;
  agentId: string | null;
  offers: number;
}

export interface Agent {
  id: string;
  name: string;
  status: AgentStatus;
  statusSince: Date;
  queues: string[];
  currentCallId: string | null;
  isBot: boolean;
}

/** Raised when a call or agent is not in the state an operation needs. */
export class TransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransitionError";
  }
}

const toCall = (r: QueryResultRow): Call => ({
  id: r.id,
  queue: r.queue,
  caller: r.caller,
  priority: r.priority,
  status: r.status,
  context: r.context ?? {},
  maxWaitSeconds: r.max_wait_seconds,
  enqueuedAt: r.enqueued_at,
  offeredAt: r.offered_at,
  answeredAt: r.answered_at,
  endedAt: r.ended_at,
  agentId: r.agent_id,
  offers: r.offers,
});

const toAgent = (r: QueryResultRow): Agent => ({
  id: r.id,
  name: r.name,
  status: r.status,
  statusSince: r.status_since,
  queues: r.queues,
  currentCallId: r.current_call_id,
  isBot: r.is_bot,
});

/**
 * The queue engine. Every state change happens inside one transaction that
 * locks the rows it touches, so the database is the single source of truth
 * even with many app servers and many agents clicking at once.
 */
export class QueueStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    // A lock stops two booting servers from racing on CREATE OR REPLACE.
    const client = await this.pool.connect();
    try {
      await client.query("select pg_advisory_lock(7240021)");
      await client.query(SCHEMA_SQL);
    } finally {
      await client.query("select pg_advisory_unlock(7240021)").catch(() => {});
      client.release();
    }
  }

  async upsertQueue(q: { id: string; label: string; slaSeconds?: number; position?: number }): Promise<void> {
    await this.pool.query(
      `insert into sb_queues (id, label, sla_seconds, position) values ($1, $2, $3, $4)
       on conflict (id) do update set label = excluded.label, sla_seconds = excluded.sla_seconds, position = excluded.position`,
      [q.id, q.label, q.slaSeconds ?? 20, q.position ?? 0],
    );
  }

  async upsertAgent(a: { id: string; name: string; queues: string[]; isBot?: boolean }): Promise<Agent> {
    const { rows } = await this.pool.query(
      `insert into sb_agents (id, name, queues, is_bot) values ($1, $2, $3, $4)
       on conflict (id) do update set name = excluded.name, queues = excluded.queues, is_bot = excluded.is_bot
       returning *`,
      [a.id, a.name, a.queues, a.isBot ?? false],
    );
    return toAgent(rows[0]!);
  }

  async enqueue(input: {
    queue: string;
    caller: string;
    priority?: number;
    maxWaitSeconds?: number;
    context?: Record<string, string>;
  }): Promise<Call> {
    const { rows } = await this.pool.query(
      `insert into sb_calls (queue, caller, priority, max_wait_seconds, context)
       values ($1, $2, $3, $4, $5) returning *`,
      [input.queue, input.caller, input.priority ?? 0, input.maxWaitSeconds ?? 120, input.context ?? {}],
    );
    return toCall(rows[0]!);
  }

  async getCall(id: string): Promise<Call | null> {
    const { rows } = await this.pool.query("select * from sb_calls where id = $1", [id]);
    return rows[0] ? toCall(rows[0]) : null;
  }

  async getAgent(id: string): Promise<Agent | null> {
    const { rows } = await this.pool.query("select * from sb_agents where id = $1", [id]);
    return rows[0] ? toAgent(rows[0]) : null;
  }

  /** Log in or out. Only allowed while the agent is not handling a call. */
  async setAvailability(agentId: string, available: boolean): Promise<Agent> {
    return this.tx(async (db) => {
      const agent = await this.lockAgent(db, agentId);
      if (agent.status === "ringing" || agent.status === "on_call") {
        throw new TransitionError(`${agent.name} is ${agent.status.replace("_", " ")} and cannot change availability.`);
      }
      return this.setAgent(db, agentId, available ? "available" : "offline", null);
    });
  }

  /**
   * Hand the best waiting call to an available agent.
   *
   * The agent row is locked first so one agent can never be offered two
   * calls. The call is picked with FOR UPDATE SKIP LOCKED, so concurrent
   * agents each take a different call instead of queueing behind one lock.
   * Ordering: priority first, then longest waiting.
   */
  async claimNext(agentId: string): Promise<Call | null> {
    return this.tx(async (db) => {
      const { rows: agents } = await db.query(
        "select * from sb_agents where id = $1 and status = 'available' for update",
        [agentId],
      );
      const agent = agents[0];
      if (!agent) return null;

      const { rows: picked } = await db.query(
        `select id from sb_calls
          where status = 'waiting' and queue = any($1::text[])
          order by priority desc, enqueued_at, id
          limit 1
          for update skip locked`,
        [agent.queues],
      );
      const callId = picked[0]?.id as string | undefined;
      if (!callId) return null;

      const { rows } = await db.query(
        `update sb_calls set status = 'offered', agent_id = $2, offered_at = now(), offers = offers + 1
          where id = $1 returning *`,
        [callId, agentId],
      );
      await this.setAgent(db, agentId, "ringing", callId);
      return toCall(rows[0]!);
    });
  }

  async answer(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "ringing", callId);
      const call = await this.moveCall(db, callId, "offered", "connected", "answered_at = now()");
      await this.setAgent(db, agentId, "on_call", callId);
      return call;
    });
  }

  /** Agent rejected the offer or let it ring out. The call keeps its place in line. */
  async decline(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "ringing", callId);
      const call = await this.moveCall(db, callId, "offered", "waiting", "agent_id = null, offered_at = null");
      await this.setAgent(db, agentId, "available", null);
      return call;
    });
  }

  async complete(agentId: string, callId: string): Promise<Call> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "on_call", callId);
      const call = await this.moveCall(db, callId, "connected", "completed", "ended_at = now()");
      await this.setAgent(db, agentId, "wrap_up", null);
      return call;
    });
  }

  async finishWrapUp(agentId: string): Promise<Agent> {
    return this.tx(async (db) => {
      await this.expectAgent(db, agentId, "wrap_up", null);
      return this.setAgent(db, agentId, "available", null);
    });
  }

  /** Caller hung up before reaching an agent. Frees a ringing agent if there is one. */
  async abandon(callId: string): Promise<Call | null> {
    return this.tx(async (db) => {
      const { rows } = await db.query(
        `update sb_calls set status = 'abandoned', ended_at = now()
          where id = $1 and status in ('waiting', 'offered') returning *`,
        [callId],
      );
      const row = rows[0];
      if (!row) return null;
      if (row.agent_id) {
        await db.query(
          `update sb_agents set status = 'available', status_since = now(), current_call_id = null
            where id = $1 and current_call_id = $2`,
          [row.agent_id, callId],
        );
      }
      return toCall(row);
    });
  }

  /**
   * Move waiting calls past their max wait to overflowed. Skip locked rows so
   * a sweep never blocks an agent claiming a call at the same moment.
   */
  async sweepOverflow(): Promise<Call[]> {
    const { rows } = await this.pool.query(
      `with expired as (
         select id from sb_calls
          where status = 'waiting' and enqueued_at + make_interval(secs => max_wait_seconds) <= now()
          for update skip locked
       )
       update sb_calls c set status = 'overflowed', ended_at = now()
         from expired where c.id = expired.id
       returning c.*`,
    );
    return rows.map(toCall);
  }

  // ---------------------------------------------------------------- helpers

  async tx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query("begin");
      const result = await fn(db);
      await db.query("commit");
      return result;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  }

  private async lockAgent(db: PoolClient, agentId: string): Promise<Agent> {
    const { rows } = await db.query("select * from sb_agents where id = $1 for update", [agentId]);
    if (!rows[0]) throw new TransitionError(`No agent ${agentId}.`);
    return toAgent(rows[0]);
  }

  private async expectAgent(db: PoolClient, agentId: string, status: AgentStatus, callId: string | null) {
    const agent = await this.lockAgent(db, agentId);
    if (agent.status !== status || agent.currentCallId !== callId) {
      throw new TransitionError(`${agent.name} is ${agent.status}, expected ${status}${callId ? ` on call ${callId}` : ""}.`);
    }
    return agent;
  }

  private async setAgent(db: PoolClient, agentId: string, status: AgentStatus, callId: string | null) {
    const { rows } = await db.query(
      `update sb_agents set status = $2, status_since = now(), current_call_id = $3 where id = $1 returning *`,
      [agentId, status, callId],
    );
    return toAgent(rows[0]!);
  }

  private async moveCall(db: PoolClient, callId: string, from: CallStatus, to: CallStatus, extra: string) {
    const { rows } = await db.query(
      `update sb_calls set status = $3, ${extra} where id = $1 and status = $2 returning *`,
      [callId, from, to],
    );
    if (!rows[0]) {
      const current = await db.query("select status from sb_calls where id = $1", [callId]);
      const now = current.rows[0]?.status ?? "missing";
      throw new TransitionError(`Call ${callId} is ${now}, expected ${from}.`);
    }
    return toCall(rows[0]);
  }
}
