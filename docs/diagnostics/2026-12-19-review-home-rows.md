# Review: home rows `recent` and `top10` (2026-12-19)

Independent review of the uncommitted change described in `2026-12-19-home-rows-change.md`.
Read-only. No source file changed. No HIGH finding.

## Tests

- `node --test test/rowsSignal.test.js`: 6 pass, 0 fail.
- `cd web && npx vitest run test/homeRowsContent.test.js test/searchAll.test.js test/catalogReliability.test.js`: 3 files, 31 pass, 0 fail.

## Findings

### MEDIUM 1. A TMDB outage makes `recent` ask 7 tiers in series

`web/lib/catalog.js:207-220`. A failed tier gives `null`, the row stays short, so the loop asks the next tier.
Scenario: TMDB hangs. Default langs give 7 sequential first-page asks at 9 s each (`j`, `catalog.js:25`): up to 63 s.
The old code stopped at 2 asks (18 s). The web early fetch aborts at 12 s, so the last-good fallback in `route.js:28` never reaches the viewer.
Evidence: mocked fetch returning 503, `collectCatalog(recentlyAdded(...))`: 7 requests, status `error`, 0 titles (`scratchpad/review-rows/logic.mjs`).
Fix: stop the tier loop on the first `null` answer (the result is degraded anyway), or run the tier first pages in parallel.

### MEDIUM 2. A signal blip caches an unranked `top10` for 10 minutes

`web/lib/rowsSignal.js:36`, `web/app/api/rows/[kind]/route.js:25-34`.
Scenario: a cold VM or a slow answer passes 1.5 s. `getRowsSignal` memoises `null` for 60 s.
Every `top10` build in that minute returns the plain pool with status `success`.
The route caches it 600 s per langs key, and the CDN gets `s-maxage=600, stale-while-revalidate=3600`.
So one 1.5 s miss hides the ranking for 10 minutes or more on that instance and the CDN.
See All (`app/api/discover/route.js:29,43`) caches the same pool up to 6 h, ranked or not.
Fix: when the signal is null, cache `top10` for 60 s only (pass a shorter ttl or `expiresAt` from `buildHomeRow`), and give See All `row=top10` the same 600 s ttl.

### MEDIUM 3. "Played well" mislabels languages

`lib/rowsSignal.js:54-63` reads `source_stats.audio_lang`, but `utils/store.js:858` overwrites `audio_lang` on every report while `played_ok_at` keeps its old value.
Scenario A: a Telugu play confirms a row, then a `noPreferred` Russian play on the same row.
The row now reads `audio_lang=Russian` with `played_ok_at` set. The title gets `okLangs:["ru"]` and loses `te`.
Evidence: `openStore(':memory:')`, two `recordPlayback` calls: `audio_lang=Russian`, `played_ok_at` set, `play_fails=0` (`scratchpad/review-rows/ow.cjs`).
Scenario B: `playedWithoutPreferred` (`lib/events/ingest.js:49`) only refuses wrong-language plays when the wanted language is Telugu.
`playedWithoutPreferred(true, null, false, 'Hindi')` returns `false`, so a Hindi request where the device says the audio is not Hindi confirms the row as "played well in hi".
Fix: count a language only from rows where the last report confirmed it. For example, store the confirmed language next to `played_ok_at` (set only when `confirms`), or add `langOk` to the confirm rule for every wanted language, not only Telugu.

### MEDIUM 4. Ranking ignores the viewer's language order

`web/lib/rowsSignal.js:60`. Lifted titles sort by global `asks` only.
Scenario: a viewer with `te,hi` and a Hindi title with 40 asks against a Telugu title with 3. The Hindi title leads the row and the hero.
Evidence: `rankBySignal(pool, signal, ['te','hi'])` gives `2:hi 1:te 3:te` (`logic.mjs`).
The pool before ranking takes turns by language in the viewer's order, so this undoes Telugu-first for anyone who picks more than one language.
Fix: sort lifted titles by the index of their best matching language in `langs`, then by asks; or interleave the lifted set with `interleaveByLang`.

### MEDIUM 5. Cross-row dedupe moves the lifted titles out of `top10`

Contract order is `continue, recent, series, top10` (`web/lib/contracts/discovery.v1.json`). `top10` is not `ranked`, so both `dedupeRows` (`web/lib/homeRows.js:64`) and `HomeRows.dedupe` (`Vms.kt:106`) drop from it every title `recent` already shows.
A title can only "play well" once it streams, so the lifted titles are mostly titles with an India digital date in the last 60 days. Those are `recent`'s titles.
Evidence: live `recent` page 1 (te) holds Ranabaali, The Paradise and 418. The change doc lists Ranabaali and The Paradise in the `top10` first 10.
Result: on the rail, the signal mostly lifts titles that are then removed. The hero is not affected: `Vms.kt:293` and `app/page.jsx:200` use the raw `top10` pool, so the hero shows the lifted titles (also shown in `recent`).
Thinness: `top10` keeps a 30-title pool against `thin: 4`, so the rail does not hide. Overlap size on the full pool is unverified.
Fix: decide which row owns these titles. Either mark `top10` ranked in the contract (APK reads the bundled contract, so that needs an APK release) or have `recent` skip titles the signal lifts.

