# Review: play counts and admin Plays page (2026-12-19)

Independent review of the uncommitted play-count feature. Read-only. Probes ran in the session scratchpad (`review-plays/`), never against the VM, Supabase or TMDB.

## Tests

- `node --test test/playCounts.test.js test/playsRoute.test.js`: 25 pass, 0 fail.
- `cd web && npx vitest run test/adminPlays.test.jsx test/playbackSink.test.js test/playbackReport.test.js`: 3 files, 23 pass.

## HIGH

H1. Web drops `prefOk`. `web/lib/api.js:290-320`.
- `Player.jsx:468` passes `prefOk: preferredState(row)`. `reportPlayback` does not destructure it and the body does not carry it.
- Probe (vitest, scratch): body keys are `tmdbId,...,langOk,device,connection,client,playId`. `prefOk` absent.
- Effect: `noPreferred` is never true for web. A Russian-only web play still sets `played_ok_at`. This is the 656908 bug the change meant to fix. Not a play-count bug, but it is in this diff and it is a Telugu ranking regression risk.
- Fix: add `prefOk = null` to the parameters and `prefOk: typeof prefOk === 'boolean' ? prefOk : null` to the body. Add a body test.

H2. APK plays collapse per IP + title. `lib/plays/counter.js:82`, `:115-124`.
- The APK sends no playId. The key is `i:<ip>|apk|<title>`, 30 min, sliding on every report.
- Probe: user A ok, user B ok 60 s later from the same IP on another provider. Result `ok` then `same`: 1 play counted for 2.
- Indian mobile carriers use CGNAT. On a busy IP the sliding window never closes, so a popular Telugu title can count once for hours.
- Same collapse for every report through Vercel without a playId: old web bundles, and the APK legacy route (`Api.kt:127` posts to `$base` = `https://chtrm2.vercel.app`). Old APK builds that predate `/api/events` are unverified (not checked).
- Fix: APK sends a random playId per player open in the `play` event and in `legacyBody`. Until then: do not slide the TTL after an ok, and close an IP session on its first ok (a later ok on that key is a new play).

## MEDIUM

M1. TMDB API key leaks into the log. `lib/plays/titles.js:52`.
- `utils/tmdb.js` puts `api_key` in the URL. node-fetch 2.7.0 network errors quote the URL. The log keeps 80 chars.
- Probe (closed local port, same URL shape): log line ends `?api_key=0123456789abcdef0123456789a`, 27 of 32 key chars. With `https://api.tmdb.org` the prefix is 2 chars longer: 25 chars leak. Error rows retry hourly, so each TMDB outage repeats it.
- Fix: log `e.code` or a redacted message (`replace(/api_key=[^&\s]+/g, 'api_key=***')`).

M2. The per-IP play guard drops counts. `apiServer.js:388-391`, `lib/events/ingest.js` (`how !== 'ip_cap'`).
- A report over the guard returns `stored:false` before the count runs. Budget: 500/IP/day, 5000 with `x-vercel-id`.
- All web traffic arrives from a few Vercel egress IPs, and APK CGNAT IPs are shared. At volume, plays go uncounted with no trace in the admin page.
- Fix: count before the guard. The counter has its own memory bound. Or log a dropped-count tally and show it on `/admin/plays`.

M3. Anyone can inflate counts and push real rows out. `counter.js:97-121`, `storeSection.js:34`, `:53-56`.
- Provider is free text on both routes for plays (the registry check covers only `provider` and `heal` kinds). APK `app_version` is free text. playId is any random string.
- Each new playId adds a play. Each new provider or version string adds a row. The cap deletes by oldest `last_at`, so a flood deletes real history. The cap runs only in the hourly prune.
- Session map flood: probe with `maxSessions:3`. A real web fail, 5 flood sessions, then the real ok. Result: 2 rows, `p fail=1` and `q ok=1`. One play counted twice.
- Fix: count only registry providers (`registryProvider`). Bound app_version to a known pattern or a small set. Evict sessions oldest-first only after expiry, and prefer evicting `ok` sessions.

M4. Migration index depends on the other session's v9. `utils/store.js:227-264`.
- Probe: a v8 DB and a v9 DB both reach `user_version 10` with `play_day`, `play_title` and `telugu_calls`.
- Risk: migrations are positional. If v10 ships before v9, or v9 is dropped, a DB records play tables as v9. The later `alter table ... add column` then never runs on it. The VM already runs drifted code (memory note 2026-12-19).
- Fix: ship both in one deploy, or make the play migration self-contained and ordered after v9 in one commit.

