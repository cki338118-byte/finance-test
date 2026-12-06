#!/usr/bin/env bash
# Локальный PostgreSQL 16 для тестов базы (временный кластер, порт 54329).
#   scripts/test-db.sh start   — поднять (при первом запуске создать кластер и базу banker_test)
#   scripts/test-db.sh stop    — остановить
#   scripts/test-db.sh url     — напечатать строку подключения для TEST_DATABASE_URL
# Postgres не запускается от root, поэтому под root команды выполняются от пользователя postgres.
set -euo pipefail

PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="${BANKER_PG_DIR:-/tmp/banker-pg}"
PORT="${BANKER_PG_PORT:-54329}"
DB="banker_test"

as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

case "${1:-}" in
  start)
    if [ ! -f "$DATA/PG_VERSION" ]; then
      mkdir -p "$DATA"
      [ "$(id -u)" = 0 ] && chown postgres "$DATA"
      as_pg "$PGBIN/initdb" -D "$DATA" -A trust -U postgres >/dev/null
    fi
    if ! as_pg "$PGBIN/pg_isready" -h 127.0.0.1 -p "$PORT" >/dev/null 2>&1; then
      as_pg "$PGBIN/pg_ctl" -D "$DATA" -l "$DATA/server.log" -w \
        -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=$DATA -c fsync=off -c synchronous_commit=off" start >/dev/null
    fi
    if ! as_pg "$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -Atc "select 1 from pg_database where datname='$DB'" | grep -q 1; then
      as_pg "$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres "$DB"
    fi
    echo "postgres://postgres@127.0.0.1:$PORT/$DB"
    ;;
  stop)
    as_pg "$PGBIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null 2>&1 || true
    ;;
  url)
    echo "postgres://postgres@127.0.0.1:$PORT/$DB"
    ;;
  *)
    echo "usage: $0 start|stop|url" >&2
    exit 2
    ;;
esac
