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

### `GET /api/admin/system`

`{ memory, loadavg, cpuCount, processErrors, processErrorsDetail, nodeVersion, configRevision, versions:{api,node,v8,betterSqlite3}, store, history }`. `processErrors` is the count of uncaught exceptions plus unhandled rejections.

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
- `GET /api/metrics` now needs the session.

Public `/api/health` is `{ok, service, time, uptimeS}`. Public `/api/status` keeps `success`, `providerCheckTmdbId`, slim `metrics`, `endpoints` and `providers[{name,enabled,cookieRequired,cookieOk}]`.

## Metrics history

| Table (migration v8) | Key | Holds |
|---|---|---|
| `metrics_minute` | `ts_min, provider` | calls, ok, empty, error, timeout, streams, telugu_rows, ms_sum, `hist` (JSON latency bucket counts) |
| `requests_minute` | `ts_min` | requests, stream_requests, telugu_hits, cache_hits, cache_lookups |
| `request_title_day` | `day, title` | hits per title per UTC day |

- `ts_min` is the epoch-ms start of the minute.
- Calls are recorded in `providers/registry.js` `createFetchFunction`. Requests are recorded in `lib/runtime/metrics.js` `requestCounter`.
- Buckets are flushed every 60 s and on process exit. Rows older than 30 days (`METRICS_RETENTION_DAYS`) are pruned hourly.
- Percentiles use fixed buckets: 50, 100, 250, 500 ms, 1, 2, 3, 5, 8, 12, 20, 30 s, and an overflow bucket. A percentile reports the upper bound of its bucket.
- Self-heal canary probes are streamed as `call` events but not counted in history.
- JSON store fallback: no history is kept. `history.persistent` is false and `history.note` says so. Numbers then cover the current minute of the process only.
