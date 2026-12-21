# Start time and play failures, 2026-12-21

Telugu first frame is about 3.8 s on web, 5.0 s on phone and 6.8 s on TV at p50 (answer p50 plus attach-to-frame p50). Goal: under 3 s. Not met. The local before/after runs could not show a change, because upstream resolve time dominates them.

## Sources (all read-only)

- VM1 PM2 logs, 2026-12-14 00:02 to 2026-12-21 02:57 UTC (7 days). Pulled with `tr '\r' '\n' | grep -aE ...` into `/tmp/startm/vm.log` (11358 lines). Analysed with `/tmp/startm/an.js`.
- VM1 `data/learning.sqlite`, read with better-sqlite3 `{readonly:true}`, scripts piped to `node -` (`/tmp/startm/db*.js`, `prior.js`). No file was written on the VM.
  - `metrics_minute`: 2026-12-19 10:23 to 2026-12-21 02:56 UTC (40.5 h).
  - `play_day`: 2026-12-18 to 2026-12-21.
  - `source_stats`: latest state per title, provider and file, since November.
- New fail lines since 2026-12-20 18:41 UTC (00:11 IST): 2 `[events] provider-fail` and 0 `[events] play-fail`. There is too little data to rank them.

## Resolve latency per provider

| provider | calls 40.5 h | ok rate | p50 / p90 ms (hist upper edge) | Telugu calls | Telugu p50 / p90 | 7-day log p50 / p90 ms |
|---|---|---|---|---|---|---|
| multimovies | 165 | 0.88 | 5000 / 12000 | 125 | 5000 / 12000 | 3399 / 8393 |
| gdmirror | 154 | 0.82 | 12000 / 20000 | 98 | 12000 / 20000 | 11377 / 16001 |
| hubcloud | 155 | 0.66 | 3000 / 8000 | 92 | 5000 / 8000 | 2487 / 6069 |
| cineverse | 169 | 0.79 | 8000 / 12000 | 63 | 8000 / 12000 | 5408 / 10813 |
| vidrift | 162 | 0.76 | 2000 / 5000 | 55 | 2000 / 5000 | 1219 / 3665 |
| castletv | 156 | 0.41 | 1000 / 2000 | 54 | 2000 / 3000 | 785 / 1543 |
| vidout | 158 | 0.63 | 1000 / 2000 | 45 | 1000 / 3000 | 728 / 1886 |
| vidrock | 139 | 0.68 | 1000 / 3000 | 14 | 2000 / 3000 | 991 / 2750 |
| insertunit | 141 | 0.52 | 1000 / 3000 | 9 | 3000 / 3000 | 1853 / 2826 |
| netmirror | 92 | 0.00 | 3000 / 5000 | 0 | - | 20001 (n=3) |
| onetouchtv, showsst, nexus | 188, 161, 64 | 0.10, 0.12, 0.00 | - | 0 | - | - |

## First answer (server)

`[api] verify-top at+took` on requests that log `telugu-wait`, n=186:

- Telugu in hand: n=169, p50 2129 ms, p90 3668 ms.
- No Telugu: n=17, p50 7743 ms, p90 12002 ms.
- Floor kept: n=71, answer p50 2502 ms. In those, the Telugu row was in hand at p50 +26 ms. 43 of the 71 were a cached gdmirror row, mostly repeat plays of 1384528 and 656908.
- Floor skipped: skip-prior n=23, p50 2151 ms. skip-repeat n=75, p50 1947 ms.

## Time to first frame per client

`source_stats.startup_ms`, attach to first frame, ok rows, Telugu. `wait_ms` is not usable: the APK counts it from the details-page dwell, so it reaches 42 min.

| client | n | p50 ms | p90 ms |
|---|---|---|---|
| web (desktop) | 51 | 1719 | 6494 |
| APK phone | 141 | 2879 | 9771 |
| APK TV | 78 | 4682 | 19908 |

Telugu attach-to-frame p50 per provider:

- castletv: 1497 desktop, 2223 phone, 3882 TV.
- multimovies: 1950 desktop, 3796 phone, 9401 TV.
- vidrift: 2902 desktop, 3830 phone, 4731 TV.
- netmirror: 5215 TV, 8724 phone.
- gdmirror: 15010 to 23718.

