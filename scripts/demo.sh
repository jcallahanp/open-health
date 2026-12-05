#!/usr/bin/env bash
# npm run demo: local D1 (migrations + fake seed), then wrangler dev in demo mode (no sign-in).
# Needs no Cloudflare account. Re-runnable. The demo keeps its own database in .wrangler/demo-state
# (git-ignored), so it never wipes the `npm run dev` database (.wrangler/state).
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-8787}
STATE=.wrangler/demo-state

# Port free? (wrangler would otherwise fail after the migrations and seed.)
if ! node -e 'const s=require("net").createServer();s.once("error",()=>process.exit(1));s.listen(+process.argv[1],"127.0.0.1",()=>s.close())' "$PORT"; then
  echo "port $PORT is in use; run PORT=8790 npm run demo"
  exit 1
fi

[ -d node_modules ] || npm install
export CI=1 # no interactive prompts from wrangler
LOG=$(mktemp)
if ! npx wrangler d1 migrations apply DB --local --persist-to "$STATE" >"$LOG" 2>&1; then
  cat "$LOG"; rm -f "$LOG"; exit 1
fi
rm -f "$LOG"
echo "database: migrations applied ($(ls migrations/*.sql | wc -l) in migrations/)"
# ~60 days of fake data ending today (wipes the local demo data first). DEMO_TZ / DEMO_UNITS change the
# time zone (default America/New_York) and units (imperial | metric).
node scripts/seed.mjs --persist-to "$STATE"

npx wrangler dev --infer-origin-from-routes=false --ip 127.0.0.1 --port "$PORT" --persist-to "$STATE" --var DEMO_MODE:1 &
DEV=$!
trap 'kill "$DEV" 2>/dev/null; wait "$DEV" 2>/dev/null' EXIT
trap 'exit 130' INT TERM

# The URLs only once the server answers.
for _ in $(seq 1 120); do
  curl -s -m 10 -o /dev/null "http://localhost:$PORT/healthz" && break
  kill -0 "$DEV" 2>/dev/null || exit 1
  sleep 1
done
curl -s -m 10 -o /dev/null "http://localhost:$PORT/healthz" || { echo "the demo server did not answer on port $PORT"; exit 1; }
cat <<MSG

open-health demo is ready (fake data, no sign-in):
  Dashboard  http://localhost:$PORT/
  Console    http://localhost:$PORT/console
  Settings   http://localhost:$PORT/settings
  MCP        http://localhost:$PORT/mcp
Stop with Ctrl+C.

MSG
wait "$DEV"
