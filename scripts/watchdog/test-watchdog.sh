#!/usr/bin/env bash
# Local test for tmdb-watchdog.sh: a stub health server, a stub webhook, a stub
# pm2 and a fake PM2 daemon pid. Touches nothing outside a temp dir.
#   scripts/watchdog/test-watchdog.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WD="$HERE/tmdb-watchdog.sh"
T="$(mktemp -d)"
PASS=0; FAIL=0
cleanup() { [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null; [ -n "${DAEMON:-}" ] && kill "$DAEMON" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT

# Stub server: GET /api/health answers per $T/mode (ok | fail | hang); POST /webhook appends the body to $T/posts.
cat > "$T/server.js" <<'JS'
const http = require('http'), fs = require('fs'), dir = process.argv[2];
const srv = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/webhook') {
    let b = ''; req.on('data', d => b += d).on('end', () => { fs.appendFileSync(dir + '/posts', b + '\n'); res.end('{}'); });
    return;
  }
  const mode = fs.readFileSync(dir + '/mode', 'utf8').trim();
  if (mode === 'hang') return;
  if (mode === 'fail') { res.statusCode = 502; return res.end('bad gateway'); }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, service: 'tmdb-embed-api' }));
});
srv.listen(0, '127.0.0.1', () => fs.writeFileSync(dir + '/port', String(srv.address().port)));
JS
echo ok > "$T/mode"
node "$T/server.js" "$T" & SRV=$!
for _ in $(seq 1 50); do [ -s "$T/port" ] && break; sleep 0.1; done
PORT="$(cat "$T/port")"

# Stub pm2: records argv; jlist lists this app plus a fleet app.
cat > "$T/pm2" <<'SH'
#!/usr/bin/env bash
echo "$*" >> "$STUB_DIR/pm2-calls"
echo "$*" >> "$STUB_DIR/all-pm2-calls"
if [ "$1" = "jlist" ]; then
  if [ "${STUB_STATUS}" = "missing" ]; then echo '[{"name":"fleet-promote","pm2_env":{"status":"online"}}]'
  else printf '[{"name":"fleet-promote","pm2_env":{"status":"online"}},{"name":"tmdb-embed-api","pm2_env":{"status":"%s"}}]\n' "$STUB_STATUS"; fi
fi
exit 0
SH
chmod +x "$T/pm2"
mkdir -p "$T/pm2home"
sleep 600 & DAEMON=$!
echo "$DAEMON" > "$T/pm2home/pm2.pid"

export STUB_DIR="$T" STUB_STATUS=online
export WATCHDOG_HEALTH_URL="http://127.0.0.1:$PORT/api/health" WATCHDOG_TIMEOUT_S=1
export WATCHDOG_STATE_DIR="$T/state" WATCHDOG_PM2="$T/pm2" PM2_HOME="$T/pm2home"
export GCHAT_WEBHOOK_URL="http://127.0.0.1:$PORT/webhook" WATCHDOG_DRY_RUN=0

run() { "$WD" "$@" >> "$T/log" 2>&1; }
calls() { if [ -f "$T/pm2-calls" ]; then grep -c -- "$1" "$T/pm2-calls"; else echo 0; fi; }
posts() { [ -f "$T/posts" ] && wc -l < "$T/posts" | tr -d ' ' || echo 0; }
check() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1: got '$2' want '$3'"; fi; }
reset() { rm -rf "$T/state" "$T/pm2-calls" "$T/posts"; echo ok > "$T/mode"; STUB_STATUS=online; }

# 1. Healthy: nothing happens.
reset; run
check "healthy: no pm2 call" "$(calls .)" 0
check "healthy: no post" "$(posts)" 0

# 2. Two failures: no restart. Third: restart this app only, one post.
reset; echo fail > "$T/mode"; run; run
check "2 fails: no restart" "$(calls restart)" 0
check "2 fails: no pm2 call at all" "$(calls .)" 0
run
check "3rd fail: one restart" "$(calls '^restart tmdb-embed-api --kill-timeout 10000$')" 1
check "3rd fail: one post" "$(posts)" 1
check "post names the restart" "$(grep -c 'restarted' "$T/posts")" 1
check "post is valid Chat JSON" "$(node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n");console.log(l.every(x=>typeof JSON.parse(x).text==="string")?"yes":"no")' "$T/posts")" yes

