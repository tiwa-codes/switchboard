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
create index if not exists sb_calls_caller_idx on sb_calls (caller, enqueued_at);
create index if not exists sb_calls_agent_idx on sb_calls (agent_id, answered_at) where answered_at is not null;

alter table sb_agents add column if not exists role text not null default 'agent';
do $$ begin
  alter table sb_agents add constraint sb_agents_role_check check (role in ('agent', 'supervisor'));
exception when duplicate_object then null;
end $$;

-- Callers we lost and owe a call back. One open callback per number, however
-- many times they tried.
create table if not exists sb_callbacks (
  id             uuid primary key default gen_random_uuid(),
  caller         text not null,
  queue          text not null references sb_queues(id),
  reason         text not null check (reason in ('abandoned', 'overflowed', 'voicemail')),
  source_call_id uuid references sb_calls(id),
  status         text not null default 'pending' check (status in ('pending', 'claimed', 'done', 'dropped')),
  attempts       integer not null default 0,
  not_before     timestamptz not null default now(),
  claimed_by     text references sb_agents(id),
  created_at     timestamptz not null default now(),
  closed_at      timestamptz
);
create unique index if not exists sb_callbacks_open_caller on sb_callbacks (caller) where status in ('pending', 'claimed');
create unique index if not exists sb_callbacks_one_per_agent on sb_callbacks (claimed_by) where status = 'claimed';

-- A supervisor attached to a live call. Audio routing per mode lives in monitor.ts.
create table if not exists sb_monitors (
  id            uuid primary key default gen_random_uuid(),
  call_id       uuid not null references sb_calls(id),
  supervisor_id text not null references sb_agents(id),
  mode          text not null check (mode in ('listen', 'whisper', 'barge')),
  started_at    timestamptz not null default now(),
  ended_at      timestamptz
);
create unique index if not exists sb_monitors_one_per_call on sb_monitors (call_id) where ended_at is null;
create unique index if not exists sb_monitors_one_per_supervisor on sb_monitors (supervisor_id) where ended_at is null;

-- Who did what. "via" separates a person clicking from the copilot acting for them.
create table if not exists sb_audit (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  actor   text not null,
  via     text not null default 'ui' check (via in ('ui', 'copilot', 'system', 'webhook')),
  action  text not null,
  subject text,
  detail  jsonb not null default '{}'::jsonb
);
create index if not exists sb_audit_recent_idx on sb_audit (at desc);

create or replace function sb_notify() returns trigger language plpgsql as $$
declare row jsonb := to_jsonb(new);
begin
  perform pg_notify('switchboard', json_build_object(
    'table', tg_table_name, 'id', row->>'id', 'status', coalesce(row->>'status', row->>'mode', row->>'action')
  )::text);
  return new;
end $$;

-- A caller who waited at least 5 seconds and then hung up or overflowed gets
-- a callback. Shorter hang ups are usually misdials, so they are skipped.
create or replace function sb_lost_call_callback() returns trigger language plpgsql as $$
begin
  if new.status in ('abandoned', 'overflowed') and old.status is distinct from new.status
     and coalesce(new.ended_at, now()) - new.enqueued_at >= interval '5 seconds' then
    insert into sb_callbacks (caller, queue, reason, source_call_id)
    values (new.caller, new.queue, new.status, new.id)
    on conflict do nothing;
  end if;
  return new;
end $$;

drop trigger if exists sb_calls_lost on sb_calls;
create trigger sb_calls_lost after update of status on sb_calls
  for each row execute function sb_lost_call_callback();

drop trigger if exists sb_calls_notify on sb_calls;
create trigger sb_calls_notify after insert or update on sb_calls
  for each row execute function sb_notify();

drop trigger if exists sb_agents_notify on sb_agents;
create trigger sb_agents_notify after insert or update on sb_agents
  for each row execute function sb_notify();

drop trigger if exists sb_callbacks_notify on sb_callbacks;
create trigger sb_callbacks_notify after insert or update on sb_callbacks
  for each row execute function sb_notify();

drop trigger if exists sb_monitors_notify on sb_monitors;
create trigger sb_monitors_notify after insert or update on sb_monitors
  for each row execute function sb_notify();

drop trigger if exists sb_audit_notify on sb_audit;
create trigger sb_audit_notify after insert on sb_audit
  for each row execute function sb_notify();
`;