Web reports (`[learn]`, 7 days): 149 ok and 40 fail, success 0.79, startup p50 3097 ms.

- hubcloud: 35 ok, 0 fail, p50 1623 ms.
- castletv: 37 ok, 18 fail.
- multimovies: 6 ok, 11 fail, p50 14436 ms.
- vidout: 28 ok, 6 fail.

## Play success per client (`play_day`, sessions)

| client | ok | fail | Telugu ok | Telugu fail |
|---|---|---|---|---|
| web | 68 | 7 | 65 | 3 |
| apk | 35 | 0 | 33 | 0 |

## Top causes

1. Failures: MultiMovies rows on VidBolt hosts whose segments answer 403. 10 of 36 `source_stats` failures since 2026-12-17 were a bare `multimovies: ERROR_CODE_IO_BAD_HTTP_STATUS`, each after 8 to 10 s. 13 more were web `switch: stale`, which is also 403/410. The verdict cache is keyed by URL, and every resolve signs a new URL, so the next title on the same host led again. Neither client put the status in its reason, so the server could not learn from the reports.
2. First pick: the provider prior scored speed on a 3 to 30 s scale, so 2.5 s and 5.5 s scored 1.0 and 0.9. On the VM copy, netmirror (12 ok / 1 fail, p50 5513) scored 0.774 and outranked castletv (22 / 8, p50 2499) at 0.719.
3. The 2.5 s floor: 42 % of Telugu first answers waited for it with Telugu in hand. A good-prior provider's Telugu row that landed second still waited.

## Fixes

- `lib/media/deadHosts.js` (new): a host is dead when 2 or more distinct files on it were proven dead within 30 min and nothing succeeded on it since. Evidence:
  - provenDead byte checks: 403/404/410, disguised or bad bytes. A timeout, network error, 429 or 5xx never counts.
  - Client reports whose reason names 403/404/410.

  A row on a dead host that has no byte check of its own gets `byteCheck {ok:false, reason:'host http 403 (N files, recent)'}`. It sinks inside its language group, in the server sort and in APK `Ranking.refusedBy`. No row is ever dropped, and every tag is kept. One passing check or ok play clears the host. Our own routes are excluded.
- `apiServer.js`: the dead-host data is fed from provider checks, `verifyTopStreams` and `evictReportedRow` (web and APK failures), and cleared by web ok reports. The floor now ends 400 ms after a good-prior provider's Telugu row lands, not only when that provider was first. Log line: `answer-floor-cut`.
- `lib/runtime/providerPrior.js`: the speed scale now runs from 2 to 10 s. castletv scores 0.656 and netmirror 0.428.
- Web: `lib/player/fatalPolicy.js` and `Player.jsx` stale path. A failure reason now names the status: `http 403`, or `manifestLoadError http 404`.
- APK: `FailPolicy.errorName` and `PlayerVm.handleError`. Reasons read like `multimovies: ERROR_CODE_IO_BAD_HTTP_STATUS http 403` (51 chars, under the 60-char cap).
- Not changed: `masterMatchesTitle`, ffprobe, and the language tags.

## Verification

- `test/floorCut.test.js`, with castletv Telugu at +700 ms after gdmirror at +50 ms:
  - HEAD: answered at 2524 ms (fails).
  - New code: answered at 1128 ms, CastleTV first, GDMirror kept.
  - With no good prior, the floor still holds: 2504 ms.
- `test/deadHosts.test.js`: 8 tests. `test/providerPrior.test.js`: 2 new tests. The old formula gave the inverted order shown above.
- Suites:
  - `node --test test/*.test.js`: 1551 pass, 0 fail.
  - `cd web && npx vitest run`: 192 files, 1718 pass.
  - `./gradlew :app:testDebugUnitTest`: 1270 tests, 0 failures, 9 skipped.
- Local Playwright, web :3200 against the API :8790 started with the VM's `PRIMARY_PROVIDERS=castletv,netmirror`. NetMirror was blocked in the browser. Play was clicked with no dwell, after an API restart. One run per title:

