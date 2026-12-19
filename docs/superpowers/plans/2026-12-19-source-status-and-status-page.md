# Plan: source status in the server list, and an owner status page (2026-12-19)

Plan only. No code changed. Rung: static reading of the working tree on 2026-12-19. Line numbers move: five agents edit this tree. Re-anchor with `rg` before each edit.

## Facts this plan rests on

| Fact | Where |
|---|---|
| `/api/health` builds `breakers` with `reason: misses|throttle` and `reopensInS`, plus `heal` (ledger snapshot) | `apiServer.js:203-230` |
| `/api/health` is public through the web rewrite. The web reads only `ok === true` | `web/next.config.mjs:29`, `web/lib/backend.js:100-107` |
| Throttle window: `throttledUntil`, `throttles` count | `lib/runtime/metrics.js:151-172` |
| Breaker: 5 misses, fixed 10 min, one probe after | `lib/runtime/metrics.js:41-42,197` |
| Ledger states ok, drift, failing, healing, throttled, quarantined. `snapshot()` gives `nextAllowedAt`, `quarantinedAt`, `lastError` | `lib/selfheal/ledger.js:11-22,192-210` |
| Quarantine removes a provider from the fan-out silently (`enabled:false`) | `providers/registry.js:518-528` |
| Canary row per provider: `state`, `kind`, `last_run_at`, `last_ok_at`, `next_due_at`, `last_error`, `telugu_ok` | `utils/store.js:108-121`, `lib/selfheal/canary.js:282-293` |
| Device stats: `ok, empty, error, skipped, timeout, last_outcome, last_note, last_ms, last_at`. No IP, no device id | `utils/store.js:152-163`, `docs/api/events.md:99` |
| VM admin auth: `/auth/login` checks `utils/auth-users.json` (owner password, plaintext copy in VM `ADMIN_PASSWORD`), sets HttpOnly `session` cookie, 12 h, HMAC with a per-boot secret. `requireAuth` returns 401 `AUTH_REQUIRED` | `routes/auth.js:73-110`, `utils/auth.js:92-146`, `AGENTS.md:333` |
| Web operator gate: `OPERATOR_SECRET` cookie `chitram_op` on `/stats/*`, `/providers/*`; unknown caller gets 404 | `web/middleware.js:27-80` |
| Web server menu: groups by `providerGroup || provider`; NetMirror placeholder group with no rows; rows are one `<button>` | `web/components/player/VideoMenu.jsx:96-147`, `MenuRow.jsx:25-43` |
| Web D-pad skips elements with `disabled`, keeps `aria-disabled` | `web/lib/dpad.js:29` |
| APK server menu: `serverItems`, NetMirror placeholder row, `MenuItem.dim` | `android/.../player/PlayerVm.kt:83,1989-2011` |
| APK menu rows are all focusable; dim only greys the label | `android/.../ui/common/PlayerScreen.kt:959-981` |
| APK on-device breaker and throttle: `pausedUntil`, `skipOpen` note "X rate limited, try in N min" | `android/.../resolve/OnDevice.kt:84-103` |
| APK heal quarantine: `HostBook.quarantined(name)`, ledger `failed|next|list` | `android/.../resolve/HostBook.kt:114,128-147` |
| SW bypass list for API paths | `web/public/sw.js:63-80` |
| Surface helpers: `surfaceOf(query)` ('web' on `client=web`), `surfaceAllows`, `surfaceOnDevice` | `lib/routing/providerRoutes.js:170-184` |

## Decision 1: a new public endpoint, not `/api/health`

Use `GET /api/provider-status`. Reasons:

- `/api/health` carries `lastError` (upstream text, can hold hosts and paths), memory, process errors and MM server detail. Clients should not depend on an operator shape.
- `/api/health` is also the liveness probe. A heavier body slows the "service down" check (`SERVICE_PROBE.timeoutMs` 3000).
- Status inside `/api/streams` goes stale: a quarantined provider leaves no `providerErrors`, so the answer is memoized and cached `private, max-age=300` (`apiServer.js:1489`).
- A separate endpoint gets its own short cache and its own fallback.

## Decision 2: TV greyed rows stay focusable, with the reason as their label

