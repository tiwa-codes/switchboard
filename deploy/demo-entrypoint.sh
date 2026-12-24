#!/bin/sh
# Start a small throwaway Postgres, then the app. Postgres runs as the
# postgres user and the app as node; nothing runs as root after this script.
set -eu

PGDATA=/tmp/pgdata
PGBIN=$(dirname "$(ls /usr/lib/postgresql/*/bin/pg_ctl | sort -V | tail -n 1)")
as() { user=$1; shift; runuser -u "$user" -- "$@"; }

mkdir -p "$PGDATA" /run/postgresql
chown postgres:postgres "$PGDATA" /run/postgresql

as postgres "$PGBIN/initdb" -D "$PGDATA" -U postgres --auth=trust -E UTF8 >/dev/null

# Sized for a 512 MB instance. Durability settings are off because the data
# is meant to vanish with the container anyway.
as postgres "$PGBIN/pg_ctl" -D "$PGDATA" -w -l "$PGDATA/log" -o "\
  -c listen_addresses=127.0.0.1 -c max_connections=20 \
  -c shared_buffers=24MB -c work_mem=2MB -c maintenance_work_mem=16MB \
  -c fsync=off -c synchronous_commit=off -c full_page_writes=off" start
as postgres "$PGBIN/createdb" -h 127.0.0.1 -U postgres switchboard

exec runuser -u node -- node apps/web/server.js
