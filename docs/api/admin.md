# Admin API

Per-provider live status, analytics and metrics for the `/admin` dashboard. Code: `routes/admin.js`, `lib/metrics/history.js`, `lib/metrics/buckets.js`, `lib/metrics/storeSection.js`.

## Auth

All routes sit under `/api/admin/*` behind `requireAuth`. Every answer carries `Cache-Control: no-store` (the SSE route uses `no-cache, no-transform`).

| Step | Request | Answer |
|---|---|---|
| Log in | `POST /auth/login` `{"username","password"}` | 200 `{success:true}` and `Set-Cookie: session=...; HttpOnly; [Secure;] SameSite=Lax; Path=/; Max-Age=43200` |
| Check | `GET /auth/session` | 200 `{authenticated:true, username}` or 200 `{authenticated:false}` |
| Log out | `POST /auth/logout` | 200, cookie cleared |
| No session | any `/api/admin/*` | 401 `{"success":false,"error":"AUTH_REQUIRED"}` |

- `Secure` is set when the request reached nginx over https (`X-Forwarded-Proto`, Express `trust proxy` 1).
- The session is an HMAC-signed token, 12 h. The secret comes from `SESSION_SECRET` (32+ characters), else `data/session.secret` (created once, mode 0600, git-ignored). A restart no longer logs the admin out.
- A user removed from the users file loses access at the next request.
- Login limiter: 5 failures in 10 min, then a lock of 5 min doubling up to 40 min. It keys on `req.ip`. Behind the Vercel rewrite, `req.ip` is the Vercel egress address, so web logins share one bucket per egress IP.

### Set the password

```
node scripts/admin-set-password.js --env           # preferred: writes ADMIN_USERNAME + ADMIN_PASSWORD_HASH to .env
node scripts/admin-set-password.js                 # asks twice, nothing echoed
printf '%s\n' "$PW" | node scripts/admin-set-password.js --user admin
node scripts/admin-set-password.js --file /path/to/auth-users.json
```

The script writes only a PBKDF2-SHA512 hash (100k rounds) to `utils/auth-users.json` (or `AUTH_USERS_FILE`), mode 0600. Running servers read the change within 30 s. It never prints the password.

`ADMIN_PASSWORD_HASH` (and optional `ADMIN_USERNAME`, default `admin`) in the environment take precedence over the users file; restart after changing `.env`, and change the password there (`/auth/change-password` refuses in this mode). `utils/auth-users.json` is untracked. With neither present, admin login is disabled: there is no default password.

## Routes

Timestamps are epoch milliseconds. Rates are fractions 0..1, `null` when there is no denominator. Durations are ms.

### `GET /api/admin/overview`

```
{ now, uptimeSec, memory:{rssMB,heapUsedMB,externalMB,arrayBuffersMB}, store:{mode,schemaVersion},
  history:{persistent,retentionDays,lastFlushAt,lastFlushError,note},
  totals:{requests,streamRequests,providerCalls},
  providers:[{ name, enabled, quarantined,
    breaker:{open,misses,trips,throttles},
    canary:{state,lastRun,lastOk,lastError,teluguOk,runs,fails},
    heal:{state,attempts,failed,nextAllowedAt,quarantinedAt},
    device:{ok,empty,error,timeout,lastAt},
    window24h:{calls,ok,empty,error,timeout,streams,teluguRows,p50Ms,p95Ms} }] }
```

- `totals` are counters since the process started.
- `canary.state`: `ok`, or the failure kind: `down`, `blocked`, `host`, `key`, `token`, `drift`. `null` before the first run.
- `heal.state`: `ok`, `drift`, `failing`, `healing`, `throttled`, `quarantined`. `null` with no ledger row.
- `device` is lifetime (`device_provider_stats`).
- `window24h` covers request-path calls in the last 24 h.

### `GET /api/admin/providers/:name`

The provider object above, plus `recentErrors` (last 20, newest first: `{ts, message, origin}`) and `timeseries` (24 h, 5-min step). 404 `PROVIDER_NOT_FOUND` for an unknown name.

### `GET /api/admin/timeseries?provider=<name|all>&range=1h|24h|7d|30d`

`{ step, points:[{ts,calls,ok,empty,error,timeout,streams,teluguRows,p50Ms,p95Ms}] }`. `step` is in seconds: 60, 300, 3600, 21600. Empty slots are zero, with `p50Ms`/`p95Ms` null. 400 `BAD_RANGE` for another range.

### `GET /api/admin/analytics?range=24h|7d|30d`

```
{ range, since, requests, streamRequests, titles, teluguHitRate, cacheHitRate, [cacheHitRateReason],
  providerShare:[{provider,rows,share}],
  playback:{reports,startupP50Ms,startupP95Ms,failRate,stalls},
  deviceVsServer:[{provider,deviceOkRate,serverOkRate}], history, notes }
```

