# Review: cineverse, vidrift, insertunit (2026-12-20)

Prod VM1 runs 7e2e60a. The pm2 process started 2026-12-19 19:16:03 UTC (00:46 IST). "Since deploy" means after that time. VM log times are UTC. DB times below are IST. Read-only review: no code changed.

## Verdicts

| Provider | Works in prod | Self-heal works | Root cause of the gap | Smallest fix |
|---|---|---|---|---|
| vidrift | working | yes | none in vidrift. Two canary titles are de-listed upstream (verified on the page). | none |
| insertunit | working | yes, with one blind check | canary runtime check uses plain `fetch`, which cannot resolve `*.interkh.com` on VM1 | `lib/selfheal/proof.js` `proofFetch()`: default to `utils/dnsFallback` `fetchWithFallback` |
| cineverse | degraded | no: false degraded loop | `lib/mmhub/linkedResolver.js:102` throws when the only child answered not-listed. The mm-canary reads that as an outage and keeps cineverse degraded. | return `notListed` (or `[]`) instead of throwing when there are no errors and every child said not-listed or no rows |

Cross-cutting: a segment timeout is still not "slow" in two of three places. See section 3.

## 1. Health since deploy

Command: `metrics_minute` summed where `ts_min >= 1797707763000`, and `provider_health` (cumulative, all time).

| Provider | calls | ok | empty | error | timeout | streams | Telugu calls | avg ms (since deploy) | EMA ms (all time) | trips (all time) | last_ok_at IST |
|---|---|---|---|---|---|---|---|---|---|---|---|
| cineverse | 28 | 24 | 1 | 3 | 0 | 35 | 9 | 6170 | 6544 | 11 | 12:16:35 |
| vidrift | 21 | 19 | 2 | 0 | 0 | 24 | 6 | 1652 | 825 | 18 | 12:16:27 |
| insertunit | 16 | 11 | 5 | 0 | 0 | 11 | 0 | 1895 | 2820 | 0 | 13:05:50 |
| gdmirror (ref) | 21 | 20 | 1 | 0 | 0 | 305 | 14 | 9401 | 8088 | 15 | 13:05:54 |

- Breaker lines for the three since deploy: 0 (`grep -i 'breaker|tripp'` on out and error logs). `provider_health.trips` has no timestamp, so trips since deploy cannot be split out of the totals.
- Cineverse EMA rose from about 5.5 s to 6.5 s.
- insertunit empty: all 6 log lines are `not-found tt... (HTTP 404)`. The title is not in its catalog. Correct classification.
- vidrift empty: `not-listed ... orionStreams null on 2 host(s)` for 857598 and 200946.
- cineverse errors: 4 log lines, all `no supported playable sources in published embed`. Three are mm-canary runs on Dhootha S1E1 (`vidrift: not listed`). One is a user request, 1508168 at 07:35:56 UTC (`vidrift: no rows`).

## 2. Real plays

| Provider | play_day since deploy | play_day all time | source_stats since deploy |
|---|---|---|---|
| cineverse | 0 | 0 ok, 0 fail | none |
| vidrift | 0 | 3 ok, 0 fail | 1250502, played_ok 02:13 IST, Telugu, startup 10346 ms |
| insertunit | 1 ok (web, 734253, Tamil) | 6 ok, 0 fail | 734253, startup 5885 ms, desktop, `played_ok_at` null (no Telugu, by design) |

No play failures for any of the three. The vidrift play at 02:13 IST updated `source_stats` but wrote no `play_day` row. Not explained here (unverified).

## 3. Self-heal state

Self-heal tables, whole DB: `selfheal_drops` 3 rows, `selfheal_variant` 10, `selfheal_header` 0, `provider_heal_ledger` 2. None of them hold a row for these three providers. Drop accounts and variants are wired for multimovies, showsst, gdmirror and nexus only.

Selfheal canary (`provider_canary`, runs and fails are all time):

