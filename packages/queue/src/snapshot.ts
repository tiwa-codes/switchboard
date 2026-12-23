import type { Pool } from "pg";
import type { AgentStatus, CallStatus } from "./store";

export interface QueueStats {
  id: string;
  label: string;
  slaSeconds: number;
  waiting: number;
  longestWaitSeconds: number;
  connected: number;
  answeredToday: number;
  abandonedToday: number;
  overflowedToday: number;
  /** Share of resolved calls today answered within the SLA, 0 to 1, or null with no calls yet. */
  serviceLevel: number | null;
  avgWaitSeconds: number | null;
}

export interface AgentView {
  id: string;
  name: string;
  status: AgentStatus;
  statusSince: string;
  queues: string[];
  isBot: boolean;
  call: { id: string; caller: string; queue: string; context: Record<string, string> } | null;
}

export interface CallView {
  id: string;
  queue: string;
  caller: string;
  status: CallStatus;
  priority: number;
  enqueuedAt: string;
  agentName: string | null;
  waitSeconds: number;
}

export interface WallboardSnapshot {
  at: string;
  queues: QueueStats[];
  agents: AgentView[];
  /** Waiting and offered calls, in the order agents will get them. */
  waiting: CallView[];
  recent: CallView[];
}

/** One round trip worth of wallboard data. "Today" means today in the database's time zone. */
export async function snapshot(pool: Pool): Promise<WallboardSnapshot> {
  const [queues, agents, waiting, recent, now] = await Promise.all([
    pool.query(`
      select q.id, q.label, q.sla_seconds,
        count(*) filter (where c.status = 'waiting')::int as waiting,
        coalesce(extract(epoch from now() - min(c.enqueued_at) filter (where c.status = 'waiting')), 0)::float as longest_wait,
        count(*) filter (where c.status = 'connected')::int as connected,
        count(*) filter (where c.answered_at >= current_date)::int as answered_today,
        count(*) filter (where c.status = 'abandoned' and c.ended_at >= current_date)::int as abandoned_today,
        count(*) filter (where c.status = 'overflowed' and c.ended_at >= current_date)::int as overflowed_today,
        count(*) filter (where c.answered_at >= current_date
                           and c.answered_at - c.enqueued_at <= make_interval(secs => q.sla_seconds))::int as within_sla,
        avg(extract(epoch from c.answered_at - c.enqueued_at)) filter (where c.answered_at >= current_date)::float as avg_wait
      from sb_queues q
      left join sb_calls c on c.queue = q.id and (c.status in ('waiting', 'offered', 'connected') or c.enqueued_at >= current_date)
      group by q.id
      order by q.position, q.id`),
    pool.query(`
      select a.*, c.caller, c.queue as call_queue, c.context as call_context
        from sb_agents a left join sb_calls c on c.id = a.current_call_id
       order by a.is_bot, a.name`),
    pool.query(`
      select c.*, a.name as agent_name, extract(epoch from now() - c.enqueued_at)::float as wait
        from sb_calls c left join sb_agents a on a.id = c.agent_id
       where c.status in ('waiting', 'offered')
       order by c.priority desc, c.enqueued_at, c.id
       limit 40`),
    pool.query(`
      select c.*, a.name as agent_name,
             extract(epoch from coalesce(c.answered_at, c.ended_at, now()) - c.enqueued_at)::float as wait
        from sb_calls c left join sb_agents a on a.id = c.agent_id
       where c.status in ('connected', 'completed', 'abandoned', 'overflowed')
       order by coalesce(c.ended_at, c.answered_at) desc nulls last
       limit 12`),
    pool.query("select now() as now"),
  ]);

  const callView = (r: Record<string, any>): CallView => ({
    id: r.id,
    queue: r.queue,
    caller: r.caller,
    status: r.status,
    priority: r.priority,
    enqueuedAt: new Date(r.enqueued_at).toISOString(),
    agentName: r.agent_name ?? null,
    waitSeconds: Math.max(0, Math.round(r.wait)),
  });

  return {
    at: new Date(now.rows[0].now).toISOString(),
    queues: queues.rows.map((r) => {
      const resolved = r.answered_today + r.abandoned_today + r.overflowed_today;
      return {
        id: r.id,
        label: r.label,
        slaSeconds: r.sla_seconds,
        waiting: r.waiting,
        longestWaitSeconds: Math.round(r.longest_wait),
        connected: r.connected,
        answeredToday: r.answered_today,
        abandonedToday: r.abandoned_today,
        overflowedToday: r.overflowed_today,
        serviceLevel: resolved === 0 ? null : r.within_sla / resolved,
        avgWaitSeconds: r.avg_wait === null ? null : Math.round(r.avg_wait),
      };
    }),
    agents: agents.rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      statusSince: new Date(r.status_since).toISOString(),
      queues: r.queues,
      isBot: r.is_bot,
      call: r.current_call_id
        ? { id: r.current_call_id, caller: r.caller, queue: r.call_queue, context: r.call_context ?? {} }
        : null,
    })),
    waiting: waiting.rows.map(callView),
    recent: recent.rows.map(callView),
  };
}
