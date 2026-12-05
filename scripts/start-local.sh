#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

brew services start redis >/dev/null 2>&1 || true
"$ROOT_DIR/scripts/stop-local.sh" >/dev/null 2>&1 || true

mkdir -p /tmp/syncroom-pids

PORT=4001 INSTANCE_ID=api-1 node apps/api/dist/server.js >/tmp/syncroom-api1.log 2>&1 &
P1=$!
echo "$P1" > /tmp/syncroom-pids/api1.pid

PORT=4002 INSTANCE_ID=api-2 node apps/api/dist/server.js >/tmp/syncroom-api2.log 2>&1 &
P2=$!
echo "$P2" > /tmp/syncroom-pids/api2.pid

PORT=4003 INSTANCE_ID=api-3 node apps/api/dist/server.js >/tmp/syncroom-api3.log 2>&1 &
P3=$!
echo "$P3" > /tmp/syncroom-pids/api3.pid

nginx -c "$ROOT_DIR/infra/nginx/nginx.local.conf" -e /tmp/syncroom-nginx-error.log

npm run start --workspace=@syncroom/web >/tmp/syncroom-web.log 2>&1 &
PW=$!
echo "$PW" > /tmp/syncroom-pids/web.pid

cleanup() {
  "$ROOT_DIR/scripts/stop-local.sh" >/dev/null 2>&1 || true
}
trap cleanup SIGINT SIGTERM

sleep 3
echo "API Cluster Readyz: $(curl -s http://localhost:8080/readyz)"
echo "Syncroom Web UI:    http://localhost:3000"
echo "Swagger API Docs:   http://localhost:8080/api/docs"
echo "Press Ctrl+C to stop Syncroom."

wait "$P1" "$P2" "$P3" "$PW"
