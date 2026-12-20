# Review: vidrock, castletv, vidout in prod (2026-12-20)

Window: deploy 2026-12-20 00:46:04 IST (pm2 restart 19:16:04 UTC) to 13:13 IST.
VM files `providers/{vidrock,castletv,vidout}.js`, `lib/routing/providerRoutes.js`, `lib/selfheal/{canary,classify}.js`, `lib/plays/counter.js`, `lib/media/segmentVerify.js`: md5 equal to 7e2e60a and HEAD.
Read-only. No code changed. Two VM API requests, both answered from cache.

## Verdicts

| Provider | Verdict | Root cause of the gap | Smallest fix |
|---|---|---|---|
| vidrock | working | Rows on Castle CDN files with no PMT tag carry no language. 27205: Solara and Altair are the same files as Castle's Tamil rows and show `[]`. | Copy `languages` from the castletv row with the same hscow/fcxmb path when the vidrock row has none. |
| castletv | working, misses some titles | `findTitleMatch` rejects a catalogue title with a parenthetical alt title. "O.M Operation Mole (Udhiram: The Blood Wood)" vs TMDB "O.M: Operation Mole" returns null (reproduced locally). 4 misses on 1384528 since deploy. | In `utils/titleMatch.js`, also try the catalogue title with a trailing `( ... )` removed, when the part in brackets is not a year. Add a test for this pair. |
| vidout | degraded | (1) 19 of 50 rows are web proxy: the CDN rotates root domains and only `globalexportgoods.shop` is in the route table. (2) APK direct fails with `ERROR_CODE_IO_BAD_HTTP_STATUS`. A cold segment answered 404 twice, then 200 (one measurement). | (1) Measure two other domains in Chrome. If they behave the same, set provider-level `web: DIRECT, webReferrer: ORIGIN` for vidout and keep the proxy fallback. (2) Retry a vidout segment 404 once after about 2 s, on the APK and in `segmentVerdict`, before calling it refused. |

## 1. Health

Since deploy, from logs (`[api] invoking`, `returned N streams`, `failed:`, `[registry] fetch duration`):

| Provider | Requests | Rows > 0 | 0 rows | Errors | p50 / p90 / max ms |
|---|---|---|---|---|---|
| vidrock | 21 | 18 | 3 | 0 | 950 / 2504 / 2549 |
| castletv | 22 | 14 | 8 | 0 | 857 / 1857 / 3033 |
| vidout | 24 | 14 | 4 | 6 | 694 / 1063 / 2409 |

- castletv 0 rows: 4 on O.M (matcher miss), 1 "Nayyi Navelli" vs "Nayi Naveli" (same film unverified), 1 DNK, 2 not in catalogue.
- vidout errors: 4 TLS disconnects on `bestmovietrailers.cyou` (429617) and 2 `ENOTFOUND syd.clarionquestgroup.cfd` (1433117). Both are dead per-title hosts in the upstream catalogue.
- No breaker trips since deploy.

`provider_health` (lifetime counters, at 13:06 IST):

| Provider | attempts / successes | ema ms | trips | misses | last_ok_at IST |
|---|---|---|---|---|---|
| castletv | 539 / 537 | 1512 | 4 | 0 | 2026-12-20 13:06:50 |
| vidrock | 815 / 779 | 1023 | 1 | 0 | 2026-12-20 13:06:51 |
| vidout | 399 / 344 | 971 | 2 | 1 (movie 1433117) | 2026-12-20 13:06:39 |

## 2. Real plays

`play_day`, rows with `last_at` in the last 24 h: castletv 14 ok / 3 fail, vidout 13 ok / 3 fail. Since deploy: castletv 4 / 0, vidout 5 / 1, vidrock 1 / 0.

Fail reasons (`source_stats` and `[learn] playback-report`):

| Provider | Title | When IST | Reason | Note |
|---|---|---|---|---|
| castletv | 299534 | 12-19 18:35 to 19:19 | `switch: no frame in 20s` x2 (castle-demux, hscow 720p), one startup outlier 1501817 ms | TV, before deploy |
| castletv | 1555847 | 12-19 21:25 | `runtime mismatch (109m vs 141m)` on 4 reports | Client guard worked: the next fcxmb row played 2 s later |
| vidout | 299534 | 12-19 18:29 | `vidout: ERROR_CODE_IO_BAD_HTTP_STATUS` | APK, `homechefrecipes.sbs` |
| vidout | 1389379 | 12-19 19:34 | `startup timeout` (15002 ms) | `contentpublishing.site` |
| vidout | 1505644 | 12-19 20:22 | none stored, startupMs 19991 | |
| vidout | 1654581 | 12-20 11:28 | `vidout: ERROR_CODE_IO_BAD_HTTP_STATUS` x2 | Only fail since deploy. APK direct, `socialportfolio.cyou` |

