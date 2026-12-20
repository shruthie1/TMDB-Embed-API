# Review: ShowsSt, OneTouchTV, Nexus in prod (2026-12-20)

| Provider | Verdict | Root cause | Smallest fix (not done) |
|---|---|---|---|
| showsst | Working. Resolves through s4. Empty on 10 of 17 titles. | s4 carries older titles only. All 5 sources answer `source:null` for new releases. | Ask one null title (1384528) on `s6` and `s9` once each. Add any that answers to `SOURCES`. Unverified. |
| onetouchtv | Working for resolve. Playback through 35 s is unproven. | No real play since deploy. One episode 404 was classed as provider drift. | Treat a 404 on one matched title's episode URL, after the retry, as a title miss. |
| nexus | Broken. | Token, PoW and extract work. The decoded manifest URLs on `*.workers.dev` answer `200 "OK"` (2 bytes) or a Cloudflare 500 JSON. They never answer a playlist. | Try each server's `fallbackUrl` (sent, never read). Put `rows.upstreamError` into the thrown error. Unverified. |

Deploy: VM `/root/tmdb-embed-api`, pm2 start 2026-12-19 19:16:03 UTC (00:46 IST). The VM has no `.git`. Eight files match `7e2e60a` by sha1: the three providers, `upstreamFailure.js`, `classify.js`, `variants.js`, `canary.js`, `providerRoutes.js`. Window read: 19:16 UTC to 07:47 UTC.

## Health and plays

`provider_health` (cumulative, read 07:35 UTC):

| Provider | Attempts | Successes | Consecutive misses | tripped_until | last_ok_at |
|---|---|---|---|---|---|
| showsst | 702 | 669 | 0 | null | 2026-12-20 12:16:28 IST |
| onetouchtv | 513 | 294 | 0 | null | 2026-12-20 12:46:08 IST |
| nexus | 153 | 0 | 5 | 2026-12-20 13:15:52 IST | null |

The table has no per-deploy split. Against the doc snapshot of 19 Dec about 16:50 UTC: showsst 691/658 became 702/669, nexus 145/0 became 153/0.

Log outcomes since deploy (`grep -a -c` on the pm2 out and error logs):

| Provider | Rows | Empty | Error |
|---|---|---|---|
| showsst | 9 (2 canary) | 10 server, 3 APK | 0 |
| onetouchtv | 6 (2 canary) | 12 "not found" | 4 (HTTP 404, one title, 656908) |
| nexus | 0 | 0 | 12 "no supported media manifests", 5 aborted (6 s cap), 2 quota. 45 skips (breaker open), 7 breaker trips. |

Real plays: none for any of the three. `play_day` since 2026-12-19 has 47 rows, all other providers. `source_stats` last showsst play is 2026-12-09, onetouchtv 2026-11-27, nexus never.

## Self-heal

- ShowsSt order: `selfheal_variant` has one row: `s4 ok=12 fail=0`, no promote or demote. The learned order is the default: s4, s1, s3, s2, default. Canary explore did not run: it runs only when the main path is empty, and both canary runs passed (`bytes showsst 27205 s4 ok container=ts`, 22:36 and 04:46 UTC). An all-null title records no variant failure, by design (`providers/showsst.js:388`).
- Nexus quota: works. 19:17:49 UTC `daily quota (1027): back off 16931s until 00:00 UTC`. Canary: `skip nexus (throttled until 2026-12-20T00:00:00.805Z)`. No 1027 since then.
- Nexus after 00:00 UTC: the parser failure is back at 00:46, 01:56, 02:57, 03:38, 04:35, 04:51, 05:36, 05:58, 06:46, 07:35 UTC, and the live check at 07:47. The ledger reads `drift`, `reverify-failed`, next 22:06 IST. Heal: `canary host skip (no UPSTREAM)`. No heal path exists for this failure.
- OneTouchTV `segmentTimeoutMs`: 35000 in the effective routes table on the VM (`routesTable`, remote config v7 has no override). The APK reads it; web is `proxy` and the proxy keeps its 30 s body timeout. Canary bytes pass at 01:06 and 07:16 UTC (`rows=1 telugu_ok=0`). No real play, so 35 s is untested.
- `dropped-all`: 0 events. `selfheal_drops` holds only `showsst server state=ok`.
- Wrong class: OneTouchTV, 19:17 to 19:19 UTC. The search matched `mk-ramayana-rise-of-a-legend-2026` for 656908. The episode URL gave 404 four times, and each was logged `classify onetouchtv drift rule=unexpected`. The next hit cleared it (`verified ok (request; was drift)`). This is one title, not provider drift.

## Live checks

VM, 3 requests to `127.0.0.1:8787/api/streams/:provider/:type/:tmdbId` (`apiServer.js:1641`):

| Time (UTC) | Request | HTTP | Time | Rows | Error |
|---|---|---|---|---|---|
| 07:38:04 | showsst/movie/27205 | 200 | 1.62 s | 1: `Obsidian`, `sources=s4`, `cdn2.ngcloud.app`, languages `[]` | none |
| 07:38:06 | onetouchtv/movie/628241 | 200 | 2.67 s | 1: Ala Vaikunthapurramuloo, `aapanel.devcorp.me`, languages `[]` | none |
| 07:47:06 | nexus/movie/579974 (after the breaker cooled at 07:45:52) | 200 | 3.24 s | 0 | `Nexus returned no supported media manifests` |

Laptop, 2 moviesnexus requests, provider code with a logging `_deps.read` (`/tmp/rvnexus/probe.js`), 07:47:20 UTC:

| Request | Answer |
|---|---|
| POST `/movie/579974` | 200, RSC record `1:` with `token, nonce, timestamp, challengeSeed, difficulty`. This is the site's own proof of work, not a Cloudflare challenge. |
| GET `/api/extract` | 200, 22945 B. `servers=3`: Multi-Audio (7 audio tracks), 4K, 1080p. Every server has `url` (hex) and `fallbackUrl`. |
| 6 decoded URLs, `*.workers.dev/bcdnxw/...` | 4 gave `200`, body `OK` (2 B). 2 gave `500`, a Cloudflare error JSON without 1027. |

`tagged.rowFromMaster("OK")` returns null, so each candidate sets `Nexus manifest format unavailable`. The final throw drops that text. Other hypotheses not ruled out: the worker wants a different `Accept` (ours is `application/json,text/html,text/plain`), or the player sends extra headers.

Next probe (2 moviesnexus calls): save the decoded `url` and `fallbackUrl` and the `type` value for each server, then GET one `fallbackUrl`.

## Not verified

- ShowsSt `s6` and `s9`: no showsst request was in scope.
- OneTouchTV and ShowsSt playback on a device or web since deploy: no plays.
- Nexus `fallbackUrl`, and what the 500 JSON says: not captured.
- OneTouchTV and ShowsSt rows carry no audio language (`languages: []`). This is outside this review.
- The VM `routesTable` check ran a node script that opened the store. Its schema step is `create table if not exists`, and the tables existed. I did not check for writes.