- The APK already keeps dim rows focusable (`PlayerScreen.kt:963`). The web "Refresh sources" row stays focusable in cooldown (`VideoMenu.jsx:128`). Same rule here.
- A row that focus skips cannot be read on a TV. The owner would see a grey row and no way to learn why.
- Rows go at the end of the list. First focus stays on "Refresh sources" (APK `menuStartIndex` index 0, `PlayerMenuLayout.kt:79`) or the first row (web `prioritizeFirst`). D-pad Down never lands on a greyed row before a playable one.
- Press does not play. Web: `aria-disabled="true"`, never `disabled` (dpad.js would skip it). APK: new `MenuTap.Status`, no-op, sheet stays open.
- TalkBack/screen reader text: "<Provider>, unavailable. <reason>."

## A. Source status in the server list

### A1. Data contract

`GET /api/provider-status[?client=web]`

```json
{
  "v": 1,
  "at": "2026-12-19T13:00:00.000Z",
  "providers": [
    { "name": "netmirror", "label": "NetMirror", "group": "NetMirror",
      "state": "rate_limited", "until": "2026-12-19T13:12:00.000Z" },
    { "name": "nexus", "label": "Nexus", "group": "MultiMovies",
      "state": "quarantined", "until": "2026-12-19T18:30:00.000Z" }
  ]
}
```

- Lists only providers that are not ok. Absent means ok.
- `state`: `rate_limited` (metrics `throttledUntil`, or ledger `throttled`), `paused` (breaker `trippedUntil`), `quarantined` (ledger). Priority when several hold: quarantined, then rate_limited, then paused. `until` is the latest end among the windows that hold.
- `until`: ISO time or null. Quarantine uses ledger `nextAllowedAt` (canary re-probe). Null when unknown or already past.
- `client=web` drops providers the web never runs (`surfaceAllows(name,'web')`). No `client`: drops providers the APK runs on device (`surfaceOnDevice`), because the device has its own state for those.
- Never in the body: errors, hosts, counts, kinds, notes.
- Headers: `Cache-Control: public, max-age=30`. No ETag in v1.
- Errors: a ledger or store read failure returns 200 with the providers it could read. It never returns 5xx for a store fault (the list is advisory).

Client copy, built on the client from `state` and `until` (local clock, local time format):

| state | until within 60 min | until later | until null |
|---|---|---|---|
| rate_limited | Rate limited, back in N min | Rate limited, back at HH:MM | Rate limited |
| paused | Paused, back in N min | Paused, back at HH:MM | Paused |
| quarantined | Paused, checking again at HH:MM | Paused, checking again at HH:MM | Paused, checking again soon |

N rounds up. Once `until` passes, the row shows "Checking again soon" until the next fetch.

Label and group: a new server map `lib/runtime/providerStatus.js` `LABELS` (registry name to display label and group). Groups follow APK `ProviderFamilies.kt:5-7` (MultiMovies children: nexus, hubcloud, gdmirror, cineverse, vidbolt and the rest of its `mm` set). A parity test pins the two maps (see A3).

Client display rules:

1. A group with live rows stays as today. Paused members inside it show as greyed nested rows when the user drills in.
2. A group with no live rows and a non-ok member shows as one greyed top-level row at the end of the list, reason as detail.
3. NetMirror's "Check streams on demand" placeholder wins over a greyed row only when NetMirror is ok. When NetMirror is rate limited, its row reads the reason and the Check row stays reachable inside it.

### A2. Files to change

Server:

- `lib/runtime/providerStatus.js` (new): `providerStatus({ health, ledgerSnapshot, providers, surface, now })`, pure. Holds `LABELS`. Exports the copy table keys only, no copy.
- `routes/providerStatus.js` (new): `registerProviderStatusRoutes(app, deps)`, same shape as `routes/events.js:18`.
- `apiServer.js` after `/api/health` (`:230`): register the route with `metrics.providerHealth`, `require('./lib/selfheal/ledger').ledger().snapshot`, `listProviders`, `surfaceOf`, `surfaceAllows`, `surfaceOnDevice`.
- `apiServer.js:273-285` `/api/status` endpoints list: add `GET /api/provider-status`.
- `scripts/deploy-vm.sh` needs nothing, but both new files must be tracked or they are not shipped (`AGENTS.md` "Provider configuration persistence": deploy uses `git archive HEAD`).

Web:

