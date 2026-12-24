# Admin redesign: audit, page specs, ownership

The admin is web only. The APK has no admin screens, so the web and APK parity
rule does not apply here. Never invent data. Never show a placeholder number as
real: a missing value reads "No data", a missing comparison reads "No earlier data".

## 1. Audit

| Page | Is for |
| --- | --- |
| Overview `/admin` | Health now: totals, system, needs attention, providers table, live calls. |
| Analytics `/admin/analytics` | Trends per range: Telugu hit rate, cache, provider share, playback. |
| Plays `/admin/plays` | What viewers played: top, recent, by language, client, version, provider. |
| Provider `/admin/providers/[name]` | One provider: status, 24h chart, errors, route, repairs, undo. |

| Owner question | Answers it today (field) |
| --- | --- |
| Is anything broken for viewers now? | `heals.providers[].severity` (act/watch/wait), `overview.providers[].breaker.open`, `quarantined`, `canary.state`, `plays.totals.failRate`, SSE `call.outcome` |
| Who watched what, on which device and version? | `plays.top[]`, `plays.recent[]` (title, languages, clients, lastAt), `byClient`, `byAppVersion` |
| Which provider fails, why, is it fixing itself? | `window24h` (ok/error/timeout), `recentErrors[]`, `problem`, `heals.providers[].state/action/nextAttemptAt`, `repairs.history[]` |
| Slower than last week? | `timeseries?range=30d` p50Ms/p95Ms by 6h step; `analytics.playback.startupP50Ms/P95Ms` (current range only) |
| What needs my decision? | `heals.providers[]` with severity `act`, its `action` text, `POST /heals/undo` |

Exists but not shown well: `heals` severity and action text (only on provider
page), `canary.teluguOk`, `breaker.throttles`, `route.stale`, `selfheal.drops`
and `variants`, `deviceVsServer`, `history.lastFlushError`, `plays.byResolvePath`
next to fail rate, `system.processErrorsDetail`.

No data at all (wished server fields, do not fake them):
- Previous-period values for `/plays` and `/analytics` (needed for every "vs previous" delta there).
- Plays per day or per hour series (Plays trend chart).
- Per-play rows: device model, TV vs phone, error text, resolve time.
- Device type beyond client `web`/`apk`.
- Startup time per provider and per client.
- Who undid a repair (actor) in `repairs.history`.

Overview counters (`totals`) are process-lifetime, they reset on restart: label them "since restart", never "today".

## 2. Page specs

Every page: register the header with `useAdminHeader({ title, ranges, updatedAt, error, onRefresh })`,
read the range with `useAdminRange`. Order is problems, then trends, then detail.
States for every section: loading = skeleton of the final size (no layout shift);
empty = `EmptyState` with a plain reason; error = `ErrorState` with "Try again";
stale = `Freshness` in the header plus `StaleNote` with `staleText()` (lib/adminFormat): "Refresh failed: X. Showing data from 5m ago." or "Data is from 5m ago. Refresh to update it."
Phone (<720 px): one column, tables become cards, charts full width, bottom tab bar.
Tiles: `.con-tiles` everywhere: 2 a row on a phone, 3 from 720 px, 6 from 1280 px. Analytics' eight tiles use `.con-tiles-4` (2, then 4 from 1100 px).
Touch: every shared control is at least 44 px on a phone or a coarse pointer (console.css, guarded in `test/adminFocus.test.js`). Pages add no touch overrides.

Overview
1. Verdict and attention list: `heals.providers` severity act, then watch, then wait. Cause = `lastError`, next = `action`, since = `failingSince`. Empty: "Nothing needs you." A heals row with severity ok and state `unknown` counts as "Not checked", never "Healthy".
2. Stat tiles (24h): plays and fail rate (`/plays?range=24h`), provider success (`window24h` sum), p95 (`timeseries` 24h vs previous 24h from 7d), Telugu share.
3. Calls chart: `TimeChart` stacked bars, `timeseries?provider=all`, `OUTCOME_SERIES` (Found, Empty, Timeout, Error). Areas are not stacked: the provider Rows chart overlays Telugu rows on all rows, a subset.
4. Providers `DataTable`: status badge, calls, success, p95, Telugu rows, last error; row link to provider. Filters: status, enabled.
5. Live calls: SSE `call` events, last 20, pause on hover.
6. System (collapsed on phone): uptime, memory, store, history flush.

