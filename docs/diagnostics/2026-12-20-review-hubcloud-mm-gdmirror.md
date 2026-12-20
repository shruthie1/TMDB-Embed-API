# Review: HubCloud, MultiMovies, GD mirror in prod (2026-12-20)

Window: deploy 2026-12-19 19:16:04Z (00:46 IST) to 2026-12-20 07:38Z (13:08 IST).
VM code matches 7e2e60a: md5 of 10 files (the three providers, `lib/selfheal/{canary,dropAccount,variants,headerProfile}.js`,
`lib/routing/providerRoutes.js`, `providers/registry.js`, `apiServer.js`) equals `git show 7e2e60a:<f>`.
Read-only. One live API request. No code changed.

## Verdict

| Provider | Now | Self-heal | Main issue |
|---|---|---|---|
| hubcloud | working | partly working | Canary never checks Telugu (`telugu_ok=-`). Per-title 404 counts as a provider fail. |
| multimovies | working | working, one wrong drop | A VidBolt `dracula` multi-audio master (with Telugu audio) is dropped as "disguised" on every title, by a host-wide 6 h cache. |
| gdmirror | working, slow | working, one wrong label | Canary writes `state=down` for a partial answer that had rows. p50 8.6 s, 3 calls hit the 16 s cap. |

## 1. Health since deploy (logs) and `provider_health` (cumulative)

Log counts (`[registry] <p> fetch duration|fetch error`, `provider <p> returned N`), pm2 out and error logs merged:

| Provider | calls | errors | rows>0 | rows 0 | partial | p50 / max ms |
|---|---|---|---|---|---|---|
| hubcloud | 21 | 7 | 13 | 2 | 0 | 2855 / 6187 |
| multimovies | 38 | 2 | 18 | 0 | 3 | 3851 / 9919 |
| gdmirror | 28 | 0 | 12 | 2 | 10 | 8643 / 16001 |

- hubcloud errors: 5 itemised, all `HubCloud upstream HTTP 404` (734253 x2, 1213243, Dhootha S1E1 x2 from mm-canary). 2 more in the final count, not itemised.
- multimovies errors: 2, both Dhootha S1E1 (200946), every VidBolt server `HTTP 429`, classified `down rule=throttle`, `[heal] skip rediscover`. Correct.
- No breaker trip for any of the three since deploy (`tripped breaker` lines only for netmirror, nexus).

`provider_health` at 13:06 IST (counters are lifetime, not since deploy):

| Provider | attempts | successes | misses | tripped_until | last_ok_at | EMA ms | trips |
|---|---|---|---|---|---|---|---|
| multimovies | 995 | 772 | 0 | null | 12-20 12:16:29 IST | 2566 | 38 |
| gdmirror | 276 | 215 | 0 | null | 12-20 12:16:35 IST | 7818 | 15 |
| hubcloud | 153 | 94 | 0 | null | 12-20 12:16:31 IST | 3291 | 17 |

## 2. Real plays since deploy (`source_stats`, `play_day`)

| Provider | ok | fail | detail |
|---|---|---|---|
| hubcloud | 4 | 0 | 656908, 1384528, 1250502, 1654581. All Telugu, startup 969 to 4846 ms. `play_day` web 1384528 play_ok=19. |
| multimovies | 3 | 1 | ok: 734253, 1384528 (atlas mp4 on bcdnt), 299534 (TV, 23514 ms). fail: 656908 `switch: switch timeout` on a `proxy.vidbolt.xyz` row. |
| gdmirror | 0 | 0 | no play recorded under `gdmirror`. |

The one multimovies fail is the `proxy.vidbolt.xyz` relay. The atlas MP4 rows (the VidBolt revive) played.

## 3. Self-heal state

Drop account (`selfheal_drops`, logs): 0 `dropped-all`. 16 `[selfheal] drops multimovies` lines, all `state=ok`. Drops: `label`, `master-http:1`, `master-unreadable:3` (apk), and `disguised:1..2` on every resolve since 02:57Z.

Variants (`selfheal_variant`, all from canary bytes, no promote, no demote):

| Provider | variant | ok / fail | last reason |
|---|---|---|---|
| multimovies | orion, quantum, vega | 2/0, 1/0, 2/0 | canary bytes ts |
| multimovies | atlas, stray | 2/0 each | canary bytes mp4 |
| gdmirror | atlas | 2/0 | canary bytes mp4 |
| gdmirror | comet, vega | 2/0 each | canary bytes ts |
| gdmirror | quantum | 0/1 | segment short 72b |

No `dracula` row: the canary never reads it, because the request path drops it first (section 4). The order does not change requests: MultiMovies asks every server in parallel.

