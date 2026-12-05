#!/usr/bin/env bash
# Usage: bash checks/run.sh <chunk|all>
# Prints one PASS/FAIL line per check. Exits non-zero if any check fails.
# Local checks start their own wrangler dev (127.0.0.1, a free port, a fresh temp --persist-to dir,
# a random test passphrase via --var; never a real secret) and always stop it on exit.
set -u
cd "$(dirname "$0")/.."

CHUNK=${1:-}
case "$CHUNK" in
  1) CHECKS="typecheck noauth metadata oauth session ratelimit bypass demo secrets" ;;
  2) CHECKS="typecheck tools" ;;
  3) CHECKS="typecheck workouts" ;;
  4) CHECKS="typecheck migration4 meds" ;;
  5) CHECKS="typecheck seed" ;;
  6) CHECKS="typecheck seedmorning dashboard" ;;
  7) CHECKS="typecheck console" ;;
  8) CHECKS="typecheck migration7 ingest" ;;
  8b) CHECKS="typecheck uiaudit dashboard console" ;;
  9) CHECKS="typecheck guide demo" ;;
  10a) CHECKS="typecheck fixes10a demo guide meds seed" ;;
  10b) CHECKS="typecheck migration7 migration8 ingest" ;;
  uifix) CHECKS="typecheck values uifix oauth dashboard seed workouts console" ;;
  all) CHECKS="typecheck noauth metadata oauth session ratelimit bypass demo secrets tools workouts migration4 meds seed seedmorning dashboard console migration7 migration8 ingest uiaudit guide fixes10a values uifix" ;;
  *) echo "usage: $0 <1|2|3|4|5|6|7|8|8b|9|10a|10b|uifix|all>"; exit 2 ;;
esac
EXPECTED_TOOLS="get_settings set_settings log_meal get_meals get_nutrition_summary set_goal get_goals log_body_reading get_body_readings get_daily_metrics update_entry delete_entry create_routine get_routines delete_routine log_workout get_workouts get_exercise_history get_med_protocol update_med_protocol log_medication get_med_log log_bloodwork get_bloodwork"

FAILED=0
pass() { echo "PASS $1: $2"; }
fail() { echo "FAIL $1: $2"; FAILED=1; }

TMP=$(mktemp -d)
PASSPHRASE="check-$(openssl rand -hex 12)"
DEV_PGID=""
PORT=""
BASE=""

# Every curl gets a timeout, so a stuck local server fails a check instead of hanging the run.
curl() { command curl --max-time 30 "$@"; }
free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }

# start_dev <name> [--var K:V ...]: fresh D1 (migrations applied, then $SEED_SQL if set) in its own
# persist dir, then wrangler dev.
start_dev() {
  local name=$1; shift
  stop_dev
  local persist="$TMP/state-$name"
  PORT=$(free_port); BASE="http://localhost:$PORT"
  CI=1 npx wrangler d1 migrations apply DB --local --persist-to "$persist" >"$TMP/$name-migrate.log" 2>&1 || return 1
  if [ -n "${SEED_SQL:-}" ]; then
    CI=1 npx wrangler d1 execute DB --local --persist-to "$persist" --file "$SEED_SQL" >>"$TMP/$name-migrate.log" 2>&1 || return 1
  fi
  # Own session (setsid) so stop_dev kills wrangler and workerd together.
  setsid bash -c 'echo $$ > "$0"; exec "$@"' "$TMP/pgid" \
    npx wrangler dev --infer-origin-from-routes=false --ip 127.0.0.1 --port "$PORT" --persist-to "$persist" \
    --var "OWNER_PASSPHRASE:$PASSPHRASE" "$@" >"$TMP/$name-dev.log" 2>&1 &
  sleep 1
  DEV_PGID=$(cat "$TMP/pgid")
  for _ in $(seq 1 120); do
    curl -s -m 5 -o /dev/null "$BASE/healthz" && return 0
    sleep 1
  done
  return 1
}
stop_dev() {
  if [ -n "$DEV_PGID" ]; then
    kill -- -"$DEV_PGID" 2>/dev/null
    for _ in $(seq 1 10); do kill -0 -- -"$DEV_PGID" 2>/dev/null || break; sleep 0.5; done
    kill -9 -- -"$DEV_PGID" 2>/dev/null
    DEV_PGID=""
  fi
}
on_exit() { stop_dev; rm -rf "$TMP"; }
trap on_exit EXIT
trap 'exit 130' INT TERM