- `teluguHitRate`: share of `/api/streams/:type/:tmdbId` answers with at least one Telugu row.
- `cacheHitRate`: memo hits over memo lookups. `refresh=1` skips the memo. Null with `cacheHitRateReason` when there were no lookups.
- `titles`: distinct titles per UTC day, so a range starts at the first UTC day it touches.
- `playback`: sources whose last report landed in range (`source_stats` keeps the latest report per source).
- `deviceOkRate` is lifetime; `serverOkRate` covers the range.

### `GET /api/admin/plays?range=24h|7d|30d`

Play counts (`lib/plays`). 400 `BAD_RANGE` for another range.

```
{ range, since,
  totals:{plays,ok,fails,failRate,teluguPlays,teluguShare},
  byLanguage|byClient|byAppVersion|byResolvePath:[{key,plays,ok,fails}],
  byProvider:[{key,plays,ok,fails,failRate}],
  top:[title], recent:[title], titlesPending, persistent, retentionDays, notes }
title = { type, tmdbId, title, posterPath, year, plays, ok, fails, lastAt, languages:[..], clients:[..], [episodes] }
```

- A play is one playback session. `ok`: a source played. `fails`: no source played; the fail sits on the last source tried. `plays` = `ok` + `fails`.
- `teluguShare` = `teluguPlays` / `ok`: played sessions whose audio was Telugu. Null with no played session.
- `failRate` = `fails` / `plays`, null with no plays.
- `top`: up to 50 titles by plays. `recent`: up to 50 titles by `lastAt`. One entry per title; a TV entry sums its episodes and gives `episodes`.
- `key` `-` means unknown (web rows carry no app version or resolve path).
- Days are UTC: a range starts at the first UTC day it touches.
- `title`, `posterPath`, `year` come from TMDB at read time, cached in SQLite `play_title`, at most 4 calls at once, at most 3 s of waiting per read. `titlesPending` counts titles still loading: they fill on a later read. Null `title` with `titlesPending` 0: TMDB has none or failed in the last hour.

### `GET /api/admin/system`

`{ memory, loadavg, cpuCount, processErrors, processErrorsDetail, nodeVersion, configRevision, versions:{api,node,v8,betterSqlite3}, store, history }`. `processErrors` is the count of uncaught exceptions plus unhandled rejections.

### `GET /api/admin/heals`

`{ providers:[{name, enabled, severity, state, action, failingSince, consecutiveFails, requestMisses, canaryRuns, canaryFails, canaryState, lastError, lastRunAt, nextAttemptAt, quarantinedAt, lastHeal}], history:[...] }`. `severity` is `act|watch|wait|ok|off`; providers sort in that order. `history` is the last 50 repair rows.

### `GET /api/admin/heals/:name`

One provider: `problem`, `current` (live heals, secrets shown as `sha256:<12 hex>`) and `history`. 404 `PROVIDER_NOT_FOUND`.

### `POST /api/admin/heals/undo`

Body `{provider, field}` as `application/json` (else 415 `JSON_REQUIRED`). Restores the previous value or the seed and records an `undone` row. The undone value is refused by heals for 30 days. 400 `BAD_REQUEST`, 404 `NO_HEAL`.

### App repairs

- `GET /api/admin/heals` also returns `apps: {mode, rows}`. A row is an app alert (`kind: alert`) or a pending device repair (`kind: repair`) with `provider, severity, state, text, action, since`.
- `GET /api/admin/providers/:name` returns `repairs.app`: `{mode, alerts, pending, shared, history, deviceFields}`, or null for a provider with no device fields.
- `GET /api/admin/repairs`: `{mode, alerts, pending, shared, history}` for all providers. An alert with `repairId` means apps fail after an admin-accepted repair: it is never withdrawn automatically. Reporter counts are unverified and show as "N reports, not verified".
- `POST /api/admin/repairs/accept|reject|undo`: body `{id}` as `application/json` (else 415). `id` matches `^dr-[a-f0-9]{12}$` (else 400). Accept serves the paths over the remote, cloud and admin values. A later change to that human value drops the repair. Reject blocks the values for 30 days. Undo restores the value served before. Errors: 404 `NOT_FOUND`; 409 `MODE_OFF`, `ALREADY_SHARED`, `REJECTED`, `STALE`, `NOT_PENDING`, `NOT_SHARED`, `BLOCKED`. Unknown action: 404.

### `GET /api/admin/live` (Server-Sent Events)

