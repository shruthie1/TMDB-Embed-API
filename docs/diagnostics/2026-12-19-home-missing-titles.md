# Home: ENE Repeat and Ramayana not showing (2026-12-19)

Verdict: prod serves both titles today. No code change.
ENE Repeat: the viewer's device holds a row copy from before the 17:20 IST deploy. The old code never had ENE Repeat. That copy counts as fresh for up to 6 h, so it ends by 23:20 IST today at the latest.
Ramayana: on home in `top10` for any selection that includes Hindi. With `te` alone it is in no row, by design (rows follow the selected languages).
The viewer's client (web or APK), languages and cache time are unknown. Device state is unverified.

## TMDB facts

5 TMDB requests (1 timed out on api.themoviedb.org, 2 on api.tmdb.org for details + release_dates + watch/providers, 1 replay of the old `recent` query).

| | ENE Repeat | Ramayana: Rise of a Legend |
|---|---|---|
| TMDB id | 1505644 | 656908 |
| original language | te | hi |
| IN theatrical (type 3) | 2026-11-19 | 2026-11-05 |
| IN digital (type 4) | 2026-12-17, Netflix | 2026-12-17, JioHotstar (extended version) |
| IN providers | flatrate Netflix | ads JioHotstar (not flatrate) |
| votes | 3 | 101 |
| future anywhere | no | TW theatrical 2027-01-08 only |

Ramayana is released in India, in cinemas and on digital. It is not unreleased.

## Prod rows (fdde276), 2026-12-19 11:54Z (17:24 IST)

`scratchpad/fetchrows.py`: GET `https://chtrm2.vercel.app/api/rows/<kind>?langs=...` for every kind in plan order. All 200, `status=success`, `stale=false`.
`fetchedAt` age 43 to 267 s, `x-vercel-cache` HIT with `age` up to 229 s, or MISS. Every copy was built after the deploy. No last-good copy and no pre-deploy CDN copy.

| langs | ENE Repeat (raw) | Ramayana (raw) | after web `dedupeRows` |
|---|---|---|---|
| te | recent #2 | none | ENE recent #2 |
| te,hi | recent #2 | top10 #2, hi #1, genre-28 #2 | ENE recent #2, Ramayana top10 #1 |
| te,ta,hi,ml,kn | recent #2 | top10 #3, hi #1, genre-28 #3 | ENE recent #2, Ramayana top10 #2 |

Dedupe is the real `web/lib/homeRows.js` run on the fetched JSON (`npx vite-node scratchpad/dd.mjs`). `HomeRows.dedupe` (`Vms.kt:106`) walks the same order. Dedupe does not remove either title.
Ramayana is not in `recent`: 34 Telugu titles fill all 30 places, so the Hindi tier is never asked. That is the Telugu-first rule.

## Why ENE Repeat was missing

The pre-deploy `recent` (fdde276~1): OTT flatrate, `primary_release_date.desc`, 180 days, votes >= 3, page 1 only.
Replayed live for te,ta,hi,ml,kn: 77 results, page 1 has no ENE Repeat (`scratchpad/old.mjs`).
The old `top10` (votes >= 15) and the `te` rail (votes >= 10) exclude it at 3 votes. Before 17:20 IST it was in no home row.

Both clients keep a row copy fresh until `min(expiresAt, fetchedAt + 6 h)` and do not ask again while it is fresh:
web `web/lib/homeCache.js` (`HOME_TTL_MS`, `earlyRows.js` skips fresh rows), APK `CatalogState.kt` (`FRESH_MS`, `Vms.kt` `load()`).
The old route sent `expiresAt` up to 6 h after the server built the row. A copy built just before 17:20 IST stays until 23:20 IST.
No server change can shorten that: the client does not ask. Clearing site data (web key `chitram:home:v2`) or app data shows the new rows now.

## Ramayana

In both old and new `top10` for selections with Hindi (101 votes, popularity 105). Not in old `recent` (ads, not flatrate). Old pool not replayed: unverified.
With `te` only, no row has it. Showing it there would break "rows follow the selected languages".

## Risk found, not fixed

Sticky dedupe owners hide `top10` when it answers after the language and genre rows.
Real prod data, default langs: dedupe with `top10` still loading, then again with it. Result: `top10` 0 titles, Ramayana only in `hi` (`scratchpad/race.mjs`).
On web, `top10` is an early row and cached rows load together, so this order is rare. On the APK, a first load or a language change fetches all rows at once.
Not proven on the viewer's device. The APK copy (`Vms.kt:106`) needs a release to change, so no fix was made.

## Fix (dedupe race)

Rule now: a title belongs to the first row in plan (contract) order that has it, whatever order the rows load in.
Both clients drop the sticky owner map and recompute from every loaded row on each arrival. A row that answers late takes its titles back from rows below it.
`ranked`, `thin` and personal-row rules are unchanged. A row under `thin` is hidden and claims nothing. Hero inputs are unchanged (raw lists).

- Web: `web/lib/homeRows.js` `dedupeRows(rows, data)` is now one pass with no state. `web/app/page.jsx` no longer keeps `titleOwners`.
- APK: `Vms.kt` `HomeRows.dedupe(rows, raw)` is one pass with no state. `HomeVm` no longer keeps `owners`.

Fixture: `web/test/fixtures/home-rows-2026-12-19.json`, the prod rows above for te,ta,hi,ml,kn, title keys only. Both test suites read it.
Plan-order result: `top10` 27 titles (3 of its 30 sit in `recent`/`series` above it), Ramayana only in `top10`.

| test | before fix | after fix |
|---|---|---|
| web `test/homeRowsRace.test.js`, `top10` answers last | `top10` 0 titles | 27, equals plan order |
| web, reverse plan order and 20 random orders | differs from plan order | equal |
| APK `HomeDedupeRaceTest`, HomeVm with MockWebServer, rows answer in reverse order, `top10` last | `top10` 0 titles | 27, equals plan order |

Older tests that asserted the sticky behaviour ("a late earlier rail cannot take a card back") were rewritten to the plan-order rule: web `test/prefs.test.js`, APK `DiscoveryReliabilityTest`, `HomeStableTest`.
Trade-off: when an earlier row answers late, titles can move out of a row below it. The APK `keepShown` still keeps a shown row on screen if it drops under `thin`.
Not checked on a device or in a browser. The APK change needs a release.
