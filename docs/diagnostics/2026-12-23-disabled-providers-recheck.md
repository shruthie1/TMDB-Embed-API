# Disabled providers recheck from VM1, 23 December 2026

Verdict: no provider is revived. None served a media byte from the VM or the laptop. One code fix landed: dahmermovies keeps every file (rule 1). Nothing was enabled.

Rung: single curl GETs from VM1 (187.127.137.163) and the laptop, 05:31 to 05:40 UTC. At most 6 requests per upstream host. VM provider files match the laptop (md5 of vixsrc, dahmermovies, vidlink). All nine flags are `false` in VM `utils/user-config.json`.

| Provider | VM | Laptop | Telugu value | Verdict |
|---|---|---|---|---|
| vixsrc | `/api/movie/27205`: 403, 4551 B, "Sorry, you have been blocked" (Cloudflare WAF, VM IPv6) | TLS reset (`SSL_ERROR_ZERO_RETURN`), 0 B | Unlikely (Italian catalogue) | BLOCKED by Cloudflare WAF |
| dahmermovies | Listings 200: Inception 28 files (2 TELUGU), RRR 7 files (1 Telugu). File GET via `p.111477.xyz/bulk`: 403, `cf-mitigated: challenge`, "Just a moment" | Same 403 challenge, 5646 B | High: Telugu files listed | BLOCKED by Cloudflare JS challenge |
| 4khdhub | Search 200. RRR: "No results Found". Inception: 14 links, Hindi/English only. Link 1: HubDrive "File not found". Link 2: hubcloud, then `workers.dev` 403 `downloadQuotaExceeded`; other button is a `zd` zip page | Same file: 403 `downloadQuotaExceeded` | None | DEAD for this app (no Telugu, no bytes) |
| hdghartv | `/api/search`: 200, redirect to `/closed`, "Service Closed" | Same | None | DEAD (service discontinued) |
| zxcstreams | `zxcstream.cc` up. Old `.xyz` hosts NXDOMAIN. Player is an obfuscated Next.js bundle with `generateFrontendToken` and a decrypt step; no API url in the 2 chunks read | `/player/movie/579974`: 200 shell page | None: site offers English and Spanish dubs only | BLOCKED by token and encrypted API; no public scraper |
| videasy | `api.wecollege.net/seed`: 403 "you have been blocked". Old `api.speedracelight.com`: 404 | Same two results | Unknown | BLOCKED by Cloudflare WAF |
| vidlink | 27205: 200, 13020 B, 4 qualities share one fake `fzmovies.cms` url (linkType 2). Without `multiLang=0`: identical. RRR: `null` | 27205: same placeholder | None | DEAD (placeholder only) |
| streamflix | Config 200. Free pools `bb.` and `cf.streamflixserver.site` NXDOMAIN (VM resolver and DoH Status 3). Premium pool not used | Config 200 | Low (Telugu 0 in catalogue) | DEAD (free CDN gone) |
| Showbox | `fed-api.pstream.mov` NXDOMAIN. `febboxCookies` count 0 on VM | not run | Unknown | BLOCKED by personal FebBox token (report only) |

## Code change

- `providers/dahmermovies.js`: removed `paths.slice(0, 5)`. The cut came after a 4K-first sort. It dropped 23 of 28 Inception files, both TELUGU ones included, and the RRR Multi-audio file.
- `test/dahmermoviesListing.test.js` (new). Before the fix: fail, `actual 5, expected 7`. After: pass. `test/titleMatch.test.js`: 38 pass.

## Enable step, if a block lifts

Set the flag to `true` in VM `utils/user-config.json` (`enableVixsrcProvider`, `enableDahmermoviesProvider`, `enable4khdhubProvider`, `enableHdghartvProvider`, `enableZxcstreamsProvider`, `enableVideasyProvider`, `enableVidlinkProvider`, `enableStreamflixProvider`, `enableShowboxProvider`). Then restart `tmdb-embed-api` through `scripts/deploy-vm.sh`. Add a route row in `lib/routing/providerRoutes.js` after a one-segment direct versus proxy test. Owner approval first.

## Enabled providers, production, last 24 h (read-only)

Source: VM `data/learning.sqlite` (`metrics_minute`, `play_day`, `source_stats`) and pm2 error logs. One check run per provider (RRR, vm surface, `--max 1`).

| Provider | Resolve calls / ok / empty / error | Telugu rows | Plays ok / fail | Check run (vm, RRR) |
|---|---|---|---|---|
| cineverse | 50 / 31 / 19 / 0 | 18 | none recorded | PLAYS direct, audio untagged |
| vidout | 58 / 24 / 18 / 16 | 12 | apk 1 / 0 (Telugu) | PLAYS direct, audio untagged |
| insertunit | 38 / 16 / 21 / 1 | 1 | web 2 / 0 (Russian) | direct FAIL `ENOTFOUND`, proxy PLAYS, Telugu among 16 tracks |
| mapple | device only | n/a | apk 1 / 2 (Telugu); 1 fail "runtime mismatch (0m vs 161m)" | not run (device only) |
| vaplayer | device only | n/a | none recorded | not run (device only) |

- vidout errors: 14 "socket disconnected before secure TLS connection", 2 `ENOTFOUND syd.aurorionmedia.cfd`.
- Device stats are cumulative, not 24 h: mapple ok 12, empty 4, error 2. vaplayer ok 9, error 9.
- cineverse and vidout RRR rows are untagged. An untagged row is invisible to Telugu-first ranking (rule 1). Not in scope here.