1654581 check from the laptop, with Referer `vidout.pages.dev`: master 200 (1318 B), variant 200 (79921 B). First segment 404 twice (1.32 s, 0.37 s), then 200 (908792 B) and 206 x2 about 1 min later.

Wrong classification: since 02:57 UTC every `client=web` play came from `okhttp/4.12.0` (nginx, 8 reports via Vercel). APK builds before 1.2.78 send `mediaUrl`, and `clientOfReport` treats that as web. Real browser plays since deploy: 19, all from one Mac between 19:18 and 20:21 UTC.

## 3. Self-heal

- `selfheal_drops`, `selfheal_variant`, `provider_heal_ledger`, `device_heal_hint`: 0 rows for all three. `selfheal_header`: 0 rows in total.
- Canary (`provider_canary`, error log): all three `state=ok`.
  - castletv: 111 runs, 97 fails. Through 12-19 each run failed as `drift rule=runtime` on Krack 784572 rows of 99m and 103m (wrong cut). Since 12-19 it logs `wrong-cut ... 2 of 4 rows; pass`. The false-dead fix works. Bytes ok, telugu_ok=1.
  - vidrock: 267 runs, 177 fails. Nova and Astra fail with `segment short 72b` and `70b`. From the laptop, a Nova segment is a 72 B 1x1 WebP (HTTP 200 and 206). The verdict is correct. The row stays in the answer with `byteCheck.ok:false` and sinks in rank. Atlas bytes ok, so the canary passes.
  - vidout: 100 runs, 0 fails. Bytes ok, ts.
- Latent risk: `HOST_RE` in `classify.js` maps `ENOTFOUND` to `kind: host`. For vidout that is a dead per-title media host, not a dead provider. No `classify vidout` line was logged, so it has not caused an action.
- castletv file tags: Adipurush 734253 logged `file tags English replace listed Telugu` twice. If the PMT tag is wrong, Telugu is hidden. Unverified.

## 4. Route

`[route] web direct provider=` lines exist only in the browser console (`web/lib/player/directRoute.js:94`), not on the VM. Server `[route]` rows since deploy:

| Provider | web direct | web proxy | Proxy hosts seen |
|---|---|---|---|
| vidrock | 214 | 41 | `cdn2.ngcloud.app`, `planetaryodyssey.xyz` |
| castletv | 50 | 0 | none |
| vidout | 31 | 19 | rotating hls3 domains (see verdicts) |

Proxy traffic (nginx and ts-proxy logs) for `hscow.com`, `fcxmb.com`, `globalexportgoods.shop` since deploy: 1 m3u8 and 27 ts, all from the Mac browser at 19:19:48 to 19:19:55 UTC. That matches the vidrock 1384528 report at 19:19:48. The later browser plays of vidrock (19:23:39, 20:20:13) and vidout (19:21:56) made no proxy requests, so they played direct. The cause of the one proxied play is unknown. It fits the `switchSource` bug fixed in 60afa86, which is not in 7e2e60a.

## 5. Live (2 VM requests, cached answers)

| Request (UTC) | HTTP, time | vidrock | castletv | vidout |
|---|---|---|---|---|
| `/api/streams/movie/1384528?full=1` 07:38:41 | 200, 0.36 s, 47 rows | 4 rows, all with hi/kn/ml/ta/te (ts-pmt), direct hscow/fcxmb, byteCheck ok on 1 | 0 (matcher miss) | 1 row hi/ta, `globalexportgoods.shop`, route direct + `webReferrer: origin` |
| `/api/streams/movie/27205?full=1` 07:39:07 | 200, 0.45 s, 64 rows | 8 rows: 2 English, 6 `[]`. 6 direct hscow; Atlas ngcloud and Nova planetaryodyssey web proxy. Nova `byteCheck {ok:false, reason:"segment short 72b"}` | 6 rows: English x2, Tamil x2, unlabelled x2 ("Ost"), direct hscow, byteCheck ok on 3 | 0 (not in catalogue) |

## Not verified

- Which client made the proxied vidrock play at 19:19:48 UTC, and why.
- Whether 60afa86 is live on Vercel.
- Cold-segment 404 on vidout hls3 hosts: one title, one sequence.
- Whether Castle's "Nayi Naveli" is TMDB 1654581, and whether the Adipurush "Telugu" files are Telugu audio.
- Vidout Referer rule on domains other than `globalexportgoods.shop` and `socialportfolio.cyou`.