M5. The backup pushes only yesterday. `lib/plays/backup.js:76-77`.
- If the VM is down, or every push fails, for one full UTC day after a day ends, that day never reaches Supabase.
- APK events can arrive up to 7 days late with an old `at`. Rows of an already pushed day change on the VM but not in Supabase.
- Fix: on each run, push every day in the last N (for example 3) days that is not marked done. The upsert is idempotent, so re-pushing is safe.

## LOW

- L1. `counter.js:55-59`: with no `wantLang`, the APK language is `heardLangs[0]`. Probe: `[Hindi, Telugu]` gives `Hindi`, so a dual-audio Telugu play is not counted as Telugu. With `wantLang: Telugu` and `langOk: null`, it counts Telugu without evidence. Fix: prefer the preferred language when it is in `heardLangs`.
- L2. `report.js:56`: Telugu share divides by all ok plays, unknown language included. Unknown labels lower the hero figure. Show the unknown share, or divide by known-language plays.
- L3. `report.js:55`, `:71`: "24h" reads from the start of yesterday UTC, so up to 48 h. `since` says `at - 24h`. Return the real start day.
- L4. `counter.js:84-90`: expired sessions, with the IP in the key, stay in memory until the map is full. Probe: 1 session still held after 48 h idle. Bounded (20000), never persisted, but not expired. Add a sweep on a timer or on each record.
- L5. `counter.js:137-157`: the APK fingerprint guards a path that runs only after `/api/events` answered 404, when nothing was counted. It adds a second `event_seen` row per APK play, using up the `EVENT_SEEN_MAX` cap twice as fast. Two plays with identical title, provider, ok and timings are merged. Consider removing it.
- L6. `lib/metrics/history.js:166-171`: `playsPrune` runs first in the same try. If it throws, `metricsPrune` is skipped. Separate try blocks.
- L7. `backup.js:84`, `:87`: a re-push after a restart sets `title` to null when TMDB fails. `updated_at` never changes on upsert. Send `updated_at` and skip null titles in the merge.
- L8. `routes/admin.js` `/plays`: `range=constructor` passes `ANALYTICS_RANGES[range]`. Probe: empty totals, `since` NaN. Admin-only. Use `Object.hasOwn`.
- L9. Documented limits confirmed by reading: a restart forgets open sessions, and an APK that changes network mid-session gets a new IP key. Both can count one play as a fail plus an ok.

## Checked, no finding

- Admin auth: `router.use(requireAuth)` at `routes/admin.js:287` runs before `/plays` (`:317`). Static reading plus the route test.
- SQL: prepared statements only. Column names come from the fixed `KEY` list.
- Stored data: `play_day`, `play_title` and `chitram_play_daily` have no IP, IP hash or device id. Logs on the new paths print no IP.
- Supabase job: probes with bad URL, `http:`, userinfo URL and network failure. Each returns `{error:"request"}`. No log line holds the key. Day is UTC. Upsert on `(day, media_key)` is idempotent.
- TMDB lookups run at admin read and backup time only, 4 at once, 3 s budget, cached in `play_title`. node-fetch 2.7.0 honours the 15 s timeout.
- `pm2` and `nodemon` start `apiServer.js` as main, so the backup timer starts. On Vercel (`api/index.js`) it does not.
- No audio label is removed or rewritten by the play-count code. It only reads labels (see L1 for how one is picked).

## Unverified

- Browser render of `/admin/plays` (jsdom only).
- Real VM volume, CGNAT share and Vercel egress spread: no VM access.
- Supabase: SQL not applied, job not run against it.
- Whether old APK builds send `mediaUrl` (would tag them `web`).
- Whether `failoverCtxRef.current.lang` is set when the web ok report fires. If it is null, the play lands with an unknown language.

## Fixes (2026-12-19, same day)

Each fix has a test that failed first. Reviewer probes were rerun after the fixes.