| title | before (HEAD) | after |
|---|---|---|
| 1384528 | 7050 ms, CastleTV Telugu | 10040 ms, CastleTV Telugu (Castle Telugu row at +4289 vs +3432) |
| 656908 | 9370 ms, hubcloud Telugu | 13530 ms: MultiMovies `http 403`, then MultiMovies Telugu |
| 784572 | 4716 ms, MultiMovies Telugu | 6404 ms: 4 CastleTV `runtime mismatch (103m vs 154m)`, then OneTouchTV (no Telugu) |

  The local runs are not a valid before/after. The first Telugu row arrived from upstream at +2.4 to +5.6 s in both runs, and `next dev` adds about 1.7 s from click to request. Beyond that:
  - The dead-host logic fired on the after run: `[dead-host] sank proxy.vidbolt.xyzx8 tmdbId=784572`.
  - The web reason now reads `http 403`.
  - The before runs wrote play reports to the local DB. That changed the local priors and per-title memory for the after runs.

## Open

- 784572 after run: the web left Telugu for an untagged OneTouchTV row while the `?full=1` rows were pending. Fixed on web and APK, see the addendum below. Unverified on the APK device and in prod.
- Prod effect of the floor cut is estimated small. Only 11 of 71 kept-floor requests had castletv, vidout or netmirror return rows before the answer (log time is to the second).
- The biggest remaining fixed cost is `EARLY_ANSWER_FLOOR_MS` (2500 ms). It is an env knob, and changing it is a product decision.
- APK ok plays do not clear a dead host. Only web ok reports and passing byte checks do.
- Nothing is deployed. The prod effect is unverified until VM and APK carry the change.

## Addendum: failover waits for the full list (2026-12-21)

The rule, web and APK:

- A failover finds no alive row in the wanted language, and the `?full=1` rows are still pending. The player waits for them and shows "Finding sources…".
- The cap is 20 s (`FULL_WAIT_MS`), the VM per-provider deadline that bounds the full answer.
- The wait ends early when a wanted-language row lands or the full list ends. The best wanted-language row then plays, else the next row by the old order.
- No wait when the full list is complete, during a viewer language pick, or with no alive row at all.
- Wanted language: the viewer's pick, else Telugu when the failed row carries it, else the playing language. The CastleTV rows of 1384528 list Hindi first, so the playing language read as Hindi and the first fix did not wait there.

Code:

- Web: `lib/player/fullWait.js`, `Player.jsx` (`recoverBySwitching`, `failSwitchRef`, the wait effect), `useResolve.morePending`, `backend.js` `onMorePending`, `loadingModel.js` `waitingMore`.
- Web merge fix: a `?full=1` row without languages or audio tracks wiped the tags of the row already shown (`onMore`). It now keeps them. The test failed at HEAD.
- APK: `FailPolicy.failoverStep` and `wantedLanguage`, `PlayerVm.failover` split into `advance` and `waitForFull`, `LoadingModel.Input.waitingMore`. Pending means `fullJob` or the late VM join is active. The full merge (`Ranking.mergeMoreLanguages`) keeps ids and tags, so tried rows stay tried.

Tests: `web/test/fullWait.test.js` (17), new cases in `useResolve.test.jsx`, `streamsPrewarm.test.js`, `loadingModel.test.js`. APK `FullWaitTest.kt` (11), one case in `LoadingModelTest.kt`. `SwitchCopyGuardTest` now reads `failover` plus `advance`.

Live, local web :3200 and API :8790, Playwright, NetMirror blocked in the browser. The local API has no `PRIMARY_PROVIDERS`, so it answered complete. The browser shaped the first answer to the 784572 partial: CastleTV Telugu rows plus the non-Telugu rows, `partial: true`. It held `?full=1` for 10 s and aborted CastleTV media to stand in for the wrong-length file. One run per title:

| title | HEAD | fix |
|---|---|---|
| 784572 | gdmirror Tamil at +4.3 s. Late-Telugu switch to MultiMovies at 13 s | waited 11636 ms, then VidBolt 15 (gdmirror Telugu), 151 min |
| 1384528 | not run at HEAD. First fix: gdmirror Hindi | waited 11427 ms, then VidBolt 17 (gdmirror Telugu), 177 min |

Suites: web 193 files, 1741 pass. APK 1282 tests, 0 failures, 9 skipped (one earlier run had a `VidriftApkTest` failure that passed 3 of 3 alone). Server 1551 pass.

