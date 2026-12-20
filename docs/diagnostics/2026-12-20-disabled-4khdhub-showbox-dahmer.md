# Disabled providers: 4khdhub, Showbox, dahmermovies, 20 December 2026

Verdict: keep all three disabled. None can be revived by a code fix. No code changed.

Evidence rung: live upstream requests from the laptop (Reliance Jio network), run through the provider modules in node, plus single curl GETs. Times are UTC. No VM requests were made beyond reading the config.

| Provider | Site alive | Playable bytes | Blocker | Recommendation |
|---|---|---|---|---|
| dahmermovies | yes, listing 200 | no | Cloudflare JS challenge on every file | keep disabled |
| 4khdhub | yes, search works | 0 of 12 links | Google Drive quota, zip landing pages, no Telugu catalogue | keep disabled |
| Showbox | showbox.media yes, fed-api.pstream.mov no | not reached | needs a personal FebBox `ui` token; PStream API is NXDOMAIN | keep disabled |

## Why they are disabled

- Local and prod `utils/user-config.json` both set `enableShowboxProvider`, `enable4khdhubProvider` and `enableDahmermoviesProvider` to false. Prod `febboxCookies` count is 0.
- Prod `data/resolve-config.remote.json` does not name any of the three.
- Git: Showbox was switched off in `1f62833` (2026-09-20). 4khdhub and dahmermovies were switched off in `d67480b` (2026-09-24). Neither commit gives a reason.
- `providers/dahmermovies.js:13-33` records the older reason: a FortiGuard web filter blocked `a.111477.xyz`. That block is gone today.

## dahmermovies

- Module run on RRR (579974), 14:03:06: 5 streams, including `RRR.2022.1080p.Telugu.WEBRip.DDP5.1.Atmos...mkv`.
- Directory GET, 14:03:15: HTTP 200, 18073 bytes, 7 video files.
- File GET via the worker `p.111477.xyz/bulk?u=...`, 14:04:50: HTTP 403 "Just a moment...", `_cf_chl_opt`. Same result with no headers (5416 b) and with UA and Referer (5649 b).
- Direct file GET on `a.111477.xyz`, 14:05:00: HTTP 307 to the same challenged worker.
- Result: every file byte sits behind a Cloudflare JS challenge. This is an access control. ExoPlayer and `<video>` cannot pass it. Neither direct nor proxy works.
- Code defect to fix before any re-enable: `paths.slice(0, 5)` after a 4K-first sort dropped 2 of 7 RRR files, including the `Multi.DD.Atmos` release. That breaks repo rule 1. (Derived from the 7-file listing and the sort code; the run printed 5 streams.)

## 4khdhub

- Domain from `phisher98/TVVVV` `domains.json`: `https://4khdhub.lol` (Cloudflare 172.67.198.63).
- RRR run, 14:05:24: "Primary search found 0 results". Search GET `/?s=RRR`, 14:06:52: HTTP 200, page says "Oops! No results Found". The site has no RRR. The upstream nuvio provider uses the same `/?s=` search, so this is catalogue, not parser drift.
- Inception (27205) run, 14:07:24 to 14:07:36 (12 s): 14 download links, 12 candidate URLs, 5 returned streams.
- The 5 returned streams are `hubcloud.mov/drive/zd/...`. GET 14:10:41: HTTP 200 `text/html`, a "TBOX Download" page that builds a `.mkv.zip` archive. These are not video. The provider marks them VALID because its HEAD check accepts any 2xx.
- The 7 rejected `*.workers.dev` file links: HEAD 403. One GET 14:10:41 with no headers: HTTP 403, Google JSON `downloadQuotaExceeded`. That is a per-file Drive quota, not a header gate. Direct versus proxy is unverified: no link served bytes.
- 10Gbps buttons (`hubcloud.mov/gpq/...`) fail with "Final link not found": the redirect no longer carries `?link=`. Unverified further, to stay inside the request budget.
- Language loss: the TBOX page states `[Hindi DDP 5.1 + English DTS-HD MA 5.1]` in the file name. The stream title the provider emits is the opaque token, with no `languages` or `audio` field.

## Showbox

- Module run on RRR, 14:11:45 to 14:13:47 (121.9 s): 0 streams.
- `fed-api.pstream.mov` timed out at 30 s. Cloudflare DoH answers NXDOMAIN (Status 3). P-Stream's settings page says FED API was replaced by a token-free "Finger API".
- `www.showbox.media` timed out. Jio DNS returns 49.44.79.236 (`RELIANCEJIO-IN`), an ISP sinkhole. DoH returns Cloudflare 104.21.16.1, so the site is alive elsewhere. I did not bypass the ISP block.
- Real links need a personal FebBox `ui` cookie (`febbox.com/console/video_quality_list`). None is configured locally or on prod. Stopped here, as briefed.
- Code defect: the run cached `NO_URL_FOUND` for movie/579974 after transport timeouts only. A network failure poisons the cache. I deleted that scratch cache entry.

## Changes needed outside this scope (not made)

- None to `registry.js`, `lib/routing/*`, or config while the providers stay disabled.
- `lib/selfheal/classify.js` `segmentVerdict`: a 200 `text/html` media fetch returns `ok`. It should return `refused` or `html`. Measured on the 4khdhub zd page.

## What self-heal would need

| Provider | Canary title | Failure mode and classifier |
|---|---|---|
| dahmermovies | RRR 579974 (Telugu file present) | segment `403` + `Just a moment` is `blocked/cloudflare` today; `segmentVerdict` says `refused`. Must never rediscover. |
| 4khdhub | Inception 27205 (no Telugu catalogue) | Drive `downloadQuotaExceeded` is per file: `explain` gives `down/quota`, `isDailyQuota` is false, correct. Needs: HTML landing page as non-video, and `gpq` drift as `drift`. Domain heal can read `domains.json`. |
| Showbox | RRR 579974 | `ENOTFOUND` on fed-api is `host/dns`; a missing `ui` token needs a `token-miss` rule. Healing cannot supply a token. |

## Tests

`node --test test/*.test.js`: 1528 pass, 0 fail (brief baseline 1517; other agents added tests).
