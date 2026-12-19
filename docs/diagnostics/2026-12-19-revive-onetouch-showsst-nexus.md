# Revive OneTouchTV, ShowsSt, Nexus (2026-12-19)

| Provider | Verdict | Recipe | Code change |
|---|---|---|---|
| showsst | Alive. Our request shape went stale. | Ask the player's named sources: `&sources=s4`, then `s1`, then the bare route. | Server and APK. |
| onetouchtv | Alive. Resolve works. Playback fails when a segment is not in the CDN cache. | None from our side. Headers, HTTP version and IP family do not change it. | None. |
| nexus | Down upstream. The site hits its Cloudflare Workers daily plan limit (Error 1027) every day. Before the limit, our parse fails. | None found. The limit resets at 00:00 UTC. The manifest step cannot be tested until then. | None. |

## ShowsSt

Cause: the player no longer uses the bare route `/movie?id=<id>&mode=json`. It asks named sources (`&sources=s1`, `s4`, `s3`, `s2`). The bare route now answers `{"source":null}` for most titles.

Evidence (laptop, `/private/tmp/claude-503/ss/q.js`, provider's own `apiHeaders`):

| Time (UTC) | Request | Answer |
|---|---|---|
| 16:40:36 | 27205 bare | 200, `source: null` |
| 16:40:21 | 27205 `sources=s1` | 200, `Bloodstone`, HLS on `v3.infinix.st` |
| 16:40:24 | 27205 `sources=s4` | 200, `Obsidian`, HLS on `cdn2.ngcloud.app` |
| 16:40:28 | 27205 `sources=s2&vh=1` | 200, `source: null` |
| 16:40:40 | 27205 `sources=s3&vh=1` | 200, `Bloodstone` |
| 16:40:43 | 579974 `sources=s1` | 200, `Bloodstone` |
| 16:40:46 | 579974 `sources=s4` | 200, `Obsidian` |

- Player page `vidqueen.st/embed/movie/27205` (16:39:50): `preFor('s1')`, `preFor('s4')`, `preFor('s3')`, `preFor('s2')`. Labels `s1 Bloodstone`, `s4 Obsidian`, `s6 Nightshade`, `s9 Darkmatter`.
- s4 plays: playlist 200, 282854 B. First segment on `doomsday.mom`: 200, 5602212 B, first byte `0x47` (MPEG-TS), sent as `image/jpeg`.
- s1 does not play from the laptop: first segment on `a2.whysosigmabro.cfd` gave 403 `text/html`. So s4 goes first.
- VM logs today: 1 pass (`1555847`, 15:55) against about 20 nulls, all on the bare route. `provider_health.showsst`: 691 attempts, 658 successes, last ok 2026-12-19 15:55 UTC.

Change:

- `providers/showsst.js`: `SOURCES = ['s4', 's1', null]`. The first call uses s4 and keeps mirror failover. On an explicit null, it asks the next source on the same mirror. A failed later call is logged and skipped.
- `android/.../resolve/ShowsstResolver.kt`: same order, same rules (`ShowsstResolver.SOURCES`).

Proof, server code, laptop, 16:53:41 UTC: `getShowsstStreams('27205','movie')` gave 1 row in 3455 ms: `showsst · Obsidian`, hls, `cdn2.ngcloud.app`. `verifyOne` on the row: `ok: true`, container `ts`, duration 8887.9 s. Inception runs 148 min.

Cost: a title the catalogue lacks now takes 3 API calls instead of 1.

## OneTouchTV

Resolve works: `provider_health` last ok 16:28 UTC today. Laptop resolve of 628241 and 579974: 1 row each.

Segment hosts rotate: 628241 used `te.elechnologlovin.store` earlier and `te.goallermdin.shop` (Tencent EdgeOne) at 16:43. 579974 uses `uk.8273671.xyz` (Cloudflare).

| Time (UTC) | From | Request | Result |
|---|---|---|---|
| 16:43:24 | laptop | 628241 init | 200, 1372 B `ftyp`, TTFB 5.5 s |
| 16:43:24 | laptop | 628241 seg 1 (HTTP/2) | no answer in 20 s |
| 16:44:00 | laptop | 628241 seg 1 (HTTP/1.1) | 200, 211503 B `sidx`, TTFB 30.3 s |
| 16:44:54 | laptop | 628241 seg 1 again | 200, TTFB 2.5 s, `eo-cache-status: HIT` |
| 16:44:54 | laptop | 628241 seg 2 | 524 after 31 s |
| 16:45:53 | laptop | 579974 seg 5 | no answer in 60 s |
| 16:47:00 | laptop | 579974 seg 5, IPv4 | no answer in 90 s |
| 16:49:04 | VM | 579974 seg 10 | 405 after 16 s, body starts `504 beca`, `cf-cache-status: MISS` |

Reading: a cached segment comes back. An uncached one waits on the origin, which answers in 30 s, times out (524) or returns its own 504. TLS connect is under 2 s on both CDNs. The cause is the origin behind the CDN, not our request.

- No headers to add: the episode API source object has no `headers` field (16:50:56, RRR: keys `type,id,contentId,name,quality,syncSource,url`). The CloudStream OneTouchTV extension (Luckez12/Cloudstream-Repo) passes only `source.headers`.
- One source per title (`peertube`). No second host to fall back on.
- Possible mitigation, not done: raise the segment timeout for OneTouchTV to about 35 s. The data shows a cold segment can succeed at 30 s, but 2 of 4 cold segments failed anyway. That needs a player-side decision.

## Nexus

Two problems, both upstream so far.

1. Daily limit. `www.moviesnexus.fun` answered 429 on the first POST (16:51:09 and 16:51:41 UTC). The page: "Error 1027. This website has been temporarily rate limited. The owner has reached their plan limits. Runs on Cloudflare Workers." This is site-wide and not per IP or per key. No `Retry-After`. Our own traffic is about 60 calls a day, so our retries do not cause it.
2. The VM logs, Dec 12 to 19, show this every day. The limit starts between 07:53 and 15:38 UTC and lasts to midnight. Before it, every attempt fails with `Nexus returned no supported media manifests` (7 to 18 a day).

`provider_health.nexus`: 145 attempts, 0 successes, `last_ok_at` null. `source_stats` has no Nexus row. Our Nexus code has never returned a row on the VM.

Not done: the manifest step needs a live answer from the extract API. It is blocked until 00:00 UTC. I did not reverse-engineer the site's challenge.

Small follow-up, not done: `quotaError` reads this page as `throttle` (900 s), because the 1027 text sits beyond the part of the body that is classified. Cooling down to the next 00:00 UTC would save about 60 wasted calls a day. That is `lib/mmhub/upstreamFailure.js` or `classify.js`, which are outside this scope.

## Tests

- `node --test test/*.test.js`: 1451 tests, 1451 pass, 0 fail.
- New or changed server tests: `test/showsstMirror.test.js` (3 new, 1 changed), `test/showsstSelfheal.test.js` (1 changed). Two new tests and both changed tests failed before the fix.
- APK `./gradlew :app:testDebugUnitTest`: 1129 tests, 0 failures, 0 errors, 9 skipped. New tests are `showsstAsksNamedSourcesWhenTheBareAnswerIsNull` and `showsstFailedLaterSourceDoesNotHideTheNextAnswer`. Changed tests are `showsstTvAsksSeasonAndEpisodeSpelledOut` and `ShowsstSelfHealingTest` (call count). They did not compile before the fix: `Unresolved reference 'SOURCES'`.

## Not verified

- ShowsSt on a device, and through the VM. Proof is laptop only.
- ShowsSt TV with `sources=s4`. Tested by unit test only.
- The `h` field that s4 returned for 579974. Its meaning is unknown, and it is not used.
- Whether s1 segments play with other headers. Only one header set was tried.
- Nexus manifest-stage failure cause: wait for 00:00 UTC.
- OneTouchTV with a longer timeout on a device.

## Request counts

- showsst: 1 player page, 10 API calls, 5 media GETs, plus 1 proof resolve (3 calls).
- onetouchtv: 2 resolves, 4 playlist GETs, 7 media GETs, 1 VM GET, 1 episode API call.
- nexus: 2 resolves, both stopped at the first POST.