| Provider | state | runs | fails | runs since deploy | result |
|---|---|---|---|---|---|
| cineverse | ok | 103 | 65 | 2 (23:36, 05:46 UTC) | pass, bytes ok mp4, telugu_ok 1 |
| vidrift | ok | 111 | 60 | 2 (23:16, 05:26 UTC) | pass, bytes ok mp4, telugu_ok 1 |
| insertunit | ok | 100 | 0 | 2 (00:26, 06:36 UTC) | pass, bytes ok ts. `runtime ... row0 unknown (fetch failed)` both runs |

MultiMovies hub canary (`provider_canary` keys `mm:*`):

- `mm:vidrift` ok, runs 107, last 08:36 IST.
- `mm:cineverse` **degraded**, fails 3, last 13:06 IST, next 15:06 IST. Reason: `error Dhootha S1E1: Cineverse: no supported playable sources in published embed`. A degraded server sinks in `sortStreamsCanonically` (`apiServer.js`, `l.degraded`).
- `mm:cineverse:tv:200946:1:1` keeps `telugu_ok 1`. Code path (`lib/mmhub/canary.js` lines 67 to 76): an error on a title with a Telugu baseline is kept as an outage, and the baseline never resets. `TELUGU_RESET_AFTER` counts only complete answers. So cineverse stays degraded while Dhootha stays unlisted.

Dhootha is really unlisted. One laptop GET at 07:41:30 UTC, `embed.vidrift.in/embed/tv/200946/1/1` with the provider Referer: 200, 35341 B. `orionStreams` null, `bigbangUrl` "", `bigbangFallback` "", `orionDubs` [], `evionUrl` "", `vexonUrl` "", `selfhostUrl` null. Every key exists in the fixture `test/fixtures/vidrift/rrr-bigbang-page.html`: no parser drift. vidrift answered Dhootha at 03:06 UTC and not from 05:46 UTC. A first laptop GET without the Referer got 403.

Heal actions: `provider-heals.json` holds vidrift base `embed.vidrift.in` (seed `.net`, how `config`). The log shows one held offer: `[heal] titlepage offer vidrift https://embed.vidrift.net from=device reporters=1/2 (held: needs a second reporter)` at 20:43 UTC. No heal ran for the three since deploy.

Timeout classification (the earlier `ok:false reason timeout` problem):

| Place | Timeout treated as | Evidence |
|---|---|---|
| Selfheal canary bytes (`lib/selfheal/canary.js:208`) | slow, wait, no heal | inline regex. No slow case for these three since deploy. |
| Server byteCheck on `/api/streams` | still `ok:false`, row sinks in its language group | live 27205: insertunit `byteCheck {"ok":false,"reason":"timeout"}`. `apiServer.js:918` sinks any `ok === false`. `ATTEMPT_MS` 2500 vs insertunit TS 1.15 MB in 3039 ms (direct-first doc). |
| mm-canary segment check (`lib/mmhub/canary.js:119`) | failure, server degraded | `[mm-canary] Cineverse degraded fails=1 ... reason=segment Dhootha S1E1 (1 rows): timeout` at 22:57:12 UTC |

`segmentVerdict` (`lib/selfheal/classify.js:138`) has no production caller. Only `test/selfhealFalseDead.test.js` uses it.

## 4. Cineverse host rotation

Own-row hosts (rows titled `Cineverse · ...`, not Vidrift children):

| Host | Seen | Web route |
|---|---|---|
| `s2.westwaveconsulting.shop` | 19:19 UTC, 14 proxy log lines | proxy |
| `s2.streamcraftpro.sbs` | live 27205, 07:38 UTC | proxy |
| `silvercrestlaw.online`, `metrostrikefit.cfd` | 0 log lines. 22 `cineverse:direct/direct` route rows, all 19:17 to 19:24 UTC, none after | direct, webReferrer origin |

Route totals since deploy (`[route]` lines): cineverse proxy/direct 61, direct/direct 22. So after 00:54 IST no cineverse row went web direct.