Analytics
1. Needs attention: providers whose `deviceVsServer` gap is over 20 pts; `history.persistent` false note. Rows are `AttentionItem` with the label "Check".
2. Tiles with change: requests, Telugu hit rate, cache hit rate (with `cacheHitRateReason` when null), startup p50/p95, source fail rate (`playback.failRate`: share of sources whose last report failed, not the play fail rate). Deltas only where a previous value exists (see wished fields).
3. Latency chart p50/p95 (`timeseries`), calls chart.
4. Provider share `BarChart`; device vs server table.
5. `notes` as plain text.

Plays
1. Needs attention: providers in `byProvider` with failRate over 20%, as `AttentionItem` rows.
2. Tiles: plays, played, failed, play fail rate, Telugu share (with "x of y known").
3. `BarChart`s: language, client, app version, resolve path. `-` shows as "Unknown".
4. Recent and Most played `DataTable`s, filter by language and client, search by title, row opens a `Drawer` with episodes and languages.
5. Footnote: days are UTC on the server; times shown in IST.

Provider detail
1. Header crumb Overview > name; status badge; attention item when severity is not ok.
2. Tiles: calls, success, p50, p95, Telugu rows (24h), breaker misses.
3. 24h chart (`timeseries`), outcomes stacked bars (`OUTCOME_SERIES`). A point with no neighbour draws as a dot.
4. Recent errors `DataTable` (time, origin, message).
5. Repairs `Timeline` from `repairs.history`; current overrides with Undo through `ConfirmDialog` (replace `window.confirm` in `Repairs.jsx`).
6. Route and self-heal detail: route web/apk/hosts with stale note, drops, variants.

## 3. Shared parts

The four pages were built in parallel, then made one product by a single owner. Shared:
`web/app/admin/{layout.jsx,admin-tokens.css,console.css}`, `login/`, `gallery/`,
`web/components/admin/*.jsx`, `web/lib/admin*.js`. Page code lives in `web/components/admin/{overview,analytics,plays,provider}/`.

- One rule for tones and words (`lib/adminStatus`): success 60% or more Good, 25% or more Low, else Failing; a fail rate over 5% Raised, over 20% High.
- A provider with no canary and under 25% success reads "Low success"; no canary and no calls reads "Not checked".
- Health is judged on errors and timeouts, never on empty answers (the provider does not have the title). From 5 calls: 25% failed reads "Many errors", 50% "Calls failing". 0 found in 20 or more calls reads "Finds nothing".
- "No Telugu" needs both: the canary found none and real calls found none in 24 h.
- One percent format: `fmtPctValue` (one decimal, `.0` dropped). Success is kept unrounded until shown.
- One fetch hook: `useAdminData` keys data by path (no old range shown under a new one), stays loading through an aborted request, and returns `updatedAt`.
- Charts: an all-zero series shows the empty text, and y-axis labels never repeat (`axisTicks`).
- `admin.css` and the `st ops` classes are gone. Page styles go in a page CSS file or module, never in `console.css`.

## 4. Rules for page agents

- Status always with text or icon (`StatusBadge`, `AttentionItem`), never colour alone.
- Times: `fmtIST` plus `fmtRelative`. Numbers: `fmtCount`, `fmtPctValue`, `fmtDuration`, tabular figures.
- Filter and sort state goes in the URL (`useFilterState`, `DataTable sortParam`). Define filter arrays at module level.
- No `window.confirm`; use `ConfirmDialog`. Feedback through `useToast`.
- No class or id with "ad" style names (`web/test/adminNoAdClass.test.js`).
- The shell blocks the app shortcut keys (s, /, g, ?) inside the admin.
- `/admin/gallery` is development only (404 in production): check each component there.
