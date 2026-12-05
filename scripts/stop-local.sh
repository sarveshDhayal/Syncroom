#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

nginx -s stop -c "$ROOT_DIR/infra/nginx/nginx.local.conf" -e /tmp/syncroom-nginx-error.log >/dev/null 2>&1 || true

if [ -d /tmp/syncroom-pids ]; then
  for f in /tmp/syncroom-pids/*.pid; do
    [ -e "$f" ] || continue
    pid="$(cat "$f" 2>/dev/null || true)"
    if [ -n "$pid" ]; then
      kill -SIGTERM "$pid" >/dev/null 2>&1 || true
    fi
    rm -f "$f"
  done
fi

pkill -f "apps/api/dist/server.js" >/dev/null 2>&1 || true
pkill -f "next start -p 3000" >/dev/null 2>&1 || true
echo "Syncroom local cluster stopped."
