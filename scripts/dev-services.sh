#!/usr/bin/env bash
# Local Postgres + Redis for SyncRoom development and tests (Docker / Colima).
# Ports are offset (5433, 6380) so they don't clash with anything already installed.
# Credentials are LOCAL DEV values only; never reuse them anywhere real.
#   scripts/dev-services.sh up | down | status
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
PG=syncroom-postgres
REDIS=syncroom-redis

case "${1:-up}" in
  up)
    docker inspect "$PG" >/dev/null 2>&1 || docker run -d --name "$PG" --restart unless-stopped \
      -e POSTGRES_USER=syncroom -e POSTGRES_PASSWORD=syncroom-dev -e POSTGRES_DB=syncroom \
      -p 127.0.0.1:5433:5432 postgres:17-alpine >/dev/null
    docker inspect "$REDIS" >/dev/null 2>&1 || docker run -d --name "$REDIS" --restart unless-stopped \
      -p 127.0.0.1:6380:6379 redis:7-alpine >/dev/null
    docker start "$PG" "$REDIS" >/dev/null
    for i in $(seq 1 60); do
      docker exec "$PG" pg_isready -U syncroom >/dev/null 2>&1 && break
      sleep 0.5
    done
    docker exec "$REDIS" redis-cli ping >/dev/null
    echo "postgres://syncroom:syncroom-dev@127.0.0.1:5433/syncroom"
    echo "redis://127.0.0.1:6380"
    ;;
  down)
    docker rm -f "$PG" "$REDIS" >/dev/null 2>&1 || true
    echo "removed $PG and $REDIS"
    ;;
  status)
    docker ps --filter "name=syncroom-" --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
    ;;
esac
