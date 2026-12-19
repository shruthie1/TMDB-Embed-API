#!/usr/bin/env bash
# Hang watchdog for the PM2 app tmdb-embed-api on VM1. Run once a minute
# (tmdb-watchdog.timer, or the cron line in README.md).
#
# PM2 restarts the app when it exits or passes 500 MB, but a stuck event loop
# keeps the pid alive and nobody restarts it. This script asks /api/health with
# a short timeout. After WATCHDOG_FAILS failed checks in a row it restarts ONLY
# tmdb-embed-api, at most WATCHDOG_MAX_RESTARTS_PER_HOUR times an hour, and
# posts to Google Chat when GCHAT_WEBHOOK_URL is set.
#
# Never touches another PM2 app (VM1 runs the Telegram fleet), never runs
# `pm2 save`, and never calls pm2 when the PM2 daemon is not running (a pm2
# CLI call would start a new daemon inside this unit's cgroup).
#
#   tmdb-watchdog.sh             one check
#   tmdb-watchdog.sh --dry-run   one check; print the restart and the Chat post instead of doing them
#
# Env (all optional; /etc/default/tmdb-watchdog under systemd):
#   WATCHDOG_HEALTH_URL             http://127.0.0.1:8787/api/health
#   WATCHDOG_TIMEOUT_S              5     curl --max-time per check
#   WATCHDOG_FAILS                  3     failed checks in a row before a restart
#   WATCHDOG_MAX_RESTARTS_PER_HOUR  3
#   WATCHDOG_KILL_TIMEOUT_MS        10000 passed as --kill-timeout (SHUTDOWN_GRACE_MS is 8000)
#   WATCHDOG_STATE_DIR              /var/lib/tmdb-watchdog
#   WATCHDOG_DRY_RUN                0     1 = same as --dry-run
#   WATCHDOG_PM2                    pm2   pm2 binary (tests point it at a stub)
#   PM2_HOME                        /root/.pm2  (daemon pid file: $PM2_HOME/pm2.pid)
#   GCHAT_WEBHOOK_URL               unset = no Chat posts
#   WATCHDOG_HOST_LABEL             VM1   name used in Chat messages
set -uo pipefail

readonly APP="tmdb-embed-api"   # fixed on purpose: this script restarts nothing else
HEALTH_URL="${WATCHDOG_HEALTH_URL:-http://127.0.0.1:8787/api/health}"
TIMEOUT_S="${WATCHDOG_TIMEOUT_S:-5}"
FAILS_BEFORE_RESTART="${WATCHDOG_FAILS:-3}"
MAX_PER_HOUR="${WATCHDOG_MAX_RESTARTS_PER_HOUR:-3}"
KILL_TIMEOUT_MS="${WATCHDOG_KILL_TIMEOUT_MS:-10000}"
STATE_DIR="${WATCHDOG_STATE_DIR:-/var/lib/tmdb-watchdog}"
DRY_RUN="${WATCHDOG_DRY_RUN:-0}"
PM2="${WATCHDOG_PM2:-pm2}"
PM2_HOME="${PM2_HOME:-/root/.pm2}"
WEBHOOK="${GCHAT_WEBHOOK_URL:-}"
HOST_LABEL="${WATCHDOG_HOST_LABEL:-VM1}"
for a in "$@"; do
  case "$a" in
    --dry-run) DRY_RUN=1 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