# MCP JSON-RPC POST. Args: url, body, extra curl args. Prints the status code, then the JSON body.
mcp() {
  local url=$1 body=$2; shift 2
  local out
  out=$(curl -s -m 30 -D "$TMP/hdrs" -w '\n%{http_code}' -X POST "$url" \
    -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' "$@" -d "$body")
  echo "${out##*$'\n'}"
  printf '%s\n' "${out%$'\n'*}" | sed -n 's/^data: //p; t; /^{/p'
}
# Tool names from initialize + tools/list, sorted on one line. Args: url, extra curl args.
tool_names() {
  local url=$1; shift
  local init ver sid
  init=$(mcp "$url" '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"checks","version":"1"}}}' "$@")
  ver=$(echo "$init" | sed -n 2p | jq -r '.result.protocolVersion // empty' 2>/dev/null)
  [ -n "$ver" ] || return 1
  sid=$(sed -n 's/^mcp-session-id: *//Ip' "$TMP/hdrs" | tr -d '\r')
  local h=(-H "mcp-protocol-version: $ver"); [ -n "$sid" ] && h+=(-H "mcp-session-id: $sid")
  mcp "$url" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' "$@" "${h[@]}" | sed 1d | jq -r '.result.tools[].name' 2>/dev/null | sort | xargs
}
# Text result of a tools/call. Args: url, tool, arguments JSON, extra curl args.
call_tool() {
  local url=$1 name=$2 args=$3; shift 3
  mcp "$url" "$(jq -nc --arg n "$name" --argjson a "$args" '{jsonrpc:"2.0",id:3,method:"tools/call",params:{name:$n,arguments:$a}}')" "$@" \
    | sed 1d | jq -r '.result.content[0].text // empty' 2>/dev/null
}
want_tools=$(echo "$EXPECTED_TOOLS" | tr ' ' '\n' | sort | xargs)

# Server A: normal auth (no LOCAL_NO_AUTH, no demo). Started lazily by the checks that need it.
ensure_auth_server() {
  [ "${AUTH_UP:-}" = 1 ] && return 0
  start_dev auth || return 1
  AUTH_UP=1
}

check_typecheck() {
  local out
  if out=$(npx tsc --noEmit 2>&1); then pass typecheck "tsc --noEmit clean"
  else fail typecheck "$(echo "$out" | head -3 | tr '\n' ' ')"; fi
}

check_noauth() {
  ensure_auth_server || { fail noauth "wrangler dev did not start ($TMP/auth-dev.log)"; return; }
  local a b
  a=$(mcp "$BASE/mcp" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | head -1)
  b=$(mcp "$BASE/mcp" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' -H 'Authorization: Bearer not-a-real-token' | head -1)
  if [ "$a" = 401 ] && [ "$b" = 401 ]; then pass noauth "/mcp without token -> 401; bogus bearer -> 401"
  else fail noauth "/mcp without token -> $a; bogus bearer -> $b (want 401)"; fi
}

check_metadata() {
  ensure_auth_server || { fail metadata "wrangler dev did not start"; return; }
  local reg
  reg=$(curl -s "$BASE/.well-known/oauth-authorization-server" | jq -r '.registration_endpoint // empty' 2>/dev/null)
  if [ -n "$reg" ]; then pass metadata "registration_endpoint=$reg"
  else fail metadata "no registration_endpoint in /.well-known/oauth-authorization-server"; fi
}

check_oauth() {
  ensure_auth_server || { fail oauth "wrangler dev did not start"; return; }
  local redirect="http://localhost:9/callback" cid verifier challenge q url code loc tok names step
  cid=$(curl -s -X POST "$BASE/register" -H 'content-type: application/json' \
    -d "{\"redirect_uris\":[\"$redirect\"],\"token_endpoint_auth_method\":\"none\",\"client_name\":\"checks\"}" | jq -r '.client_id // empty')
  [ -n "$cid" ] || { fail oauth "client registration failed"; return; }
  verifier=$(openssl rand -hex 32)
  challenge=$(printf %s "$verifier" | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | tr -d '=')
  q="response_type=code&client_id=$(jq -rn --arg v "$cid" '$v|@uri')&redirect_uri=$(jq -rn --arg v "$redirect" '$v|@uri')&code_challenge=$challenge&code_challenge_method=S256&state=chk123"
  url="$BASE/authorize?$q"

  code=$(curl -s -D "$TMP/form.hdrs" -o "$TMP/form.html" -w '%{http_code}' "$url")
  if [ "$code" != 200 ] || ! grep -q 'name="passphrase"' "$TMP/form.html"; then fail oauth "GET /authorize -> $code, no passphrase form"; return; fi
  grep -q 'localhost:9' "$TMP/form.html" || { fail oauth "consent page does not show the redirect host localhost:9"; return; }
  if ! grep -qi "^content-security-policy: frame-ancestors 'none'" "$TMP/form.hdrs" || ! grep -qi '^x-frame-options: DENY' "$TMP/form.hdrs"; then
    fail oauth "consent page lacks frame-ancestors 'none' / X-Frame-Options DENY"; return
  fi

  loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$url" -H "Origin: $BASE" --data-urlencode "passphrase=wrong-$PASSPHRASE")
  case "$loc" in 403\ ) ;; *) fail oauth "wrong passphrase not refused: '$loc'"; return ;; esac

  loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$url" -H "Origin: https://evil.example" --data-urlencode "passphrase=$PASSPHRASE")
  case "$loc" in 403\ ) ;; *) fail oauth "cross-origin form post not refused: '$loc'"; return ;; esac

  # Deny: no passphrase needed, same-origin only, back to the client with error=access_denied and its state (OAuth 2.1).
  grep -q 'name="decision" value="deny" formnovalidate>Deny</button>' "$TMP/form.html" && grep -q '<dt>Access is sent to</dt><dd>localhost:9</dd>' "$TMP/form.html" \
    || { fail oauth "consent page lacks the labelled rows or the Deny button"; return; }
  loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$url" -H "Origin: https://evil.example" --data-urlencode "decision=deny")
  case "$loc" in 403\ ) ;; *) fail oauth "cross-origin deny not refused: '$loc'"; return ;; esac
  loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$url" -H "Origin: $BASE" --data-urlencode "decision=deny")
  if [ "${loc%% *}" != 302 ] || ! echo "$loc" | grep -q '^302 http://localhost:9/callback?' || ! echo "$loc" | grep -q 'error=access_denied' || ! echo "$loc" | grep -q 'state=chk123' || echo "$loc" | grep -q 'code='; then
    fail oauth "Deny did not redirect with error=access_denied + state: '$loc'"; return
  fi

  loc=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -X POST "$url" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE")
  code=$(echo "$loc" | sed -n 's/.*[?&]code=\([^&]*\).*/\1/p'); code=$(printf '%b' "${code//%/\\x}") # URL-decode
  if [ "${loc%% *}" != 302 ] || [ -z "$code" ] || ! echo "$loc" | grep -q 'state=chk123'; then fail oauth "right passphrase gave no code: '$loc'"; return; fi

  tok=$(curl -s -X POST "$BASE/token" --data-urlencode grant_type=authorization_code --data-urlencode "code=$code" \
    --data-urlencode "redirect_uri=$redirect" --data-urlencode "client_id=$cid" --data-urlencode "code_verifier=$verifier" | jq -r '.access_token // empty')
  [ -n "$tok" ] || { fail oauth "/token returned no access_token"; return; }

  names=$(tool_names "$BASE/mcp" -H "Authorization: Bearer $tok")
  if [ "$names" = "$want_tools" ]; then
    pass oauth "register -> /authorize form (labelled app/host rows, Deny, no-frame headers) -> Deny 302 error=access_denied+state (cross-origin deny 403) -> wrong passphrase 403 -> cross-origin post 403 -> right passphrase 302 code -> /token -> bearer tools/list: $names"
  else
    fail oauth "bearer tools/list got '$names', want '$want_tools'"
  fi
}