### LOW 6. Cap of 200 by asks drops played titles

`lib/rowsSignal.js:66-67`. Sort is asks first, then cap. A title that played well but has few asks falls off when more than 200 titles were asked in 7 days.
Only played titles affect ranking. Fix: sort titles with `okLangs` first, or cap only the titles without plays.

### LOW 7. `asks` counts more than viewer requests

`lib/metrics/history.js:367` counts every `/api/streams` answer, including APK prewarm on the details page and the `?full=1` follow-up. `asks` measures page opens, roughly doubled.
It only orders lifted titles, so the effect is small.

### LOW 8. Language names with qualifiers do not map

`langCode('Telugu (Original)')` returns `Telugu (original)`, not `te` (`sig.cjs`). The client regex (`apiServer.js:342`) allows parentheses.
Local store holds only `Telugu`. VM values are unverified. Fix: map with the same stripping the stream schema uses for track names.

### LOW 9. UTC dates

`isoDaysAgo` (`catalog.js:167`) is UTC. From 00:00 to 05:30 IST, "today" is yesterday, so a title released in India that day waits until 05:30. Conservative: nothing unreleased gets in.

### LOW 10. Public endpoint shows exact viewing counts

`GET /api/rows-signal` has no IPs, devices or providers, as required. For a small user base, exact 7-day `asks` and `okLangs` per title still show what was watched and in which language. Fix if wanted: round `asks` or drop titles with fewer than N asks.

### LOW 11. The VM answer is `public, s-maxage=600` even when `available:false`

`routes/rowsSignal.js:11`. If a CDN sits in front of the VM, a 60 s failure answer is kept for 600 s. Whether a CDN is in front is unverified. Fix: `no-store` when `available` is false.

### LOW 12. Registration test is a source grep

`test/rowsSignal.test.js:132` checks the text `registerRowsSignalRoute(app`. It does not prove the route answers on the real app. No earlier catch-all route matches `/api/rows-signal` (static read of `apiServer.js` up to line 291).

## Checked, no defect

- Cache keys: `route.js:17` keys on `kind|langs` after `parseLangs`. The CDN and the APK OkHttp cache key on the full URL, which carries `langs`. Different selections never share an answer.
- `langs` parsing: `cleanLangs` keeps only the 5 known codes, and `URLSearchParams` encodes every TMDB value. No injection path.
- Defaults: empty or junk `langs` gives `te,ta,hi,ml,kn` (`prefs.js:53`). APK sends `langs=` plus `loadedFor` (`Vms.kt` fetch); web sends it from `earlyRows.js` and `api.js:208`.
- India digital date: live `discover` with `region=IN&with_release_type=4|5` returns the matching regional date in `release_date`. DNK: returned `2026-12-10`, IN dates `[3, 2026-11-13]`, `[4, 2026-12-10]`. 0 of 20 returned dates outside the window.
- SQLite read-only handle: fresh DB without tables answers `available:false` and reopens after 60 s, no leak. With a WAL writer open, and during an open writer transaction, the reader builds without error (`sig.cjs`). Statements finish in one call, so no snapshot is held.
- TMDB cost: `top10` and `trending` 3 requests per build (was 2), plus 1 if the pool is under 6. `recent` 2 for default langs when Telugu fills, up to 7 tier first pages plus extra pages when tiers are thin (mock: 7 requests). Healthy answers are shared 6 h per instance by `catalogJson`; a cold Vercel instance pays again.
- Signal fetch: the 1.5 s abort also covers the body read, the timer is cleared, and concurrent callers share one fetch.
- Legacy `trending`: returns `trendingIndiaPool(...).slice(0, limit)`; it now includes the floor-10 page.
- APK payload: shape unchanged (`titles`, `status`). The Api.kt and Vms.kt diffs in the tree touch gzip peeking and the details cache, not rows.

## Not verified

- Signal on VM data: local store has 0 `request_title_day` rows and 1 `source_stats` row. VM not touched.
- Vercel function `maxDuration`: not set in the repo. The real limit for finding 1 depends on the project plan.
- Real route over HTTP: no local server started.
- Overlap of the full 30-title `top10` pool with `recent`: needs 3 more TMDB requests. Budget was 4; 2 used.