- `web/next.config.mjs:29`: rewrite `/api/provider-status` to the VM.
- `web/public/sw.js:71`: add `/api/provider-status` to `BYPASS_PATH_PREFIXES`.
- `web/lib/providerStatus.js` (new): `fetchProviderStatus()` with a 3 s timeout, 30 s in-memory cache, any error or non-200 returns `[]`. `statusCopy(entry, now)` for the copy table.
- `web/components/player/VideoMenu.jsx:96-147`: new prop `status` (array). After line 99 add greyed groups per rule 2. In the provider drill-down add greyed nested rows per rule 1.
- `web/components/player/MenuRow.jsx:25`: new prop `unavailable`. Sets `aria-disabled="true"`, class `dim`, `aria-label` with the reason, and ignores `onClick`.
- `web/components/Player.jsx:2357` and `web/components/PlayerControls.jsx:647`: fetch status when the server menu opens and pass it down.

APK:

- `android/.../data/Api.kt` near `health()` (`:603-620`): `suspend fun providerStatus(): List<ProviderStatus>` on `vmBase`, reuse `healthClient` timeout, return empty on any error, 404 or parse failure.
- `android/.../data/Models.kt`: `@Serializable data class ProviderStatus(name, label, group, state, until: String?)`.
- `android/.../resolve/OnDevice.kt:87-103`: `internal fun pauseState(name): Pair<String, Long>?` returning `rate_limited` or `paused` with `pausedUntil`. Add NetMirror `pausedForMs()` (`:790`) as `rate_limited`.
- `android/.../resolve/HostBook.kt:114`: `quarantineUntil(name): Long?` (ledger `next` when quarantined).
- `android/.../player/PlayerVm.kt:1989-2011`: merge device state (wins for `OnDeviceResolver.names()`) with server status (all other names). Append greyed `MenuItem("status:<name>", label, copy, dim = true)` per rules 1 and 2. Refresh server status when the server menu opens, cached 30 s.
- `android/.../ui/common/PlayerMenuLayout.kt:42-50`: `item.key.startsWith("status:") -> MenuTap.Status`.
- `android/.../ui/common/PlayerScreen.kt:398-418`: handle `MenuTap.Status` as a no-op. In `semantics` (`:965`) set `contentDescription = "${label}, unavailable. ${detail}"` for `status:` rows.
- Copy helper in Kotlin (`player/ProviderStatusCopy.kt`, new), same table as web.

### A3. Tests to write first

Server (`node --test`):

- `test/providerStatus.test.js`: pure function. Throttle only gives `rate_limited` with `until`. Trip only gives `paused`. Quarantine plus throttle gives `quarantined` with ledger `nextAllowedAt`. Expired windows are absent. `surface:'web'` drops a provider with web `NONE`. No surface drops `surfaceOnDevice` names. Body never has `lastError`, `kind` or `consecutiveMisses` (deep key scan).
- `test/providerStatusRoute.test.js`: same harness as `test/healHealth.test.js:1-30`. 200, `v:1`, `Cache-Control` contains `max-age=30`. Ledger `snapshot` throwing still gives 200.
- Label parity: read `android/.../data/ProviderFamilies.kt`, assert each MultiMovies child there maps to group `MultiMovies` in `LABELS`.

Web (`vitest`):

- `web/test/providerStatus.test.js`: copy table at 11 min, 61 min, null, past `until`. Fetch 404, 500, timeout, bad JSON all give `[]`.
- `web/test/components/videoMenuStatus.test.jsx`: greyed group renders last with `aria-disabled="true"` and no `disabled`; click does not call `onPick`; a group with live rows is unchanged; empty `status` renders the same DOM as today (snapshot).
- Extend `web/test/components/dpadCoverage.test.jsx`: a greyed row is reachable by D-pad and is not the first focus.

APK (JVM unit tests):

- `ProviderStatusTest.kt`: `Api.providerStatus()` with MockWebServer for 200, 404, 500, bad JSON, timeout.
- Extend `PlayerMenuLayoutTest.kt`: `status:` maps to `MenuTap.Status`; `menuStartIndex` stays 0 with greyed rows at the end.
- `ServerItemsStatusTest.kt`: device `paused` wins over server `ok` for an on-device name; server state used for a VM-only name; greyed rows sit after the NetMirror row; a group with rows gains no top-level greyed row.

### A4. Compatibility

| Client | VM | Result |
|---|---|---|
| New web | Old VM | Rewrite gives 404. `fetchProviderStatus` returns `[]`. Menu identical to today. |
| New APK | Old VM | 404. Empty list. On-device rows still grey from device state. |
| Old web, old APK | New VM | Endpoint unused. No change. |
| New web, new VM, store fault | | 200 with partial list or `[]`. |

