#!/usr/bin/env bash
# Start a throwaway local Postgres for tests when Docker is not available.
# Usage: eval "$(scripts/test-db.sh start)"   then   scripts/test-db.sh stop
set -euo pipefail
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
DIR="${SWITCHBOARD_PGDATA:-/tmp/switchboard-pgdata}"
PORT="${SWITCHBOARD_PGPORT:-54329}"
# Postgres refuses to run as root; drop to the postgres user when needed.
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
case "${1:-}" in
  start)
    if [ ! -d "$DIR" ]; then as_pg "$PGBIN/initdb" -D "$DIR" -U postgres --auth=trust >/dev/null; fi
    as_pg "$PGBIN/pg_ctl" -D "$DIR" -o "-p $PORT -k /tmp -c max_connections=200" -l "$DIR/log" -w start >/dev/null
    as_pg "$PGBIN/createdb" -h /tmp -p "$PORT" -U postgres switchboard 2>/dev/null || true
    echo "export DATABASE_URL=postgres://postgres@localhost:$PORT/switchboard"
    ;;
  stop) as_pg "$PGBIN/pg_ctl" -D "$DIR" -m fast stop >/dev/null ;;
  *) echo "usage: $0 start|stop" >&2; exit 1 ;;
esac
