# OneTouchTV check, 2026-12-19

OneTouchTV works now. Every breaker trip in the logs came from one upstream outage. That outage ended on 2026-12-18 without any code change. No server change is needed. The APK labelled that outage "not listed". That is fixed and unit-tested, but not yet on a device.

## Answer

| Question | Finding |
|---|---|
| Why 49 trips? | `trips` is a lifetime counter in `provider_health`. pm2 logs keep 7 days, which show 17 trips. The other 32 have no log. |
| Cause of the 17 trips | 17 of 17: HTTP 404 from `/vod/<id>/episode/1`, after search and detail succeeded. |
| Catalogue miss, timeout, 5xx, 429, parse | 0 trips each. All 79 empties were `"<title>" not found` (notListed), so none counted. |
| Is the outage over? | Yes. From 2026-12-12 01:23 to 2026-12-17 23:38 UTC, every title got 404 on the episode endpoint, the RRR canary included (24 canary fails). From 2026-12-18 05:48 every title hits: RRR, 3 Spider-Man films, Saiyaara. No restart since 2026-12-14 15:48 UTC. |
| What still fails | One title: tmdb 656908, `mk-ramayana-rise-of-a-legend-2026`. It got a 404 on every attempt from 2026-12-16 to now. The breaker's per-title dedupe counts it once: no trip since 2026-12-17 15:31, `consecutive_misses=1`. |
| Does the VM keep catalogue misses out of the breaker? | Yes. The VM's `providers/onetouchtv.js` returns `notListed()`, and its `apiServer.js:571-574` passes `!notListed` to the breaker. |

## Evidence

Persisted row (VM, read-only `better-sqlite3`, 09:5x UTC):

```
attempts 445, successes 277, trips 49, consecutive_misses 1, tripped_until null,
last_miss_title "movie:656908::"
```

Trip cause per trip. This is the event before each `tripped breaker` line in the merged out+error logs, 2026-12-12 to 2026-12-19:

```
17 provider onetouchtv failed: HTTP 404 from https://api3.devcorp.me/vod/ID/episode/1
```

Exact error text, by title: `HTTP 404 from https://api3.devcorp.me/vod/mk-ramayana-rise-of-a-legend-2026/episode/1`. Other titles gave the same text: `mk-spider-man-no-way-home-2021`, `mk-pushpa--the-rise-part-1-2022`, `mk-spiderman-homecoming-2017`, `mk-suzhal--the-vortex-season-1-2022`, `mk-captain-america-civil-war-2016`, `mk-spiderman-far-from-home-2019`, `mk-avengers-infinity-war-2018`.

Canary: 24 `fail ... HTTP 404 from /vod/mk-rrr-2022/episode/1` up to 2026-12-17 23:38. Then 5 `pass rows=1`, the last at 2026-12-19 06:38:55.

## VM against local code

The VM has no `.git`. The files were copied to the scratchpad over ssh and diffed against local.

| File | Diff lines | OneTouchTV breaker impact |
|---|---|---|
| `providers/onetouchtv.js` | 17 | Cache keys include host/key/iv, and the pinned-host bypass. No breaker change. |
| `lib/runtime/metrics.js` | 37 | Local adds `recordProviderThrottle` (429 Retry-After). OneTouchTV logged no 429. |
| `apiServer.js` | 192 | The notListed and titleEmpty paths are on the VM. Local adds the 429 throttle branch. |
| `lib/selfheal/onetouchtv.js` | 0 | Same. |

## Fix (APK only)

`OneTouchTvResolver.resolveAll` (1.2.67) turned a second 404 after a search hit into an empty list, logged as "not listed". The prod outage disproves that rule. On the device, an empty result calls `breakers.remove(name)`. So a 6-day outage cleared the breaker on every title, and the Check row showed "none" with no reason. The title was listed, because search found it.

The APK now throws the second 404, as the server does. `OnDevice.countFailure` already counts the same title once, so a single dead title such as Ramayana cannot pause the provider.

- `android/app/src/main/java/com/chitram/app/resolve/OneTouchTvResolver.kt`: second 404 is rethrown.
- `android/app/src/test/java/com/chitram/app/ShowsstOneTouchApkTest.kt`: `oneTouchDetail404ServesLastGoodThenRetriesOnceWithout` now expects `StepException` code 404. Before the fix it failed with `Success([]) expected:<404> but was:<null>`.

Server: no change. Its 404 path already throws. The breaker behaved correctly during the outage. `lib/runtime/metrics.js` and `apiServer.js` are untouched.

## Live check (2 requests, laptop, 09:59 UTC)

1. `getOnetouchtvStreams('579974','movie')` (RRR): 1 row in 3427 ms. `OneTouchTV | peertube`, HLS, quality Auto, host `aapanel.devcorp.me`, `languages: []`, `audio: []`, 36 subtitle tracks.
2. The same resolve, then one GET of the row's playlist: HTTP 200, `application/x-mpegurl`. It is a master playlist with 2 variants (480p, 720p, `mp4a.40.2`) and 0 `EXT-X-MEDIA` lines. The playlist names no audio language, so the provider has none to drop. The language comes later from the probe. The comment at `providers/onetouchtv.js:462` says "single flat media playlist". That is now out of date, but it does not change any output.

## Tests

- Server OneTouchTV: `node --test test/onetouchtv*.test.js test/selfhealOnetouchtv.test.js`: 24 pass, 0 fail.
- Server full: `node --test test/*.test.js`: 1330 tests, 1325 pass, 5 fail. All 5 are in `mmFullAfterHeal`, `mmPartialHealCache` and `multimovies`, which other in-flight edits touch. This check changed no server file.
- APK: `./gradlew :app:testDebugUnitTest --tests '*OneTouch*'`: 15 tests, 0 fail.

## Not verified

- The causes of the 32 trips before 2026-12-12: those logs are rotated out.
- Whether the Dec 12-17 404s were upstream-wide or only for the VM's IP. The device was not tested during the outage.
- Why the last device play was Nov 27. Server logs show 7 `[route] ... OneTouchTV` lines, but no device-side data was read.
- The APK fix on a device. It is verified by unit test only.
- Whether 656908 really is the film the upstream calls "Ramayana: Rise of a Legend". Its IMDb cross-check passed on the VM.