log() { printf '%s [watchdog] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

mkdir -p "$STATE_DIR" || { log "cannot create $STATE_DIR"; exit 1; }
FAILS_FILE="$STATE_DIR/fails"
RESTARTS_FILE="$STATE_DIR/restarts"      # one epoch second per restart
DOWN_FILE="$STATE_DIR/down-alerted"      # a down/restart alert went out; next pass sends "recovered"
NOTE_FILE="$STATE_DIR/last-note"         # "<epoch> <kind>" of the last no-restart alert
PAUSE_FILE="$STATE_DIR/paused"
STOPPED_FILE="$STATE_DIR/app-stopped"   # the last restart decision found the app stopped in PM2

# One run at a time. A run can take TIMEOUT_S + the restart; the timer may fire again meanwhile.
if command -v flock >/dev/null 2>&1; then
  exec 9>"$STATE_DIR/lock"
  flock -n 9 || { log "previous run still going; skipping"; exit 0; }
fi

if [ -e "$PAUSE_FILE" ]; then log "paused ($PAUSE_FILE exists); no check"; exit 0; fi

post() {  # post TEXT
  local text="$1" payload
  payload="$(TEXT="$text" node -e 'process.stdout.write(JSON.stringify({text: process.env.TEXT}))' 2>/dev/null)" \
    || payload="{\"text\":\"$(printf '%s' "$text" | sed 's/\\/\\\\/g; s/"/\\"/g')\"}"
  if [ "$DRY_RUN" = "1" ]; then log "DRY RUN: would post to Chat: $payload"; return 0; fi
  [ -n "$WEBHOOK" ] || { log "no GCHAT_WEBHOOK_URL; not posting: $text"; return 0; }
  if curl -sS -o /dev/null --max-time 10 -X POST \
       -H 'Content-Type: application/json; charset=UTF-8' --data "$payload" "$WEBHOOK"; then
    log "posted to Chat"
  else
    log "Chat post failed"
  fi
}

# Same alert kind at most once an hour while the cause persists.
note_once() {  # note_once KIND TEXT
  local now last_at last_kind
  now="$(date +%s)"
  if [ -s "$NOTE_FILE" ]; then
    read -r last_at last_kind < "$NOTE_FILE" || true
    if [ "${last_kind:-}" = "$1" ] && [ $((now - ${last_at:-0})) -lt 3600 ]; then log "$2 (alert already sent)"; return; fi
  fi
  echo "$now $1" > "$NOTE_FILE"
  log "$2"
  post "$2"
  touch "$DOWN_FILE"
}

# --- the check --------------------------------------------------------------
BODY="$STATE_DIR/last-body"
CODE="$(curl -sS -o "$BODY" -w '%{http_code}' --max-time "$TIMEOUT_S" "$HEALTH_URL" 2>"$STATE_DIR/last-curl-err")"
RC=$?
if [ "$RC" -eq 0 ] && [ "$CODE" = "200" ] && grep -q '"ok":[[:space:]]*true' "$BODY"; then
  prev="$(cat "$FAILS_FILE" 2>/dev/null || echo 0)"
  echo 0 > "$FAILS_FILE"
  rm -f "$NOTE_FILE" "$STOPPED_FILE"
  if [ -e "$DOWN_FILE" ]; then
    rm -f "$DOWN_FILE"
    log "healthy again"
    post "✅ $APP on $HOST_LABEL is healthy again ($HEALTH_URL answers ok)."
  elif [ "${prev:-0}" -gt 0 ]; then
    log "healthy (after $prev failed check(s), no restart)"
  fi
  exit 0
fi

if [ "$RC" -ne 0 ]; then WHY="curl exit $RC: $(head -c 200 "$STATE_DIR/last-curl-err" | tr '\n' ' ')"
else WHY="HTTP $CODE, body: $(head -c 120 "$BODY" | tr '\n' ' ')"; fi
# A pm2 CLI call with no daemon would spawn one. Never do that.
daemon_up() {
  local pid
  pid="$(cat "$PM2_HOME/pm2.pid" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}
app_status() {
  local st
  st="$("$PM2" jlist 2>/dev/null | WD_APP="$APP" node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      try { const a = JSON.parse(s).find(p => p.name === process.env.WD_APP);
            process.stdout.write(a ? String(a.pm2_env.status) : "missing"); }
      catch { process.stdout.write("unknown"); }
    });' 2>/dev/null)"
  printf '%s' "${st:-unknown}"
}