- H1. `web/lib/api.js` `reportPlayback` now sends `prefOk` (boolean, else null). Test: `web/test/playbackSink.test.js`. The server reads it in `clampPlaybackReport` (`noPreferred`) and in the play count. It only blocks a confirmation. No label is changed or cleared.
- 3b (home-rows review). `playedWithoutPreferred` now applies `langOk:false` to every wanted language. A Hindi request with no Hindi track no longer confirms. Telugu behaviour is unchanged. Test: `test/learnedRanking.test.js`.
- H2. APK: `PlaybackReport.playId`, new on every `PlayerVm.start`, sent in the `play` event and in `legacyBody`. Server: `schema.js` keeps a playId of 8 to 64 `[A-Za-z0-9_-]`. A play with a playId is counted per playId and skips the fingerprint. Without one, the IP window is fixed at 30 min from the first report and is never extended. Tests: `DeviceEventsTest`, `playCounts` H2, `playsRoute` H1/H2.
  - Remaining limit for old clients (APK builds before this change, web bundles before playId): two viewers on one IP and title inside one 30 min window still count as one play.
- M1. `lib/plays/titles.js` logs `e.code` or a redacted message (`api_key=***`). `report.js` redacts too. Probe `leak.js`: 0 key chars in the log (was 27).
- M2. Counting runs before the per-IP report guard on both routes. The counter has its own budget: new sessions per IP per day, 1000 direct and 20000 through the Vercel rewrite. Basis: the sizing table tops out at 5000 sessions a day for the whole service; a CGNAT IP still fits about 20 busy viewers. Reports of an open session never spend it. Capped sessions show as `capped` on `/api/admin/plays` and in a note.
- M3. Providers outside the registry count as `other`. `app_version` must look like `1.2.80`, else unknown. A full session map evicts an `ok` session first. The prune caps rows per UTC day (`PLAY_DAY_MAX/30` = 6667, 5x the sized 1230 a day) and drops the lowest-value rows first (fewest sessions, then oldest). Probe `mig.js`: the flood case now gives one play for 777 (was a fail plus an ok).
- M4. v9 is not edited. The play SQL is `PLAY_SCHEMA` in `storeSection.js`. It is migration v10 and also runs (idempotent) every time the store opens, so the play tables exist whatever index v10 was recorded at. Probe `mig.js`: a v8 and a v9 DB both reach `user_version 10` with the play tables and `telugu_calls`.
  - Must ship together: v9 (`telugu_calls`, `telugu_hist`) before v10 in one deploy. If v10 ships alone it is recorded as v9, and the later v9 `alter table` never runs on that DB. Only v9 or the runner can fix that.
- M5. The backup re-pushes the last 7 finished UTC days once a day. 7 matches the event age limit (`MAX_AGE_MS`), so every late event the server accepts lands in a day that is pushed again. A run that fails is retried next hour. Cost about 140 KB a day.
- L1. APK play language: the language asked for if heard, else Telugu if heard, else the first heard. No tracks read: the language asked for, or '' when the device said it is missing. Web: '' when `langOk` is false, or when `prefOk` is false and the label is the preferred language.
- L2. Telugu share divides by ok plays with a known language. `knownLangPlays` is returned and shown.
- L3. Rows are per UTC day, so `since` is now the real start day and the page shows it. 24h reads today and yesterday (UTC). An exact 24h needs hour buckets in `play_day`; not done, because `lib/rowsSignal.js` reads `play_day.day` as a day start.
- L4. Expired sessions are swept once a minute on the next report.
- L6. The plays prune has its own try. A failure no longer skips the metrics prune.
- L7. Backup rows carry `updated_at`. A row without a title is sent without the title column, so a stored title is kept.
- L8. `/plays` checks `Object.hasOwn(ANALYTICS_RANGES, range)`.

Left as is: L5 (fingerprint dedupe for APKs without a playId), L9 (restart and network change limits, documented in `counter.js`).

Verification:
- `node --test test/*.test.js`: 1426 pass, 0 fail.
- `cd web && npx vitest run`: 157 files, 1475 pass.
- `./gradlew :app:testDebugUnitTest`: 1041 tests, 1 fail, 9 skipped. The fail is `PhoneLogFixesTest.thePlayerGetsTheStartVariantFirstAndThe1080pIsNotFetchedAhead` (expected `video_720p`, got `video_480p`). It tests `PlaylistCache`, which another session changed during this run (`PlaylistCache.kt` modified 16:59). It does not touch play events.

Unverified: browser render of `/admin/plays`, a real APK build on a device, the Supabase upsert of two key sets against real PostgREST.