- `event: overview` at connect, then every 5 s: `{now, uptimeSec, memory, totals, providers:[{name,enabled,quarantined,breakerOpen,canaryState,healState,window24h:{calls,ok,error,timeout,teluguRows,p95Ms}}]}`.
- `event: call` per provider call: `{ts, provider, outcome, ms, streams, telugu, origin}`. `outcome` is `ok|empty|error|timeout`. `telugu` is the Telugu row count. `origin` is `request` or `canary`.
- `event: auth` then close, when the session expires mid-stream.
- `: heartbeat <ms>` comment every 15 s.
- At most 10 clients; the 11th gets 503 `TOO_MANY_LIVE_CLIENTS`.
- Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform` (keeps `compression()` off), `X-Accel-Buffering: no` (keeps nginx from buffering).

### Operator detail moved off the public routes

- `GET /api/admin/health`: the former public `/api/health` body (breakers, heal ledger, MultiMovies servers, memory, store, process errors).
- `GET /api/admin/status`: the former public `/api/status` body (verdict, health, heal per provider).
- `GET /api/metrics` and `GET /api/debug/env` are deleted (2026-12-26). `GET /api/admin/status` carries the same counters (`metrics`).

Public `/api/health` is `{ok, service, time, uptimeS}`. Public `/api/status` keeps `success`, `providerCheckTmdbId`, slim `metrics`, `endpoints` and `providers[{name,enabled}]`.

## Metrics history

| Table (migration v8) | Key | Holds |
|---|---|---|
| `metrics_minute` | `ts_min, provider` | calls, ok, empty, error, timeout, streams, telugu_rows, ms_sum, `hist` (JSON latency bucket counts); v9 adds `telugu_calls` (calls with at least one Telugu row) and `telugu_hist` (their latency buckets, null on pre-v9 rows) |
| `requests_minute` | `ts_min` | requests, stream_requests, telugu_hits, cache_hits, cache_lookups |
| `request_title_day` | `day, title` | hits per title per UTC day |

- `ts_min` is the epoch-ms start of the minute.
- `telugu_calls` and `telugu_hist` feed the first-answer wait set (`lib/runtime/teluguWait.js`).
- Calls are recorded in `providers/registry.js` `createFetchFunction`. Requests are recorded in `lib/runtime/metrics.js` `requestCounter`.
- Buckets are flushed every 60 s and on process exit. Rows older than 30 days (`METRICS_RETENTION_DAYS`) are pruned hourly.
- Percentiles use fixed buckets: 50, 100, 250, 500 ms, 1, 2, 3, 5, 8, 12, 20, 30 s, and an overflow bucket. A percentile reports the upper bound of its bucket.
- Self-heal canary probes are streamed as `call` events but not counted in history.
- JSON store fallback: no history is kept. `history.persistent` is false and `history.note` says so. Numbers then cover the current minute of the process only.

## Play counts

| Table (migration v10) | Key | Holds |
|---|---|---|
| `play_day` | `day, type, tmdb_id, season, episode, provider, client, app_version, resolve_path, audio_lang` | `play_ok`, `play_fail` (sessions), `last_at` |
| `play_title` | `type, tmdb_id` | TMDB `title`, `poster_path`, `year`, `status` (`ok`, `missing`, `error`), `resolved_at` |

- Counted in `lib/plays/counter.js` from `POST /api/playback-report` (web, and the APK legacy fallback) and `play` events on `POST /api/events` (APK). No IP, IP hash, device id or playId is stored. `''` is unknown in key columns.
- Session key: the web `playId` (random per title or episode opened) plus title; else IP + client + title, in memory, 30 min sliding. First report: ok +1 or fail +1. A later fail moves the one fail to the newest source. A later ok takes the fail back and adds ok +1. Anything after an ok is the same play.
- Client: `/api/events` is `apk`. On `/api/playback-report`, a body with `client:"web"` or a `mediaUrl` key is `web`; else `apk`.
- APK dedupe across routes: a play has the same fingerprint (title, provider, ok, startupMs, waitMs, stallMs) on both routes. The first route marks it in `event_seen` (7 days); the second does not count it.
- Audio language: web `audioLang`. APK `wantLang`, unless `langOk` is false: then the first `heardLangs` track. Unknown is `''`, never a guess.
- Rows older than 30 days are pruned with the hourly metrics prune; at most 200000 rows (`PLAY_DAY_MAX_ROWS`), newest kept. `play_title` is capped at 20000 rows.
- JSON store fallback: no play counts (`persistent` false).
- Daily backup: `lib/plays/backup.js` upserts the top 100 titles of the last finished UTC day into Supabase `chitram_play_daily` (`migrations/20261219_chitram_play_daily.sql`, applied by hand) and deletes rows older than 90 days. Hourly check, one push a day. Missing credentials or table: logged once, nothing sent.