No change to `/api/health`, `/api/streams` or any row shape.

### A5. Effort

Server 0.5 day. Web 1 day. APK 1.5 days (two state sources, menu, TV semantics). One device check on Fire TV and one phone: 0.5 day. Total about 3.5 days.

### A6. Risks

- Stale copy: 30 s cache plus a breaker that lets one probe through. A row can read "Paused" for up to 30 s after a provider recovers. Acceptable: the row is advisory and never blocks a play.
- Telugu: a greyed row must never hide a playable row. Rule 1 keeps live rows untouched. Test asserts the row list of a group with rows is unchanged.
- Label drift: server row `provider` strings are mixed case (`'vidrift'`, `'VaPlayer'`, `'StreamFlix'`). Matching must be on lower-cased `provider`/`providerGroup`, plus the group map. Unverified until the parity test runs.
- Clock skew on the device changes "back in N min". Use `until - serverAt` offset from the body's `at` if skew matters. Not in v1.
- Vercel rewrites to an external origin are not edge-cached by default, so each menu open reaches the VM. Cost is one small JSON read, no upstream call.

## B. Owner-only status page on the website

### B1. Auth: reuse both existing gates

1. Page path `/stats/health` on the web. The existing middleware matcher `/stats/:path*` (`web/middleware.js:73`) already gates it with `OPERATOR_SECRET`. Unknown callers get 404. No middleware change.
2. Data route `GET /api/admin/provider-status` on the VM with the existing `requireAuth` (`utils/auth.js:141`). This is the same session the VM admin UI uses (`/config.html`, `/api/config`). The password is the owner account in `auth-users.json`, plaintext copy in VM `ADMIN_PASSWORD`.
3. The browser reaches both through Vercel rewrites, so the `session` cookie lands on the web origin. Add rewrites for `/auth/login`, `/auth/logout`, `/auth/session` and `/api/admin/:path*`.
4. On 401 `AUTH_REQUIRED` the page shows a password form that posts to `/auth/login` (rate limited already, `routes/auth.js:15-67`).

Why not a new secret: two gates already exist and are owned. A new header secret would be a third credential to rotate. Why not only `OPERATOR_SECRET`: the VM route would then be open to anyone who calls the sslip.io origin directly.

Known limits: `SESSION_SECRET` is per boot (`utils/auth.js:93`), so a VM deploy logs the owner out. The login limiter keys on the first `x-forwarded-for` entry (`routes/auth.js:20-22`); behind Vercel that is the client IP as Vercel sends it. Not verified (same open item as `docs/diagnostics/2026-12-19-compat.md` 4b).

### B2. Data contract

`GET /api/admin/provider-status` (401 without session, `Cache-Control: no-store`):

```json
{
  "v": 1, "at": "ISO", "uptimeS": 404147,
  "providers": [{
    "name": "nexus", "label": "Nexus", "group": "MultiMovies", "enabled": true,
    "verdict": "quarantined",
    "breaker": { "open": false, "reason": null, "until": null, "consecutiveMisses": 0, "trips": 114, "throttles": 3,
                 "attempts": 144, "successes": 0, "lastOkAt": null },
    "throttle": { "until": null, "count": 3 },
    "ledger": { "state": "quarantined", "kind": "down", "failedHeals": 6, "attempts": 9, "lastResult": "failed",
                "lastError": "<url> timeout", "lastAttemptAt": "ISO", "nextAllowedAt": "ISO",
                "lastOkAt": null, "quarantinedAt": "ISO", "healHow": null },
    "canary": { "state": "fail", "kind": "throttle", "lastRunAt": "ISO", "lastOkAt": "ISO", "nextDueAt": "ISO",
                "teluguOk": null, "runs": 670, "fails": 670, "lastError": "..." },
    "device": { "ok": 12, "empty": 3, "error": 40, "skipped": 7, "timeout": 2,
                "lastOutcome": "error", "lastNote": "...", "lastMs": 6000, "lastAt": "ISO" }
  }],
  "quarantineAfter": 6,
  "mmServers": { "...": "mmState.snapshot() as on /api/health" }
}
```