# 3. Recovery: one "healthy again" post, then silence.
echo ok > "$T/mode"; run; run
check "recovery: one more post" "$(posts)" 2
check "recovery post text" "$(grep -c 'healthy again' "$T/posts")" 1

# 4. Rate limit: 3 restarts an hour, then one alert and no 4th restart.
reset; echo fail > "$T/mode"
for _ in $(seq 1 15); do run; done
check "rate limit: 3 restarts in 15 fails" "$(calls restart)" 3
check "rate limit: 3 restart posts + 1 limit post" "$(posts)" 4
check "rate limit post text" "$(grep -c 'no more until the hour passes' "$T/posts")" 1

# 5. A hung health endpoint counts as a failure (curl --max-time).
reset; echo hang > "$T/mode"
start=$(date +%s); run; run; run; took=$(( $(date +%s) - start ))
check "hang: restart after 3 timeouts" "$(calls restart)" 1
check "hang: each check bounded by the timeout (<=6 s for 3)" "$([ "$took" -le 6 ] && echo yes || echo "no ($took s)")" yes

# 6. Stopped in PM2 (deliberate stop / deploy): no restart, one alert.
reset; echo fail > "$T/mode"; STUB_STATUS=stopped
for _ in $(seq 1 6); do run; done
check "stopped: no restart" "$(calls restart)" 0
check "stopped: one alert" "$(posts)" 1

# 6b. Review 2 2026-12-19 N7: a long deliberate stop must not leave a failure
# count behind. After `pm2 start` the app boots (health still failing) and gets
# the full WATCHDOG_FAILS grace before a restart.
reset; echo fail > "$T/mode"; STUB_STATUS=stopped
for _ in $(seq 1 7); do run; done
check "stopped: failure count zeroed" "$(cat "$T/state/fails")" 0
STUB_STATUS=online
run; run
check "after start: 2 failed boot checks, no restart" "$(calls restart)" 0
run
check "after start: 3rd failed check restarts" "$(calls '^restart tmdb-embed-api')" 1

# 7. Not registered in PM2: no restart, one alert.
reset; echo fail > "$T/mode"; STUB_STATUS=missing
run; run; run
check "missing: no restart" "$(calls restart)" 0
check "missing: one alert" "$(posts)" 1

# 8. PM2 daemon not running: pm2 is never called (it would spawn a daemon).
reset; echo fail > "$T/mode"; echo 999999 > "$T/pm2home/pm2.pid"
run; run; run
check "no daemon: pm2 never called" "$(calls .)" 0
check "no daemon: one alert" "$(posts)" 1
echo "$DAEMON" > "$T/pm2home/pm2.pid"

# 9. Dry run: logs the restart and the post, does neither.
reset; echo fail > "$T/mode"; : > "$T/log"
run --dry-run; run --dry-run; run --dry-run
check "dry run: no restart" "$(calls restart)" 0
check "dry run: no post" "$(posts)" 0
check "dry run: logs the command" "$(grep -c 'DRY RUN: would run: .*pm2 restart tmdb-embed-api --kill-timeout 10000' "$T/log")" 1
check "dry run: logs the post" "$(grep -c 'DRY RUN: would post' "$T/log")" 1

# 10. Paused: no check at all.
reset; echo fail > "$T/mode"; mkdir -p "$T/state"; touch "$T/state/paused"
run; run; run
check "paused: no pm2 call" "$(calls .)" 0

# Never another app, never save.
check "never pm2 save (all runs)" "$(cat "$T"/all-pm2-calls 2>/dev/null | grep -c save)" 0
check "never names another app" "$(cat "$T"/all-pm2-calls 2>/dev/null | grep -c fleet)" 0

echo "passed $PASS, failed $FAIL"
[ "$FAIL" -eq 0 ]