check_session() {
  ensure_auth_server || { fail session "wrangler dev did not start"; return; }
  local r w ck home bad
  r=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$BASE/")
  w=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=nope-$PASSPHRASE")
  ck=$(curl -s -o /dev/null -D - -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE" \
    | sed -n 's/^set-cookie: *\(__Host-oh_session=[^;]*\).*/\1/Ip' | tr -d '\r')
  home=$(curl -s -H "Cookie: $ck" "$BASE/")
  # Tamper a middle character (the last base64url one may carry only padding bits) with one that surely differs.
  local i=$(( ${#ck} - 10 )) c; c=${ck:$i:1}; [ "$c" = A ] && c=B || c=A
  bad=$(curl -s -o /dev/null -w '%{http_code}' -H "Cookie: ${ck:0:$i}$c${ck:$((i+1))}" "$BASE/")
  if [[ "$r" == "302 "*"/signin" ]] && [ "$w" = 403 ] && [ -n "$ck" ] && echo "$home" | grep -q 'data-card="nutrition"' && [ "$bad" = 302 ]; then
    pass session "/ signed out -> /signin; wrong passphrase 403; right -> __Host-oh_session; / with it shows the dashboard; tampered cookie -> 302"
  else
    fail session "signed-out '/'='$r' wrong=$w cookie=$([ -n "$ck" ] && echo set || echo none) home-dashboard=$(echo "$home" | grep -c 'data-card="nutrition"') tampered=$bad"
  fi
}

check_ratelimit() {
  # Own fresh server, so earlier wrong attempts by other checks do not count.
  AUTH_UP=""
  start_dev ratelimit || { fail ratelimit "wrangler dev did not start ($TMP/ratelimit-dev.log)"; return; }
  local codes="" c i right
  for i in $(seq 1 11); do
    c=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=wrong-$i-$PASSPHRASE")
    codes="$codes $c"
  done
  right=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE")
  codes=${codes# }
  if [ "$codes" = "403 403 403 403 403 403 403 403 403 403 429" ] && [ "$right" = 429 ]; then
    pass ratelimit "10 wrong passphrases -> 403 each; 11th -> 429; right passphrase while locked -> 429"
  else
    fail ratelimit "codes: $codes; right passphrase while locked -> $right (want 10x403, 429, 429)"
  fi
  stop_dev
}

check_bypass() {
  AUTH_UP=""
  start_dev bypass --var LOCAL_NO_AUTH:1 || { fail bypass "wrangler dev (LOCAL_NO_AUTH=1) did not start ($TMP/bypass-dev.log)"; return; }
  local a b leaks="" h code bad good
  a=$(tool_names "http://localhost:$PORT/mcp")
  b=$(tool_names "http://127.0.0.1:$PORT/mcp")
  for h in evil.example.com open-health.example.workers.dev localhost.evil.com 127.0.0.1.evil.com; do
    code=$(mcp "http://127.0.0.1:$PORT/mcp" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' -H "Host: $h" | head -1)
    [ "$code" = 401 ] || leaks="$leaks $h=HTTP$code"
  done
  bad=$(call_tool "$BASE/mcp" set_settings '{"timezone":"Mars/Base"}' | jq -r '.status // empty')
  call_tool "$BASE/mcp" set_settings '{"timezone":"America/New_York","units":"imperial"}' >/dev/null
  good=$(call_tool "$BASE/mcp" get_settings '{}' | jq -c '{timezone,units}')
  if [ "$a" = "$want_tools" ] && [ "$b" = "$want_tools" ] && [ -z "$leaks" ] && [ "$bad" = error ] \
     && [ "$good" = '{"timezone":"America/New_York","units":"imperial"}' ]; then
    pass bypass "LOCAL_NO_AUTH=1: localhost and 127.0.0.1 list '$a'; non-localhost Host headers get 401; set_settings rejects bad tz, round trip $good"
  else
    fail bypass "localhost='$a' 127.0.0.1='$b' leaks:[${leaks# }] bad-tz=$bad settings=$good"
  fi
  stop_dev
}

check_demo() {
  stop_dev
  local port=8787 note="" h i
  if ss -Hltn "sport = :8787" | grep -q .; then port=$(free_port); note=" (8787 busy here, used PORT=$port)"; fi
  setsid bash -c 'echo $$ > "$0"; exec "$@"' "$TMP/pgid" env PORT="$port" npm run demo >"$TMP/demo.log" 2>&1 &
  sleep 1
  DEV_PGID=$(cat "$TMP/pgid")
  for i in $(seq 1 120); do
    h=$(curl -s -m 5 "http://localhost:$port/healthz") && [ -n "$h" ] && break
    sleep 1
  done
  # The URL list prints once demo.sh's own probe answers; on a slow machine that can trail ours.
  for i in $(seq 1 30); do grep -q "localhost:$port/mcp" "$TMP/demo.log" && break; sleep 1; done
  local names banner; names=$(tool_names "http://localhost:$port/mcp")
  banner=$(curl -s "http://localhost:$port/" | grep -c "Demo: fake data")
  if [ "$(echo "$h" | jq -r '.demo' 2>/dev/null)" = true ] && [ "$names" = "$want_tools" ] && grep -q "localhost:$port/mcp" "$TMP/demo.log" && [ "$banner" -ge 1 ]; then
    pass demo "npm run demo: /healthz $h; / shows 'Demo: fake data' without sign-in; /mcp open in demo ($names); URLs printed$note"
  else
    fail demo "npm run demo: /healthz='$h' banner=$banner tools='$names' (log: $(tail -3 "$TMP/demo.log" | tr '\n' ' '))"
  fi
  stop_dev
  # Chunk 10a: URL list (/, /console, /settings, /mcp) only after wrangler's Ready line; no migration table;
  # a taken port gets a PORT= hint before any work.
  local ready url_line missing="" busy_pid busy_out busy_exit
  ready=$(grep -n "Ready on" "$TMP/demo.log" | head -1 | cut -d: -f1)
  url_line=$(grep -n "Dashboard  http://localhost:$port/" "$TMP/demo.log" | head -1 | cut -d: -f1)
  for u in "/console" "/settings" "/mcp"; do grep -q "http://localhost:$port$u\$" "$TMP/demo.log" || missing="$missing $u"; done
  busy=$(free_port)
  node -e 'require("net").createServer().listen(+process.argv[1],"127.0.0.1")' "$busy" & busy_pid=$!
  sleep 1
  busy_out=$(PORT=$busy timeout 60 npm run demo 2>&1); busy_exit=$?
  kill "$busy_pid" 2>/dev/null; wait "$busy_pid" 2>/dev/null
  if [ -n "$ready" ] && [ -n "$url_line" ] && [ "$url_line" -gt "$ready" ] && [ -z "$missing" ] \
    && ! grep -qE "Migrations to be applied|┌|│" "$TMP/demo.log" && grep -q "migrations applied" "$TMP/demo.log" \
    && [ "$busy_exit" != 0 ] && echo "$busy_out" | grep -q "port $busy is in use; run PORT=8790 npm run demo"; then
    pass demo_friction "URLs after Ready (line $url_line > $ready) incl. /console /settings /mcp; migration summary only; busy port -> hint, exit $busy_exit"
  else
    fail demo_friction "ready=$ready urls=$url_line missing:[${missing# }] table=$(grep -cE 'Migrations to be applied|┌|│' "$TMP/demo.log") busy_exit=$busy_exit busy_out=$(echo "$busy_out" | tail -2 | tr '\n' ' ')"
  fi
}

check_fixes10a() {
  # Chunk 10a: duplicate guard + entry_id guidance, meds taper / stop moved, seed created_at UTC.
  AUTH_UP=""
  start_dev fixes10a --var LOCAL_NO_AUTH:1 || { fail fixes10a "wrangler dev did not start ($TMP/fixes10a-dev.log)"; return; }
  local out
  out=$(node checks/chunk10a.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_tools() {
  AUTH_UP=""
  SEED_SQL=checks/fixtures/chunk2_daily.sql start_dev tools --var LOCAL_NO_AUTH:1 || { fail tools "wrangler dev did not start ($TMP/tools-dev.log)"; return; }
  local names out
  names=$(tool_names "$BASE/mcp")
  if [ "$names" = "$want_tools" ]; then pass tools "tools/list exactly: $names"
  else fail tools "tools/list got '$names', want '$want_tools'"; fi
  # One PASS/FAIL line per round-trip group (fake data only).
  out=$(node checks/chunk2.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_workouts() {
  AUTH_UP=""
  start_dev workouts --var LOCAL_NO_AUTH:1 || { fail workouts "wrangler dev did not start ($TMP/workouts-dev.log)"; return; }
  local names out
  names=$(tool_names "$BASE/mcp")
  if [ "$names" = "$want_tools" ]; then pass workouts "tools/list exactly: $names"
  else fail workouts "tools/list got '$names', want '$want_tools'"; fi
  # One PASS/FAIL line per round-trip group (fake data only).
  out=$(node checks/chunk3.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_migration4() {
  # Migration 0004 on old rows (in-memory SQLite, fake rows): old stopped rows get stopped = 1.
  node --no-warnings checks/migration4.mjs || FAILED=1
}

check_migration7() {
  # Migration 0007 on old ingest_samples keys (in-memory SQLite, fake rows): epoch spans, start:end keys.
  node --no-warnings checks/migration7.mjs || FAILED=1
}

check_migration8() {
  # Migration 0008 (chunk 10b): daily totals rebuilt from ingest_samples after 0007 folded doubled rows (in-memory SQLite, fake rows).
  node --no-warnings checks/migration8.mjs || FAILED=1
}

check_meds() {
  AUTH_UP=""
  start_dev meds --var LOCAL_NO_AUTH:1 || { fail meds "wrangler dev did not start ($TMP/meds-dev.log)"; return; }
  local names out
  names=$(tool_names "$BASE/mcp")
  if [ "$names" = "$want_tools" ]; then pass meds "tools/list exactly: $names"
  else fail meds "tools/list got '$names', want '$want_tools'"; fi
  # One PASS/FAIL line per round-trip group (fake data only).
  out=$(node checks/chunk4.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_seed() {
  # Demo seed (scripts/seed.mjs) into a fresh local DB, twice; then the tools on it (checks/chunk5.mjs).
  AUTH_UP=""
  stop_dev
  local persist="$TMP/state-seed" now today yday c1 c2 latest bad="" names pii=""
  now=$(node -e 'import("./src/demo-seed.js").then((m) => console.log(m.localNow("America/New_York")))')
  today=${now:0:10}; yday=$(node -e 'import("./src/demo-seed.js").then((m) => console.log(m.addDays(process.argv[1], -1)))' "$today")
  local tables="settings meals goals routines routine_items workout_sets body_readings daily_metrics med_protocol med_log bloodwork ingest_log"
  local q="SELECT $(for t in $tables; do printf "(SELECT count(*) FROM %s) AS %s, " "$t" "$t"; done | sed 's/, $//')"
  counts() { npx wrangler d1 execute DB --local --persist-to "$persist" --json --command "$q" 2>/dev/null | jq -c '.[0].results[0]'; }
  CI=1 npx wrangler d1 migrations apply DB --local --persist-to "$persist" >"$TMP/seed-migrate.log" 2>&1 || { fail seed "migrations failed"; return; }
  node scripts/seed.mjs --persist-to "$persist" --now "$now" >"$TMP/seed1.log" 2>&1 || { fail seed "first seed failed ($(tail -2 "$TMP/seed1.log" | tr '\n' ' '))"; return; }
  c1=$(counts)
  node scripts/seed.mjs --persist-to "$persist" --now "$now" >"$TMP/seed2.log" 2>&1 || { fail seed "second seed failed"; return; }
  c2=$(counts)
  for t in $tables; do [ "$(echo "$c1" | jq ".$t // 0")" -gt 0 ] || bad="$bad $t"; done
  latest=$(npx wrangler d1 execute DB --local --persist-to "$persist" --json --command "SELECT substr(max(logged_at),1,10) AS meals, substr(max(measured_at),1,10) AS body_readings, max(date) AS daily_metrics, substr(max(taken_at),1,10) AS med_log FROM meals, body_readings, daily_metrics, med_log" 2>/dev/null | jq -c '.[0].results[0]')
  local late=""; for t in meals body_readings daily_metrics med_log; do
    case "$(echo "$latest" | jq -r ".$t")" in "$today"|"$yday") ;; *) late="$late $t" ;; esac
  done
  # Guard: only the local database can be seeded.
  local guard; node scripts/seed.mjs --remote >/dev/null 2>&1; guard=$?
  # No real-person data: no e-mail addresses or phone numbers, nor the git author's name, in the generator or its SQL.
  node scripts/seed.mjs --print --now "$now" >"$TMP/seed.sql"
  grep -qE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' "$TMP/seed.sql" src/demo-seed.js && pii="$pii email"
  grep -qE '\(?[0-9]{3}\)?[ .-][0-9]{3}[ .-][0-9]{4}' "$TMP/seed.sql" src/demo-seed.js && pii="$pii phone"
  for names in $(git config user.name 2>/dev/null); do
    [ ${#names} -ge 3 ] && grep -qiw -- "$names" "$TMP/seed.sql" src/demo-seed.js && pii="$pii author-name"
  done
  if [ -z "$bad" ] && [ -n "$c1" ] && [ "$c1" = "$c2" ] && [ -z "$late" ] && [ "$guard" != 0 ] && [ -z "$pii" ]; then
    pass seed "every table has rows $c1; second run same counts; latest meals/body/metrics/meds on $today or $yday; --remote refused; no e-mails, phones or author name"
  else
    fail seed "empty:[${bad# }] counts1=$c1 counts2=$c2 late:[${late# }] latest=$latest remote-exit=$guard pii:[${pii# }]"
  fi
  start_dev seed --var LOCAL_NO_AUTH:1 || { fail seed "wrangler dev did not start ($TMP/seed-dev.log)"; return; }
  local out
  out=$(node checks/chunk5.mjs "$BASE" "$today" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_seedmorning() {
  # Morning events after wake time; seed and demo persist dirs never touch the npm run dev database.
  node --no-warnings checks/seed-morning.mjs || FAILED=1
  local a b c
  node scripts/seed.mjs --persist-to >/dev/null 2>&1; a=$?
  node scripts/seed.mjs --persist-to .wrangler/state --print >/dev/null 2>&1; b=$?
  c=$(grep -c -- '--persist-to "$STATE"' scripts/demo.sh)
  if [ "$a" != 0 ] && [ "$b" != 0 ] && [ "$c" = 3 ] && grep -q '^STATE=.wrangler/demo-state$' scripts/demo.sh && grep -q 'DEMO_STATE = ".wrangler/demo-state"' scripts/seed.mjs; then
    pass seedmorning "--persist-to without a value refused; .wrangler/state refused; demo.sh migrates, seeds and serves .wrangler/demo-state; seed default .wrangler/demo-state"
  else
    fail seedmorning "no-value exit=$a dev-state exit=$b demo.sh persist uses=$c (want 3)"
  fi
}

check_dashboard() {
  # 1. Normal auth: signed out -> /signin; signed in -> 200 with every card, headers.
  AUTH_UP=""
  start_dev dash-auth || { fail dashboard "wrangler dev did not start ($TMP/dash-auth-dev.log)"; return; }
  local r ck code hdrs missing="" id
  r=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$BASE/")
  ck=$(curl -s -o /dev/null -D - -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE" \
    | sed -n 's/^set-cookie: *\(__Host-oh_session=[^;]*\).*/\1/Ip' | tr -d '\r')
  code=$(curl -s -D "$TMP/dash.hdrs" -o "$TMP/dash.html" -w '%{http_code}' -H "Cookie: $ck" "$BASE/")
  for id in today nutrition sleep lifts weight meds labs; do grep -q "data-card=\"$id\"" "$TMP/dash.html" || missing="$missing $id"; done
  # Empty account: no chart drawn (a short line instead); Today rows are links to their cards with a text status.
  grep -q '<svg class="ch"' "$TMP/dash.html" && missing="$missing no-chart-when-empty"
  grep -qF 'No calories logged in the last 7 days.' "$TMP/dash.html" || missing="$missing empty-calorie-line"
  grep -q 'class="tick"' "$TMP/dash.html" && missing="$missing checkbox-like-tick"
  [ "$(grep -o '<li class="task[^"]*"><a href="#\(weight\|lifts\|meds\|nutrition\)">' "$TMP/dash.html" | wc -l)" = 4 ] || missing="$missing today-rows-not-links"
  grep -qF 'name="back" value="/"' "$TMP/dash.html" || missing="$missing tz-prompt"
  grep -qF 'Start here: connect your AI' "$TMP/dash.html" || missing="$missing first-step-card"
  hdrs=""
  grep -qi '^cache-control: private, no-store' "$TMP/dash.hdrs" || hdrs="$hdrs cache-control"
  grep -qi "^content-security-policy: frame-ancestors 'none'" "$TMP/dash.hdrs" || hdrs="$hdrs csp"
  grep -qi '^x-frame-options: DENY' "$TMP/dash.hdrs" || hdrs="$hdrs xfo"
  grep -qi '^x-robots-tag: noindex' "$TMP/dash.hdrs" || hdrs="$hdrs robots"
  local st; st=$(sed -n 's/^server-timing: *d1;desc="\([^"]*\)".*/\1/Ip' "$TMP/dash.hdrs" | tr -d '\r')
  if [[ "$r" == "302 "*"/signin" ]] && [ "$code" = 200 ] && [ -z "$missing" ] && [ -z "$hdrs" ] && grep -q 'href="/signout"' "$TMP/dash.html" && ! grep -q "Demo: fake data" "$TMP/dash.html"; then
    pass dashboard "signed-out / -> 302 /signin; signed-in / 200 with every card on an empty DB (empty states, no chart svg, time zone prompt, Today rows link to cards), sign-out link, no demo banner; headers no-store, frame-ancestors none, DENY, noindex; D1: $st"
  else
    fail dashboard "signed-out='$r' signed-in=$code missing:[${missing# }] headers-missing:[${hdrs# }]"
  fi
  stop_dev

  # 2. Escaping: a meal and a medication named like markup are shown as text; a bad range falls back to Today.
  start_dev dash-xss --var LOCAL_NO_AUTH:1 || { fail dashboard_escape "wrangler dev did not start"; return; }
  local x='<script>alert(1)</script>' html bad
  call_tool "$BASE/mcp" log_meal "$(jq -nc --arg d "$x" '{description:$d,meal_type:"lunch",kcal:500,protein_g:30,carbs_g:50,fat_g:15}')" >/dev/null
  call_tool "$BASE/mcp" update_med_protocol "$(jq -nc --arg d "\"><img src=x onerror=alert(2)>" '{name:$d,dose:1,unit:"mg"}')" >/dev/null
  html=$(curl -s "$BASE/")
  bad=$(curl -s "$BASE/?range=%3Cscript%3Ealert(3)%3C/script%3E")
  if echo "$html" | grep -qF '&lt;script&gt;alert(1)&lt;/script&gt;' && ! echo "$html" | grep -qF '<script>alert(1)' \
     && echo "$html" | grep -qF '&quot;&gt;&lt;img src=x onerror=alert(2)&gt;' && ! echo "$html" | grep -qF '<img src=x' \
     && ! echo "$bad" | grep -qF 'alert(3)' && echo "$bad" | grep -q 'href="/?range=today" aria-current'; then
    pass dashboard_escape "meal '<script>alert(1)</script>' and med '\"><img onerror>' rendered escaped; ?range=<script> ignored (Today)"
  else
    fail dashboard_escape "escaped-meal=$(echo "$html" | grep -cF '&lt;script&gt;alert(1)') raw-meal=$(echo "$html" | grep -cF '<script>alert(1)') raw-img=$(echo "$html" | grep -cF '<img src=x') bad-range-echo=$(echo "$bad" | grep -cF 'alert(3)')"
  fi

  # 2b. Blood pressure label = AHA category of the latest reading, at the category edges.
  local yday bpbad="" i=0 sbp dbp want got
  yday=$(date -u -d yesterday +%F)
  for t in "119 79 Normal" "120 79 Elevated" "129 79 Elevated" "130 70 Stage 1" "120 80 Stage 1" "139 89 Stage 1" "140 70 Stage 2" "110 90 Stage 2" "180 120 Stage 2" "181 70 Hypertensive crisis" "150 121 Hypertensive crisis"; do
    read -r sbp dbp want <<<"$t"; i=$((i + 1))
    call_tool "$BASE/mcp" log_body_reading "$(jq -nc --arg m "${yday}T08:$(printf %02d $i)" --argjson s "$sbp" --argjson d "$dbp" '{measured_at:$m,systolic:$s,diastolic:$d}')" >/dev/null
    got=$(curl -s "$BASE/" | grep -o "$sbp / $dbp</span><small>mmHg</small></div><span class=\"pill [a-z]*\">[^<]*" | sed 's/.*">//')
    [ "$got" = "$want" ] || bpbad="$bpbad $sbp/$dbp:want='$want',got='$got'"
  done
  if [ -z "$bpbad" ]; then pass dashboard_bp "BP pill = AHA category at the edges (119/79 Normal, 120-129/<80 Elevated, 130/x or x/80-89 Stage 1, 140/x or x/90 Stage 2, 180/120 Stage 2, >180 or >120 Hypertensive crisis)"
  else fail dashboard_bp "$bpbad"; fi
  stop_dev

  # 3. Demo: seeded fake data, every card filled in every range, one D1 batch per render.
  local persist="$TMP/state-dash-demo" out
  CI=1 npx wrangler d1 migrations apply DB --local --persist-to "$persist" >"$TMP/dash-demo-migrate.log" 2>&1 || { fail dashboard_demo "migrations failed"; return; }
  node scripts/seed.mjs --persist-to "$persist" >"$TMP/dash-demo-seed.log" 2>&1 || { fail dashboard_demo "seed failed"; return; }
  PORT=$(free_port); BASE="http://localhost:$PORT"
  setsid bash -c 'echo $$ > "$0"; exec "$@"' "$TMP/pgid" \
    npx wrangler dev --infer-origin-from-routes=false --ip 127.0.0.1 --port "$PORT" --persist-to "$persist" --var DEMO_MODE:1 >"$TMP/dash-demo-dev.log" 2>&1 &
  sleep 1; DEV_PGID=$(cat "$TMP/pgid")
  for _ in $(seq 1 120); do curl -s -m 5 -o /dev/null "$BASE/healthz" && break; sleep 1; done
  out=$(node checks/chunk6.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev

  # 4. Capped lists keep the newest rows: read newest first (DESC) under the LIMIT.
  local q
  q=$(grep -cE 'FROM (workout_sets|body_readings|med_log) WHERE [a-z_]+ >= \? ORDER BY [a-z_]+ DESC, id DESC LIMIT' src/dashboard.ts)
  if [ "$q" = 3 ]; then pass dashboard_caps "workout sets, body readings and med log read newest first under their LIMIT (a cap drops the oldest rows)"
  else fail dashboard_caps "newest-first capped queries: $q of 3"; fi
}

check_console() {
  # 1. Normal auth, empty DB: owner-only, same-origin, content-type, method allow-list, size; tools; settings; token; export.
  AUTH_UP=""
  start_dev console-auth || { fail console "wrangler dev did not start ($TMP/console-auth-dev.log)"; return; }
  local ck out
  ck=$(curl -s -o /dev/null -D - -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE" \
    | sed -n 's/^set-cookie: *\(__Host-oh_session=[^;]*\).*/\1/Ip' | tr -d '\r')
  [ -n "$ck" ] || { fail console "sign-in gave no cookie"; stop_dev; return; }
  out=$(EXPECTED_TOOLS="$EXPECTED_TOOLS" node checks/chunk7.mjs "$BASE" auth "$ck" "$TMP/state-console-auth" 2>&1) || FAILED=1
  echo "$out"
  stop_dev

  # 2. Demo (seeded): console open without sign-in, settings read-only, export of every table.
  local persist="$TMP/state-console-demo"
  CI=1 npx wrangler d1 migrations apply DB --local --persist-to "$persist" >"$TMP/console-demo-migrate.log" 2>&1 || { fail console_demo "migrations failed"; return; }
  node scripts/seed.mjs --persist-to "$persist" >"$TMP/console-demo-seed.log" 2>&1 || { fail console_demo "seed failed"; return; }
  PORT=$(free_port); BASE="http://localhost:$PORT"
  setsid bash -c 'echo $$ > "$0"; exec "$@"' "$TMP/pgid" \
    npx wrangler dev --infer-origin-from-routes=false --ip 127.0.0.1 --port "$PORT" --persist-to "$persist" --var DEMO_MODE:1 >"$TMP/console-demo-dev.log" 2>&1 &
  sleep 1; DEV_PGID=$(cat "$TMP/pgid")
  for _ in $(seq 1 120); do curl -s -m 5 -o /dev/null "$BASE/healthz" && break; sleep 1; done
  out=$(EXPECTED_TOOLS="$EXPECTED_TOOLS" node checks/chunk7.mjs "$BASE" demo 2>&1) || FAILED=1
  echo "$out"
  stop_dev

  # 3. Screenshots reviewed by the builder exist.
  local missing="" f
  for f in console-1440 console-390 settings-1440 settings-390; do [ -s "docs/screenshots/$f.png" ] || missing="$missing $f"; done
  if [ -z "$missing" ]; then pass console_screens "docs/screenshots/console-{1440,390}.png and settings-{1440,390}.png present"
  else fail console_screens "missing:$missing"; fi
}

check_ingest() {
  # 1. Local server (LOCAL_NO_AUTH for the owner pages and /mcp; ingest still needs its token), seeded with hand-typed
  #    values and CSV probes. checks/chunk8.mjs posts the fixtures and reads the results back through the MCP tools.
  AUTH_UP=""
  SEED_SQL=checks/fixtures/ingest/hand.sql start_dev ingest --var LOCAL_NO_AUTH:1 || { fail ingest "wrangler dev did not start ($TMP/ingest-dev.log)"; return; }
  local out
  out=$(node checks/chunk8.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev

  # 2. Demo mode: ingest is off (403), whatever the token.
  start_dev ingest-demo --var DEMO_MODE:1 || { fail ingest_demo "wrangler dev (DEMO_MODE=1) did not start"; return; }
  local a b
  a=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/ingest/apple-health" -H 'Authorization: Bearer anything' -H 'content-type: application/json' --data-binary @checks/fixtures/ingest/hae-export.json)
  b=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/ingest/health-connect?token=anything" -H 'content-type: application/json' --data-binary @checks/fixtures/ingest/hc-webhook.json)
  stop_dev
  if [ "$a" = 403 ] && [ "$b" = 403 ]; then pass ingest_demo "DEMO_MODE=1: /ingest/apple-health and /ingest/health-connect -> 403"
  else fail ingest_demo "demo ingest -> $a / $b (want 403)"; fi
}

check_uiaudit() {
  # Chunk 8b (UI audit fixes): styled error pages, sign-in form semantics, one primary button style with >= 4.5:1.
  AUTH_UP=""
  start_dev uiaudit || { fail uiaudit "wrangler dev did not start ($TMP/uiaudit-dev.log)"; return; }
  local code page plain signin wrong signout bad=""
  code=$(curl -s -o "$TMP/404.html" -w '%{http_code}' -H 'Accept: text/html' "$BASE/no-such-page")
  page=$(cat "$TMP/404.html")
  [ "$code" = 404 ] || bad="$bad 404-status=$code"
  for want in '<header class="tb">' 'class="logo"' '<h1>Page not found</h1>' 'href="/">Go to the dashboard' 'href="/console"'; do
    grep -qF "$want" "$TMP/404.html" || bad="$bad 404-missing:[$want]"
  done
  plain=$(curl -s -w ' %{http_code}' "$BASE/no-such-page")
  [ "$plain" = "Not found 404" ] || bad="$bad api-404='$plain'"
  signin=$(curl -s "$BASE/signin")
  for want in '<h1>Sign in</h1>' '<label for="pp">Passphrase</label>' 'id="pp" type="password"' 'class="logo"' '<button class="btn" type="submit">Sign in</button>'; do
    echo "$signin" | grep -qF "$want" || bad="$bad signin-missing:[$want]"
  done
  echo "$signin" | grep -q 'placeholder=' && bad="$bad signin-placeholder-as-label"
  wrong=$(curl -s -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=nope-$PASSPHRASE")
  echo "$wrong" | grep -qF 'aria-invalid="true" aria-describedby="pp-err"' && echo "$wrong" | grep -qF '<p class="fe" id="pp-err" role="alert">Wrong passphrase.</p>' || bad="$bad signin-error-not-tied-to-field"
  signout=$(curl -s "$BASE/signout")
  echo "$signout" | grep -qF '<h1>Sign out?</h1>' && echo "$signout" | grep -qF 'class="btn"' || bad="$bad signout-page"
  # One primary button style: no second (blue) primary, no white-on-pink; tokens give >= 4.5:1.
  grep -qE '#4f8cff|background:#ff5c70;color:#fff' src/*.ts && bad="$bad second-primary-style"
  local ratio
  ratio=$(node -e '
    const s=require("fs").readFileSync("src/layout.ts","utf8");
    const tok=(n)=>new RegExp("--"+n+":(#[0-9a-f]{6})").exec(s)[1];
    const L=(h)=>{const c=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2];};
    const a=L(tok("primary")),b=L(tok("on-primary"));console.log(((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2));')
  node -e "process.exit($ratio >= 4.5 ? 0 : 1)" || bad="$bad primary-contrast=$ratio"
  # Fix round 2 (R1): one shared <summary> style with a chevron that turns when open, no page overrides its layout.
  grep -qF 'summary::before{content:""' src/layout.ts && grep -qF 'details[open]>summary::before{transform:rotate(45deg)}' src/layout.ts \
    && grep -qF 'summary::-webkit-details-marker{display:none}' src/layout.ts || bad="$bad summary-chevron-missing"
  grep -nE 'summary\{[^}]*display' src/settings.ts src/console.ts src/dashboard.ts >/dev/null && bad="$bad summary-style-duplicated"
  local guides ck
  ck=$(curl -s -o /dev/null -D - -X POST "$BASE/signin" -H "Origin: $BASE" --data-urlencode "passphrase=$PASSPHRASE" \
    | sed -n 's/^set-cookie: *\(__Host-oh_session=[^;]*\).*/\1/Ip' | tr -d '\r')
  guides=$(curl -s -H "Cookie: $ck" "$BASE/settings")
  echo "$guides" | grep -qF '<details class="guide" id="apple-health"><summary>' || bad="$bad settings-guides-not-details"
  echo "$guides" | grep -qF 'summary::before' || bad="$bad settings-page-lacks-chevron-css"
  stop_dev
  if [ -z "$bad" ]; then
    pass uiaudit "summary chevron (shared, turns when open); HTML 404 = app header + logo + H1 'Page not found' + link home (API clients still get plain 404); sign-in has H1, visible label, logo, shared .btn, no placeholder label; wrong passphrase error tied to the field (aria-invalid + aria-describedby); sign-out page H1; one primary button style, contrast $ratio:1"
  else
    fail uiaudit "$bad"
  fi
}

check_guide() {
  # Chunk 9: MCP instructions, SKILL.md, AGENTS.md, README (links, tools table, deploy button, npm scripts).
  AUTH_UP=""
  start_dev guide --var LOCAL_NO_AUTH:1 || { fail guide "wrangler dev did not start ($TMP/guide-dev.log)"; return; }
  local out
  out=$(node checks/chunk9.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_values() {
  # Design tokens only (docs/design-system.md): checks/values.mjs (vendored from the ui-audit skill) with the tokens of
  # src/layout.ts TOKENS_CSS, --strict: any px/rem/hex/rgba size, gap, radius or colour in src/ that is not a token fails.
  local out
  node -e 'const s=require("fs").readFileSync("src/layout.ts","utf8");const m=/TOKENS_CSS = `([\s\S]*?)`;/.exec(s);if(!m)process.exit(1);process.stdout.write(m[1])' >"$TMP/tokens.css" \
    || { fail values "TOKENS_CSS not found in src/layout.ts"; return; }
  if out=$(node checks/values.mjs --dir src --tokens "$TMP/tokens.css" --strict 2>&1); then
    pass values "values.mjs --strict: $(echo "$out" | grep -o 'off-token literals: [0-9]*'); type/space/radius/colour only from tokens"
  else
    fail values "$(echo "$out" | sed -n '/off-token/,$p' | head -8 | tr '\n' ' ')"
  fi
}

check_uifix() {
  # UI audit 2026-12-05: like-for-like lift change, set count, first-step card (checks/uifix.mjs on a fresh database).
  AUTH_UP=""
  start_dev uifix --var LOCAL_NO_AUTH:1 || { fail uifix "wrangler dev did not start ($TMP/uifix-dev.log)"; return; }
  local out
  out=$(node checks/uifix.mjs "$BASE" 2>&1) || FAILED=1
  echo "$out"
  stop_dev
}

check_secrets() {
  local problems="" hist found key value
  local tokens='ntn_[A-Za-z0-9]{20,}|secret_[A-Za-z0-9]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY'
  local hex='[0-9a-fA-F]{32,}'
  git check-ignore -q .dev.vars || problems="$problems .dev.vars-not-gitignored"
  git ls-files --error-unmatch .dev.vars >/dev/null 2>&1 && problems="$problems .dev.vars-tracked"

  # Git history (all refs), one line per added/removed line: "history:<commit>:<file><TAB><line>".
  hist="$TMP/hist"
  git log --all -p --format='@@COMMIT %h' | awk '
    /^@@COMMIT /     { c = $2; next }
    /^\+\+\+ b\//    { f = substr($0, 7); next }
    /^(\+\+\+|---) / { next }
    /^[+-]/          { print "history:" c ":" f "\t" $0 }' > "$hist"

  # Locations only; matched values are never printed. Current files = tracked + untracked-not-ignored.
  found=$( { git grep --untracked -nIE "$tokens" -- . | cut -d: -f1,2; grep -E "$tokens" "$hist" | cut -f1; } | sort -u | xargs)
  [ -n "$found" ] && problems="$problems token-pattern-at:[$found]"
  # 32+ hex runs (raw keys). The generated worker-configuration.d.ts carries a hash and is skipped.
  found=$( { git grep --untracked -nIE "$hex" -- . ':!worker-configuration.d.ts' ':!package-lock.json' | cut -d: -f1,2
             grep -E "$hex" "$hist" | grep -vE "^history:[^:]*:(worker-configuration.d.ts|package-lock.json)"$'\t' | cut -f1; } | sort -u | xargs)
  [ -n "$found" ] && problems="$problems hex-run-at:[$found]"
  # A local .dev.vars value (8+ chars) must not appear in the repo or its history.
  if [ -f .dev.vars ]; then
    while IFS='=' read -r key value; do
      case "$key" in ''|\#*) continue ;; esac
      value=${value%\"}; value=${value#\"}
      [ ${#value} -ge 8 ] || continue
      if git grep --untracked -qF -- "$value" -- . || grep -qF -- "$value" "$hist"; then problems="$problems value-of-$key-in-repo"; fi
    done < .dev.vars
  fi
  if [ -z "$problems" ]; then pass secrets "no token patterns or 32+ hex runs in files or history; .dev.vars ignored and untracked"
  else fail secrets "$problems"; fi
}

for c in $CHECKS; do "check_$c"; done
exit $FAILED
