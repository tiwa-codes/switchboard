/**
 * Database schema. Idempotent, so migrate() can run on every boot.
 *
 * Every change to a call or an agent fires pg_notify on the "switchboard"
 * channel. The wallboard listens to that channel instead of polling.
 */
export const SCHEMA_SQL = /* sql */ `
create table if not exists sb_queues (
  id          text primary key,
  label       text not null,
  sla_seconds integer not null default 20 check (sla_seconds > 0),
  position    integer not null default 0
);

create table if not exists sb_agents (
  id              text primary key,
  name            text not null,
  status          text not null default 'offline'
                  check (status in ('offline', 'available', 'ringing', 'on_call', 'wrap_up')),
  status_since    timestamptz not null default now(),
  queues          text[] not null default '{}',
  current_call_id uuid,
  is_bot          boolean not null default false
);

create table if not exists sb_calls (
  id            uuid primary key default gen_random_uuid(),
  queue         text not null references sb_queues(id),
  caller        text not null,
  priority      integer not null default 0,
  status        text not null default 'waiting'
                check (status in ('waiting', 'offered', 'connected', 'completed', 'abandoned', 'overflowed')),
  context       jsonb not null default '{}'::jsonb,
  max_wait_seconds integer not null default 120,
  enqueued_at   timestamptz not null default now(),
  offered_at    timestamptz,
  answered_at   timestamptz,
  ended_at      timestamptz,
  agent_id      text references sb_agents(id),
  offers        integer not null default 0
);

-- The claim query reads only waiting calls, best first.
create index if not exists sb_calls_waiting_idx
  on sb_calls (queue, priority desc, enqueued_at, id) where status = 'waiting';
create index if not exists sb_calls_recent_idx on sb_calls (enqueued_at desc);

create or replace function sb_notify() returns trigger language plpgsql as $$
begin
  perform pg_notify('switchboard', json_build_object(
    'table', tg_table_name, 'id', new.id, 'status', new.status
  )::text);
  return new;
end $$;

drop trigger if exists sb_calls_notify on sb_calls;
create trigger sb_calls_notify after insert or update on sb_calls
  for each row execute function sb_notify();

drop trigger if exists sb_agents_notify on sb_agents;
create trigger sb_agents_notify after insert or update on sb_agents
  for each row execute function sb_notify();
`;