# Review 2 2026-12-19 N7: once the app was found stopped, every failed check
# asks PM2 again. While stopped the count stays 0; after a `pm2 start` the
# count restarts from this check, so a booting app gets the full grace.
if [ -e "$STOPPED_FILE" ] && daemon_up; then
  if [ "$(app_status)" = "stopped" ]; then
    echo 0 > "$FAILS_FILE"
    note_once stopped "⚠️ $APP on $HOST_LABEL is stopped in PM2 and /api/health fails. Not restarting a deliberate stop."
    exit 0
  fi
  rm -f "$STOPPED_FILE"
  echo 0 > "$FAILS_FILE"
  log "app no longer stopped in PM2; counting failures from this check"
fi

FAILS="$(( $(cat "$FAILS_FILE" 2>/dev/null || echo 0) + 1 ))"
echo "$FAILS" > "$FAILS_FILE"
log "health check failed ($FAILS/$FAILS_BEFORE_RESTART): $WHY"
[ "$FAILS" -ge "$FAILS_BEFORE_RESTART" ] || exit 0

# --- decide on a restart ----------------------------------------------------
if ! daemon_up; then
  note_once daemon "🚨 $APP on $HOST_LABEL is down ($WHY) and the PM2 daemon is not running. Not restarting; check pm2-root.service."
  exit 0
fi

STATUS="$(app_status)"
case "$STATUS" in
  missing)
    note_once missing "🚨 $APP on $HOST_LABEL is down ($WHY) and is not registered in PM2. Not restarting; start it by hand."
    exit 0 ;;
  stopped)
    # A deliberate `pm2 stop` (deploy-vm.sh stops it during the swap). Not ours
    # to undo. The count is zeroed and held at 0 while it stays stopped.
    echo 0 > "$FAILS_FILE"
    touch "$STOPPED_FILE"
    note_once stopped "⚠️ $APP on $HOST_LABEL is stopped in PM2 and /api/health fails. Not restarting a deliberate stop."
    exit 0 ;;
  unknown)
    note_once unknown "🚨 $APP on $HOST_LABEL is down ($WHY) and pm2 jlist could not be read. Not restarting."
    exit 0 ;;
esac

NOW="$(date +%s)"
touch "$RESTARTS_FILE"
RECENT="$(awk -v now="$NOW" '$1 > now - 3600' "$RESTARTS_FILE" | wc -l | tr -d ' ')"
if [ "$RECENT" -ge "$MAX_PER_HOUR" ]; then
  note_once ratelimit "🚨 $APP on $HOST_LABEL is still down ($WHY). $RECENT watchdog restarts in the last hour (limit $MAX_PER_HOUR); no more until the hour passes. Needs a human."
  exit 0
fi

CMD=("$PM2" restart "$APP" --kill-timeout "$KILL_TIMEOUT_MS")
if [ "$DRY_RUN" = "1" ]; then
  log "DRY RUN: would run: ${CMD[*]}"
  RESULT="dry run, not restarted"
else
  log "restarting: ${CMD[*]}"
  if "${CMD[@]}" >/dev/null 2>"$STATE_DIR/last-pm2-err"; then RESULT="restarted"
  else RESULT="pm2 restart failed: $(head -c 200 "$STATE_DIR/last-pm2-err" | tr '\n' ' ')"; fi
fi
# Pruned to the last hour, then the new one. Dry runs count too, so the limit can be tested.
awk -v now="$NOW" '$1 > now - 3600' "$RESTARTS_FILE" > "$RESTARTS_FILE.tmp"; mv "$RESTARTS_FILE.tmp" "$RESTARTS_FILE"
echo "$NOW" >> "$RESTARTS_FILE"
echo 0 > "$FAILS_FILE"
rm -f "$NOTE_FILE"
touch "$DOWN_FILE"
log "$RESULT (pm2 status was $STATUS; restart $((RECENT + 1)) of $MAX_PER_HOUR this hour)"
post "🔁 $APP on $HOST_LABEL failed $FAILS health checks in a row ($WHY). Watchdog: $RESULT ($((RECENT + 1)) of $MAX_PER_HOUR this hour)."
exit 0