- One row per `listProviders()` name, plus device-only names found in `device_provider_stats` (for example `vidbolt`, `mapple`).
- Every time is ISO. Every `lastError` and `lastNote` passes the URL scrub used by events (`lib/events/schema.js:29`, replace `scheme://...` with `<url>`), capped at 300 chars.
- No personal data: no IP, no device id, no title list, no stream urls. Device stats are already anonymous (`docs/api/events.md:99`).
- "Recent device event counts": v1 shows the lifetime counters the table holds plus `lastAt`. The table has no time buckets. Windowed counts need a schema change; out of scope, flagged.
- Canary `runs`/`fails` come from the `provider_canary` columns (`utils/store.js:119-120`); `healStatus` does not expose them today, so read `store.canaryAll()` directly.

### B3. Files to change

Server:

- `lib/runtime/providerStatus.js` (from A): add `ownerStatus({ providers, health, ledgerSnapshot, canaryRows, deviceRows, mmSnapshot, now })`, pure, with the scrub.
- `routes/providerStatus.js` (from A): add `app.get('/api/admin/provider-status', requireAuth, ...)`.
- `apiServer.js` registration (A): pass `requireAuth`, `getStore`, `mmState`, `providerVerdict`.

Web:

- `web/next.config.mjs:20-55`: rewrites for `/auth/login`, `/auth/logout`, `/auth/session`, `/api/admin/:path*`.
- `web/public/sw.js:63-80`: bypass `/auth` and `/api/admin`.
- `web/app/stats/health/page.jsx` (new): client page, same style as `web/app/stats/page.jsx`. One table, one row per provider: verdict chip, breaker, throttle until, ledger state with next allowed time, last canary pass and result, device counts. Quarantined and failing rows first. Manual refresh button, no auto-poll (keeps VM load at zero when the tab sits open). Password form on 401.
- Optional link from `web/app/stats/page.jsx` header to `/stats/health`.

APK: none.

### B4. Tests to write first

- `test/ownerStatus.test.js`: pure function. Scrub replaces `https://host/path?token=x` with `<url>`. Device-only provider appears. Missing canary row gives `canary: null`. Store throw gives the providers it could read plus `errors: ["canary"]`.
- `test/ownerStatusRoute.test.js`: no cookie gives 401 `AUTH_REQUIRED`. A session from `issueSession('admin')` gives 200 and `no-store`. Body has no key named `ip`, `device`, `url`, `tmdbId` (deep scan).
- `web/test/components/statusPage.test.jsx`: 401 renders the form; 200 renders quarantined rows first; 404 (old VM) renders "This server does not report status yet".
- Middleware: extend the existing middleware test if one exists, or add `web/test/middlewareStats.test.js`: `/stats/health` without the cookie gives 404.

### B5. Compatibility

- Old VM: `/api/admin/provider-status` is 404 and `/auth/*` exists. Page shows the "does not report status yet" line.
- No change for the APK or the public player.
- `/config.html` admin UI keeps working: same cookie name, same origin on sslip.io.

### B6. Effort

Server 0.5 day. Web page 1 day. Total about 1.5 days, after A (shares the module).

### B7. Risks

- Rewriting `/auth/login` through Vercel puts the VM login on the web origin. It is already public on sslip.io, so no new surface, but brute-force attempts now also arrive via Vercel. The limiter holds per forwarded IP; not verified behind Vercel.
- A `session` cookie name on the web origin could collide with a future web cookie. None today (`rg session web/lib web/middleware.js` shows no cookie use).
- Page shows `lastError` text. The scrub removes urls; other upstream text stays. Owner-only, so acceptable.
- Lifetime device counters read as "recent". The page must label them "since first event" with `lastAt`.

## Order of work

1. A server module and route, tests first. Deploy to VM (tracked files only).
2. A web, then A APK. Ship web first: lowest risk, quiet on old VM.
3. B server, then B web.
4. Verify on the surfaces: web player menu with one provider forced into throttle on a local server; Fire TV D-pad walk of the server sheet; `/stats/health` with and without cookie and session. Record output. Until then every item is unverified.

## Not verified

- Exact `provider` strings per provider on live rows (label matching).
- `req.ip` and `x-forwarded-for` for Vercel-routed `/auth/login`.
- Whether Vercel forwards `Set-Cookie` from an external rewrite unchanged (expected, not tested).
- APK behaviour on Fire OS 6 for a focusable dim row with a long detail line (ellipsis at `PlayerScreen.kt:986`).