Header profiles (`selfheal_header`): empty. No `header-heal` line. The atlas MP4 rows already ship `noReferrer`, so no 429 happened to learn from. Not exercised.

Canary since deploy: multimovies 2 pass (rows 21, 20, `telugu_ok=1`). gdmirror 2 pass (rows 23, 21, `telugu_ok=1`) and 1 `fail kind=down rule=partial` at 21:26:20Z (16001 ms, rows came back). hubcloud 2 pass (rows 1, `telugu_ok=-`). Heal ledger: no entry for any of the three. No heal action other than the two throttle skips.

## 4. Live check (1 request, 07:38:44Z)

`curl 127.0.0.1:8787/api/streams/movie/1384528?full=1`: HTTP 200, 0.026 s, 47 rows. Served from the cache filled 2 min earlier by real request `e9ef5f2c` (07:36:39Z).

| Provider | rows | Telugu rows | byteCheck | route web/apk |
|---|---|---|---|---|
| hubcloud | 1 | 1 (Hindi, Tamil, Telugu, Kannada, Malayalam; 10 audio) | ok | proxy / direct |
| multimovies | 18 | 2 (atlas mp4 1080p, 480p) | ok on both Telugu rows, none on the rest | 12 mp4 direct/direct; 6 hls proxy/direct |
| gdmirror | 20 | 2 (same atlas mp4 files) | ok on Telugu, VIDOUT, Vidrift | mp4 direct/direct; VIDOUT direct/direct `webReferrer:origin`; rest proxy/direct |

- hubcloud `thumbnails`: present, keys `vtt, sprite, headers`.
- `e9ef5f2c` multimovies: `default=12(atlas) orion=0 atlas=12 comet=0 quantum=0 vega=5 dracula=1 stray=1`, `found=19 kept=18 drops=disguised:1`. The dropped row is the `dracula` master, the only multi-audio VidBolt master.

## 5. Problems, root cause, smallest fix (not applied)

1. MultiMovies `disguised` drop loses a Telugu audio master. `disguisedHost()` (`providers/multimovies.js:690`) caches one verdict per host for 6 h (`DISGUISE_CACHE_MS`, line 136). `proxy.vidbolt.xyz` flipped to `disguised=true` at 02:57:24Z. Since then every master on that host is dropped: 26 drops. The verdict comes from one segment of one master. `segmentsDisguised` does not read the HTTP status. This breaks non-negotiable 1. Fix: keep the row and sink it (`byteCheck {ok:false, reason:"segment disguised"}`), the same rule as refused rows. Optional: key the cache by master path, not host. Unverified: whether `dracula` segments are really image-wrapped today. The 2026-12-19 measure was 403 JSON.
2. HubCloud canary never checks Telugu. `TELUGU_TITLES` (`lib/selfheal/canary.js:47`) is `{579974, 784572}`. The HubCloud canary title is 1709391 (`providers/hubcloud.js` `CANARY_TITLE`), so `telugu_ok` stays null, although its row lists Telugu. Fix: add 1709391 to `TELUGU_TITLES`, or run 579974 for hubcloud as well.
3. HubCloud 404 on a listed title counts as a provider fail. `read()` throws `HubCloud upstream HTTP 404` (`providers/hubcloud.js:152`) with no `titleEmpty`. The catalogue listed the title. The host answered, the file is gone. 5 of 21 calls. No trip yet, but it feeds the breaker streak. Fix: on the player page (not a relay), a 404 sets `titleEmpty: true`. Read from code, not tested.
4. GD mirror canary: partial answer recorded as `state=down`. `canary.js:343` sets `state = kind` ("down") for `rule=partial`, and `fails` grows (lifetime 349 of 398 runs). Rows came back. No ledger fail, no heal, so serving is not hurt. The admin view shows "down" for 30 min. Fix: `state = 'partial'` for that rule, and do not count it in `fails`.
5. GD mirror is slow. p50 8643 ms, 3 calls at the 16 s `AbortSignal.timeout` (`providers/gdmirror.js:7`), 10 of 28 partial (child vidout, multimovies, vidrift fails). Its VidBolt rows duplicate MultiMovies rows. No fix proposed here: it does not block a Telugu answer, because multimovies brings the same files at p50 3.9 s.

## Not verified

- Playback of any row on a device or browser. Evidence is `source_stats` reports and server byteCheck.
- Whether the `proxy.vidbolt.xyz` segments are image-wrapped or refused today. No upstream fetch was made.
- The 2 hubcloud errors not itemised.
- The 404 breaker effect (problem 3) is from reading `providers/registry.js`, not a test.
- `provider_health` gives lifetime counters only. The since-deploy numbers come from logs.