Older hosts in `last_known_good` (all before deploy): `s2.pureharvesthub.shop`, `s2.orbitpackpress.sbs`, `s71.apexsignalwave.sbs`, `s71.novafoundryhub.online`, `s1.emeraldshorepartners.store`, `s36.velvetbloomart.shop`, plus other families: `*.cdn-centaurus.com`, `callistanise.com`, `*.acek-cdn.com`. Cineverse child rows on `hazel9.grey58.top` belong to vidrift and stay proxy (404 with a foreign Origin).

Host-pattern rule: **not proposed**. Evidence is 2 measured hosts, both `s36.*`. The current hosts are `s2.*` with a different path shape (`/play/.../master.txt`, `.woff` segments) and are unmeasured. A pattern such as `^s\d{1,3}\.[a-z]{6,30}\.(shop|online|cfd|sbs|store)$` would cover them, but nothing shows they accept our origin as Referer with ACAO. Next step: measure two `s2.*` hosts (no Referer, then any https Referer, then a browser play) before adding it.

## 5. Live requests (2 VM requests)

| # | UTC | Request | HTTP | Time | Rows |
|---|---|---|---|---|---|
| 1 | 07:38:53 | `/api/streams/movie/27205?full=1` | 200 | 6.76 s | 64 |
| 2 | 07:39:29 | `/api/streams/movie/579974?full=1` | 200 | 7.97 s | 51 |

Rows for the three:

| Req | Idx | Provider | Row | Languages | byteCheck | route web/apk | Host |
|---|---|---|---|---|---|---|---|
| 1 | 0 | vidrift | BigBang | Hindi, Arabic, Indonesian, Telugu | ok | proxy/direct | hazel9.grey58.top |
| 1 | 3 | cineverse | Vidrift child BigBang | same | ok | proxy/direct | hazel9.grey58.top |
| 1 | 7 | vidrift | Orion Hindi | Hindi | ok | proxy/direct | embed.vidrift.in |
| 1 | 42 | cineverse | own row | Hindi, English | none | proxy/direct | s2.streamcraftpro.sbs |
| 1 | 51 | cineverse | Vidrift child Orion Hindi | Hindi | ok | proxy/direct | embed.vidrift.in |
| 1 | 61 | insertunit | Russian/Uk/English | Russian, English | **timeout** | proxy/direct | hye1eaipby4w.interkh.com |
| 2 | 0 | vidrift | BigBang | Russian, Telugu | ok | proxy/direct | hazel9.grey58.top |
| 2 | 1 | insertunit | Russian/Telugu/Hindi | Russian, Telugu, Hindi | ok | proxy/direct | hye1eaipby4w.interkh.com |
| 2 | 8 | cineverse | Vidrift child BigBang | Russian, Telugu | ok | proxy/direct | hazel9.grey58.top |

Provider times (log, request 1): vidrift 862 ms, insertunit 2173 ms, cineverse 6738 ms. Request 2: vidrift 0, insertunit 0 (cache), cineverse 1829 ms. `providerErrors` empty for all three.

## 6. Other findings

- insertunit 27205: the provider logs `langs=[Russian,Uk,English]`. The API row says `["Russian","English"]`. `utils/streamSchema.js:251` drops a language `resolveLanguage` does not know. That is audio information loss (CLAUDE.md rule 1). Not Telugu. Fix: map `Uk` to Ukrainian, or keep the raw label when it does not resolve.
- vidrift 857598 BigBang was `unlabelled ... audio=1` twice (20:56 and 22:56 UTC), so the row was invisible to Telugu ranking. Not checked whether the page held a language for it. Since 05:06 UTC the title is not listed.
- vidrift 1505644: `1 master(s) dropped ... "BigBang" hazel9.grey58.top HTTP 404`. A dead master, not a label drop.
- cineverse often returns the same vidrift child row as vidrift (same host and title). Ranking sees two copies.

## Not verified

- Trips per provider since deploy (no timestamp per trip).
- Why the vidrift play at 02:13 IST has no `play_day` row.
- Whether `s2.streamcraftpro.sbs` or `s2.westwaveconsulting.shop` would play web direct.
- That vidrift "Telugu" renditions are Telugu speech.
- The fixes above. None is written or tested.