## Commands

- Live TMDB: `node scratchpad/review-rows/live.cjs` (2 requests, key read from `web/.env.local`, not printed).
- Logic: `cd web && npx vite-node scratchpad/review-rows/logic.mjs`.
- Store: `node scratchpad/review-rows/sig.cjs`, `node scratchpad/review-rows/ow.cjs`.

Scratchpad: `/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/review-rows/`.

## Fixes (2026-12-19)

Each fix has a test that failed first. Rows follow the viewer's `?langs=`, not a fixed Telugu.

- M1 fixed. `recentlyAdded` (`web/lib/catalog.js`) stops at the first failed ask and has one 8 s deadline for the whole row. Each ask gets only the time left. A late ask counts as a failure, so the row is `degraded` and the route serves its last-good copy. Reviewer probe `logic.mjs`: TMDB down now gives 1 request (was 7), status `error`. Tests: 503 outage = 1 request; hanging TMDB ends at 8000 ms (not done at 7999 ms), status `degraded`. Healthy cost is unchanged (thin tiers: 7 requests, 30 titles).
- M2 fixed. `buildHomeRow(..., { info })` sets `info.ttlSec`: 600 ranked, 60 when the signal is null. `/api/rows/top10` and See All (`/api/discover?row=top10`) both use it for the cache entry and `expiresAt`. Other See All rows keep 6 h. Headers measured from the route handlers:
  - unranked: `public, max-age=60, s-maxage=60, stale-while-revalidate=3600` (rows and See All)
  - ranked: `public, max-age=300, s-maxage=600, stale-while-revalidate=3600` (rows and See All)
  - `stale-while-revalidate` stays 3600, as for every catalog answer: after 60 s the CDN serves the unranked copy once more while it revalidates in the background.
- M3 fixed on the read side. `lib/rowsSignal.js` no longer reads `source_stats`. It reads `play_day` (migration v10) for today and the 13 days before, summed per title and language over providers, clients and episodes. A language counts when `play_ok > 0` and `play_ok >= play_fail`. Reason: `play_day` counts sessions and a failed session counts once, so a language that fails more often than it plays is no evidence it plays. Rows with no language (`''`) are skipped, never guessed. No `play_day` table: no languages, no error. Scenario A now keeps both languages (Telugu then Russian gives `te` and `ru`). Scenario B (the recorded language itself) is in `lib/events/ingest.js`, fixed by another change; not touched here.
- M4 fixed. `rankBySignal` sorts lifted titles by the viewer's language order (the best-placed language each title played well in), then asks. Probe: `te,hi` now gives `1:te 2:hi 3:te` (was `2:hi 1:te 3:te`). Test: `te,hi` puts te titles first; `hi,te` puts the hi title first.
- M5 not fixed: needs an APK release. The release would need `top10` marked `ranked` in `web/lib/contracts/discovery.v1.json` (or `top10` ordered before `recent`), the same contract bundled in the APK, and `HomeRows.dedupe` (`Vms.kt:106`) honouring it. Web-only option checked: marking `top10` ranked only in the web copy of `dedupeRows` (`web/lib/homeRows.js`) would not change the APK result, because the APK reads its bundled contract. It would make web and APK rails differ and show the lifted titles in both `recent` and `top10` on web. Not applied: outside this change's scope and a product decision. Making `recent` skip lifted titles on the server would change the APK result, so it is not safe. Overlap size is still unverified.
- L6 fixed. The cap keeps titles with a good play first, then the most asked. Test: a played title with 1 ask survives a cap of 10 against 30 busier titles.
- L7 not fixable from the data. `request_title_day` holds `(day, title, hits)` only. It cannot tell a page open from an APK prewarm or a `?full=1` follow-up. A fix needs the writer (`lib/metrics/history.js`) to skip those requests.
- L8 fixed. `langCode` reads like the stream schema: a known tag, then the one language a track name holds. `Telugu (Original)` and `Hindi AAC 5.1` give `te` and `hi`. Two languages or unknown words stay as named (`Telugu-hindi`), never dropped.
- L9 fixed. `isoDaysAgo` uses the India date (UTC+5:30). Test: 20:00 UTC on 19 Dec asks `release_date.lte=2026-12-20`. The `top10` pool's date bounds now use the same helper.
- L10 and L12 left as is.
- L11 fixed. `GET /api/rows-signal` answers `Cache-Control: no-store` when `available` is false.

Tests after the fixes:

- `node --test test/*.test.js`: 1404 pass, 0 fail.
- `cd web && npx vitest run`: 157 files, 1472 pass, 0 fail.
- Live TMDB requests: 0.

Not verified: real HTTP through Next or the VM, Vercel `maxDuration`, and VM `play_day` contents.
