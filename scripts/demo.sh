#!/usr/bin/env bash
# npm run demo: local D1 (migrations + fake seed), then wrangler dev in demo mode (no sign-in).
# Needs no Cloudflare account. Re-runnable. Local data lives in .wrangler/state (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."
PORT=${PORT:-8787}

[ -d node_modules ] || npm install
export CI=1 # no interactive prompts from wrangler
npx wrangler d1 migrations apply DB --local
# ~60 days of fake data ending today (wipes the local demo data first). DEMO_TZ / DEMO_UNITS change the
# time zone (default America/New_York) and units (imperial | metric).
node scripts/seed.mjs

cat <<MSG

open-health demo (fake data, no sign-in):
  Dashboard  http://localhost:$PORT/
  MCP        http://localhost:$PORT/mcp
  Health     http://localhost:$PORT/healthz
Stop with Ctrl+C.

MSG
exec npx wrangler dev --infer-origin-from-routes=false --ip 127.0.0.1 --port "$PORT" --var DEMO_MODE:1
