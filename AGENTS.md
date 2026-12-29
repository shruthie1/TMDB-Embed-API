# TMDB-Embed-API — working notes

Operational context for anyone (human or agent) working in this repo. Everything
here is MEASURED unless it says otherwise. Dates are when the measurement was
taken; re-measure before trusting an old number.

**Owner requirements R1 to R12 are in `CLAUDE.md`. Read them first, every agent.**
The app and the web each stand alone, our server is only the fallback, and there
is one engine design. They win over anything below.

## Running it

| Piece | Port | How |
|---|---|---|
| Express API | 8790 | `node apiServer.js` — plain node, NOT pm2 |
| Next.js UI | 3200 | `npm run dev` in `web/` |

- Restart the API: `pkill -f "node apiServer.js"` then
  `nohup node apiServer.js > /tmp/api8790.log 2>&1 &`.
  `POST /api/restart` returns 401 (`AUTH_REQUIRED`) without a session.
- **`/tmp/api8790.log` uses CARRIAGE RETURNS.** Always read it as
  `tr '\r' '\n' < /tmp/api8790.log | grep -a ...` — a plain `grep` sees one line.
- Never run `npx next build` while `next dev` is running.
- Refresh the search index (`web/lib/data/search-index.json` and `search-people.json`, guarded by `web/test/searchIndexFresh.test.js`, max 45 days): `node web/scripts/build-search-index.mjs`, ~3,500 TMDB requests, ~110 s: titles 250 requests ~13 s, then cast, directors and also_known_as 3,263 requests 95 s (2026-12-25). `ONLY=people` rebuilds only the people file.
- UI route is `/title/[type]/[id]`. `web/next.config.mjs` rewrites
  `/api/streams/*`, `/hybrid/*`, `/m3u8-proxy`, `/ts-proxy` to `API_ORIGIN`
  (default `http://localhost:8790`).
- Playback path: `web/lib/player/useResolve.js` → `web/lib/backend.js` →
  `GET /api/streams/:type/:tmdbId`.

Test baselines (api from 2026-11-16 and not rerun since; web and android 2026-12-26):

```
api      npm test                    195 passed, 0 failed (2026-11-16)
web      npx vitest run              263 files, 2906 passed, 0 failed
android  ./gradlew testReleaseUnitTest  1761 tests, 0 failed, 9 skipped
```

## The one rule that keeps being relearned

**Never lose audio or video information to save latency.** An unlabelled stream
is invisible to the language-first ranking, so dropping a language tag does not
give the viewer a slower Telugu result — it gives them no Telugu result.

This was violated once (non-blocking ffprobe, see below) and reverted on user
instruction: *"blocking is fine, never loose audio or video info"*.

## Browsers cannot set Referer or Origin

`Referer` and `Origin` are forbidden headers: neither `fetch` nor `<video>` can
set them. Any origin that gates on them MUST be proxied. This single fact is the
root cause of both the mapple pairing failure and the NetMirror browser failure.

Measured on NetMirror's CDN:

```
no Referer                     HTTP/2 429  text/html 185b
Referer videodownloader.site   HTTP/2 206  video/mp4, x-oss-cdn-auth: success
```

curl can send the header, Chrome cannot — which is why a stream "works in the
API but always fails in the browser".

`enableProxy` (`utils/config.js`, the `cfg.enableProxy === undefined` line, default **false**) is a ROUTING POLICY,
not a statement about whether the proxy exists. Proxy routes are always mounted
(`apiServer.js`) because `/hybrid/pair` needs them. With the policy off,
header-gated streams are still proxied and everything else goes direct:

```
[proxy] 5/6 stream(s) routed via proxy (header-gated origins); the rest direct
```

`routeStreams` in `lib/routing/providerRoutes.js`: `rememberStreams(streams)` MUST run BEFORE
any proxy rewriting, because both branches strip `headers`. Recording after
would store proxied urls with no headers and silently re-break `/hybrid/pair`.

## NetMirror

Two completely different paths that return different things. Do not conflate.

| | `/api/embed-tmdb/` (`fetchNetflix`) | `newtv` platform path (`fetchPlatform`) |
|---|---|---|
| Platforms | Netflix only | `PLATFORM_ORDER` = netflix, primevideo, hotstar (upstream also has disney) |
| Returns | `{url, resolution, size}` mp4 | `player.video_link` HLS |
| Quality | real rungs (`720p`, `1080p`) | `'Auto'` — HLS master decides |
| Language | **none in the API response** | **`postData.lang`** — authoritative list |
| Video | real | see the decoy problem below |

### embed-tmdb carries no language — ffprobe supplies it

The API returns only `{url, resolution, size}`. The tags were in the files all
along (measured 2026-09-23):

```
628241 Ala Vaikunthapurramuloo  stream1 aac language=tel
912649 Venom: The Last Dance    stream1 aac language=eng
```

`lib/media/mp4AudioProbe.js` reads them with ffprobe over HTTP (seeks to the
moov atom — a few hundred KB, does NOT download the film). Needs the `-headers`
CRLF blob for header-gated origins. Returns RAW ISO codes; `normaliseStream()`
in `utils/streamSchema.js` owns the mapping (`LANG_CANON` has `tel: 'Telugu'`).
Returns `[]` not null on failure — "nothing known", caller carries on.

Only the SMALLEST rung is probed: the resolution rungs are the same cut and
share one audio track.

Cost: **7330–9226ms cold, ~0ms warm** (30 min cache keyed on hostname+pathname,
ignoring the signed query).

**This probe BLOCKS on purpose.** A non-blocking version was tried and reverted
— it cut NetMirror to ~4s but shipped `languages:[]` on the request the viewer
actually sees. See the rule at the top.

### The newtv 220884 clip is a RATE-LIMIT response, not a missing title

newtv's API, search, post.php and player.php all work. Metadata is real:

```
AlaVaikuntha/netflix     langs=[Telugu]                     video_link=YES
AlaVaikuntha/primevideo  langs=[Hindi]                      video_link=YES
Oppenheimer/hotstar      langs=[English/Bengali/Tamil/Kannada/Hindi/Marathi/Telugu]
```

When THROTTLED, the video rungs are replaced by a shared clip while everything
else stays correct for the real title. Full master from a throttled request
(2026-09-23, movie 81252029 Ala Vaikunthapurramuloo):

```
#EXT-X-MEDIA:TYPE=SUBTITLES,...,URI="https://subscdn.top/subs/81252029/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080,...
https://s21.freecdn4.top/files/220884/1080p/1080p.m3u8?in=unknown::ni
```

The tells that this is a THROTTLE and not an absent title:
- subtitles are keyed to the REAL id (`subs/81252029/`), not to 220884;
- other titles show per-title audio (`audioIds=[81602830]` for Oppenheimer)
  against the same 220884 video — real audio, real subs, substituted video;
- the video url carries `?in=unknown::ni` — an identity/entitlement marker;
- the variant's segments are `2560_000.jpg` … 60 segments x 10s = 600s. A
  notice clip served as `.jpg` like every other segment, so it plays rather
  than erroring;
- HTTP status is **200** throughout. Nothing downstream can detect it from
  status codes alone — only the content is wrong.

**Probing causes it.** This session made dozens of newtv calls (3 platforms x
10 titles, plus rapid retries and chain traces) and thereafter got 220884 on
every request, including a single request after several minutes idle. An idle
gap of minutes does not clear a limit accumulated that way. An earlier note in
this file concluded "newtv video is a decoy, path unusable" — that was WRONG,
and it was wrong because the measurement was taken from an already-throttled
client.

Consequences for the code:
- `masterMatchesTitle` (`providers/netmirror.js`) correctly rejects the
  substituted master, so we never serve the clip. Keep it.
- But rejecting is the wrong RESPONSE to a throttle: the title is really there.
  This wants backoff / retry / request-budgeting, not permanent rejection.
- Do NOT benchmark or sweep newtv. Each sweep poisons subsequent measurements
  for an unknown window. Test with ONE request and state that it is one.

STILL UNMEASURED: what clears the limit (time, IP, `Usertoken`, OTP). Note that
`player.status = otp` (not `ok`) and upstream sends `Usertoken: ''` — the
obvious next lead, and cheaper to test than waiting out a limit.

Other NetMirror facts:
- `fallbackHls: /api/loffe/tt...` → **404, upstream headless-browser crash**
  (`browserType.launch: Target page, context or browser has been closed`).
  Not our bug, not recoverable from our side.
- Rung counts vary per title and are mostly 1. Sweep of 15 titles (2026-09-23):
  only Endgame and Wonka returned 2 (`720p,1080p`); 3 returned 0.
- When several rungs DO arrive they surface as N separate rows, not as `levels`
  on one stream, so there is no quality menu. `levels: []` for NetMirror today.
- No ABR/auto for NetMirror: `container: "mp4"`, a single fixed encode. Auto
  quality is an HLS multi-variant behaviour.

### NetMirror state, 2026-10-03 (6 NetMirror-path requests total, no sweep)

- **Netflix (embed-tmdb) works** from VM1: 628241 -> 1 row (Telugu 720p mp4)
  in 2.2s. Gandhari (1355228) is not on Netflix - 0 there is correct.
- **newtv (prime/hotstar/disney) is refused upstream**: discovery
  (`mobiledetects.com/checknewtv.php`) still answers and points at
  `https://tv.imgcdn.kim`, but `newtv/search.php` returns `403 text/html
  "Page Not Found"` - logged by us as a JSON parse error. Same from VM1 and
  Vercel. The `ott` project's resolver uses identical paths, so there is no
  newer protocol to copy. Not fixable from our side until the cause is known.
- **Why NetMirror vanished from the list**: `GATED_BY_DEMUX` skips it whenever
  castle-demux offers Telugu. On Vercel demux was off, so the gate never held;
  on the VM it holds for most titles. Fixed by making NetMirror its own flow
  in the web app (`Player.jsx`, once per title after playback starts, merged
  via `mergeSources`), so the first picture still never waits on it.
- Two bugs found on the way, both fixed: `mergeSources` matched rows by
  provider NAME (a second NetMirror row overwrote the first); the per-provider
  route skipped the header-gated proxy step and returned NetMirror's raw mp4,
  which its CDN refuses without a Referer. Both routes now share
  `routeStreamsForBrowser`.
- `web/lib/api.js` `listSources` is a stub returning null, so the Player's existing
  "re-ask after 9s on TV" refresh has never added anything.
- `providers/__nm_s.js` (an unused older copy of netmirror.js) was deleted
  2026-11-16; the registry now lists only providers with a record (`lib/providers/records.js`).

## Latency

Providers run CONCURRENTLY; total resolve time is set by the SLOWEST one, so a
single hung origin used to gate everything.

`providers/registry.js` — `PROVIDER_DEADLINE_MS`, default **20000ms**. Sized
above the worst measured cold run (netmirror 9226ms) with headroom; it exists
only to catch a hung origin. A first attempt at 6000ms cut NetMirror off and
silently dropped its Telugu tag — a correctness loss dressed up as a speed win.

Measured per provider (2026-09-23): onetouchtv 99ms, showsst 252ms, castletv
485–1541ms, mapple 1160–3214ms, vaplayer 2822ms, netmirror 7330–9226ms cold.

End to end: `628241` cold 17.4s / warm 3.6s, `912649` cold 7.0s / warm 3.6s —
with languages intact.

### VaPlayer dedupe probe

`toStreams` was 8332ms of an 8.5s fetch. All three dedupe probes hit their
8000ms timeout and returned null, because `urbansolardiyprojectshub.site`
answers **522** (Cloudflare origin unreachable, confirmed 19s to fail). The
probe is only an optimisation — it dedupes tokens pointing at the same media —
so waiting 8s to learn nothing was pure cost. Timeout is now
`VAPLAYER_PROBE_TIMEOUT_MS`, default **2500ms**. VaPlayer 8577ms → ~2820ms.

### ts-proxy progressive open range

`progressiveOpen` grew the upstream range by `openChunkKB` (4MB) on EVERY
`bytes=0-` request, per URL, unconditionally. hls.js probes an mp4 with
`bytes=0-`, reads a few hundred KB and closes, so the window kept widening on
abandoned probes. Measured before the fix on a NetMirror mp4:

```
headers 206 +597ms / +840ms / +4337ms
aborted 8, done 2
one request pulled 41218136 bytes (41MB) and threw all of it away
```

That self-inflicted traffic — not Node, not the extra hop — was the latency.
Growth is now re-armed only after a client drains a window
(`res.writableEnded`). After:

```
headers 206 +55ms
aborted 1, done 1
largest discard 2569831 bytes
```

Ruled out, do NOT re-tread:
- CORRECTED 2026-11-20: destroying a node-fetch v2 body does NOT free its
  socket (it is a PassThrough; the real response just pauses). `discardBody`
  now aborts the request first, and `pipeUpstream` uses it on client hang-up.
  Prod before: `[pool] active=16 queued=0 free=0` for 8h with no viewers. A body that drained cleanly must NOT be destroyed or the
  keep-alive socket never returns to the pool.
- The segment cache is URL-keyed, so it correctly never serves ranged mp4s.
- The proxy is NOT a throughput bottleneck for HLS segments. Same cold segments:
  `VIA-PROXY 2.65s/2.26s/3.62s` vs `DIRECT 2.15s/2.78s/1.95s` — roughly a wash.
  CastleTV `.jpg` segments are 74–188ms to headers, unaffected by the above
  (`looksLikeHlsSegment` skips the HEAD/probe preamble).

### Faster Telugu start (2026-12-19)

- Provider prior (`lib/runtime/providerPrior.js`): 7 days of Telugu
  `source_stats`, at least 5 reports per provider. Good means reliability
  (ok+1)/(n+2) of 0.65 or more and p50 startup of 6000 ms or less. VM copy
  2026-12-19: castletv 22 reports, p50 2264, good; vidout 5, p50 3955, good;
  netmirror p50 6528, not good; hubcloud 2 reports, no prior. Untagged rows
  get no prior.
- Telugu from a good-prior provider skips the 2500 ms floor and answers at
  +400 ms (`answerGraceMs`, log `floor=skip-prior`).
- `?full=1` still waits for every provider. The web asks it once after a
  partial answer, so an early full answer would lose later rows.
- Web prewarm also starts the `?full=1` follow-up when the answer is partial;
  Play joins it (`fetchFullShared`, `web/lib/backend.js`).
- APK: the details dwell also calls `Api.streams`. `Api.streams` keeps one call
  per title in flight, so Play joins it. START_BPS is 1 Mbps (480p rung).
- Telugu 5.1 is picked over 2.0 when the output has 6+ channels (web
  `AudioContext.destination.maxChannelCount`; APK TV, or phone API 32+ with an
  enabled spatializer, the media3 rule).
- MultiMovies segment 403 via the VM is upstream, not ours. VidBolt relay
  masters and playlists return 200 but every segment returns 403 "upstream
  refused" with any Referer. A laptop-minted segment through the VM ts-proxy
  returned 200 (217032 B). Rows now carry `byteCheck {ok:false, reason:
  "segment http 403"}` and sink; they are never dropped.
  Not fixed: `segmentsDisguised` ignores HTTP status.

## APK 1.2.98 player notes (2026-12-24, code only)

None of this is proven on a phone or TV yet. Changelog has the numbers.

- Hedge contract: `RowRace.Hedge` and `web/lib/player/startRace.js` share one
  contract (RACE-SPEC-V2.md). The head plays at once and is never probed. Probes
  start only when the head has no media bytes; the player moves once, only to a
  proven row; a wrong length never wins. Probing before play was dropped: it slowed
  healthy heads on the web (Leo 1.06 to 2.24 s, RRR 1.02 to 3.00 s). APK timings
  1500/4000 ms are provisional (web 800/2500 ms). Replace them with device
  first-frame times after 1.2.98, not with more Mac runs.
- Subtitle files from outside the stream go through `ExternalSubs` and the
  caption overlay. Never attach them to the media3 `MediaItem`: media3 1.5.1
  prepares an item only after every attached file opens, so one slow host holds
  the first frame (4.7 s on a phone, subtitles off). HLS in-stream subtitles stay
  media3 text tracks.
- Quality uses real segment size (`SegmentRates`, `RealRateSelection`). Masters
  understate BANDWIDTH (declared 1.13 Mbps, real 2.7 to 3.6 Mbps). Keep the rule
  "never below the declared rate", so an honest stream picks as plain media3 does.
- Late rows join off the main thread (`SourceJoin`). A 64-row merge on Main froze
  the Fire TV for 5.3 s. Keep list work off Main; Main only reads and assigns.
- No Android emulators on this Mac (user rule, 2026-12-24): the TV emulator alone
  used 360% CPU. Use Gradle JVM tests, one run at a time, or the user's own phone
  or TV when idle. Otherwise label the result unverified.
- A TV with a wrong clock cannot start plays. A Fire TV ran 17 days behind; TLS
  then fails to hosts whose certificate starts after the TV's date (HubCloud,
  VidOut, Mapple), so on-device resolves and direct plays fail. Check the TV date
  before blaming a provider. Never relax certificate checks to work around it.

## How to find main-thread stalls

2026-12-20: Play froze the Fire TV (API 25) UI for about 2.4 s. Cause: resolver
CPU work ran on `viewModelScope` (Main). Look for stalls in this order.

- Logcat: `adb logcat -d | grep -E 'Choreographer.*Skipped|\[freeze\]'`.
  "Skipped 71 frames" is about 1.2 s at 60 Hz. `[freeze]` lines come from
  `FreezeWatch` and give the length and `Screen:Phase`.
- Frame stats: `adb shell dumpsys gfxinfo com.chitram.app reset`, repeat the
  action, then `adb shell dumpsys gfxinfo com.chitram.app`. Read "Janky
  frames" and the 99th percentile.
- StrictMode (debug builds only, `App.onCreate`): disk and network on Main
  log under tag `StrictMode`. Use `adb logcat -s StrictMode`.
  `App.onCreate`'s own SharedPreferences reads show up there.
- Users' devices (every build): `FreezeMeter` pings Main every 250 ms. A wait of
  700 ms or more is one freeze. The `play` event carries `freezes`,
  `freezeMs` (worst) and `freezeAt` only when a freeze happened. The web sends
  `blockMs` and `longFrames` (worst long frame from Play to first frame). The
  VM logs both: `grep -E 'freeze=|block=' /tmp/api8790.log` (it uses `\r`,
  see CLAUDE.md). Nothing is stored.
- Static guard: `MainThreadGuardTest` fails when `.execute()`, `runBlocking`
  or `Thread.sleep` sits in a Main coroutine without
  `withContext(Dispatchers.IO/Default)`. It does not follow calls or see CPU
  work, so the 2026-12-20 bug would have passed it.
- Rule: after an IO hop, the caller is Main again. JSON decode, regex over
  pages and the StreamCache write go in `withContext(Dispatchers.Default)`.

## Hybrid pairing (mapple video + CastleTV audio)

`movie/1290190` "Lokah Chapter 1: Chandra" — three stacked bugs, all fixed and
browser-verified:

```
(a) headers dropped:  mapple master no-hdr 404 / with-hdr 200 RESOLUTION=3840x2160
(b) duration gate:    mapple 9376s vs Castle 8974s, TMDB runtime 151min = 9060s
                      delta 402s vs tolerance 15s
                      after: {"delta":402.29,"padded":true,"runtimeSeconds":9060}
(c) proxy unmounted:  video variant 404 "Cannot GET /m3u8-proxy"
                      after: video variant 200 2265072b / telugu audio 200 312696b
```

`utils/hybridStream.js` gates on TMDB runtime: a pair whose halves BOTH match
the runtime within `RUNTIME_MATCH_SECONDS` (600) may exceed the strict 15s
tolerance up to `PADDED_TOLERANCE_SECONDS` (900), and is flagged `padded`.

The 402s padding is NOT auto-correctable (ruled out): mapple segments are a
uniform ~2.1s throughout with no outlier block — distributed, not one ad break.
A PTS probe measured only `0.088111s`. The viewer nudge bar is the only lever;
`AudioMenu` warns when `padded`.

`describeStream` IS exported (`utils/hybridStream.js`, `module.exports.describeStream`) — an earlier note
claiming otherwise was wrong.

hls.js `startLevel` set at MANIFEST_PARSED is too late — the first fragment is
already in flight at the advertised top rung. `HLS_CONFIG_HYBRID` sets
`startLevel: 0` plus `abrBandWidthFactor: 0.7` / `abrBandWidthUpFactor: 0.8`.
The up-factor is deliberately NOT the TV profile's 0.5: that measured stuck at
360p for 36s with 87s buffered ahead.

## CastleTV muxed audio in production (browser-side, no ffmpeg)

Castle ships ONE MPEG-TS per title with every language muxed in as its own AAC
PID, tagged in the PMT (1508168: 0x101-0x105 = hin/mal/tam/tel/kan). The
playlist declares no `#EXT-X-MEDIA`, and hls.js plays only the first AAC PID.
castle-demux fixes that server-side but is OFF on Vercel (no ffmpeg, no
persistent job store), so prod played Hindi with no Audio menu.

`web/lib/player/tsAudio.js` + the fragment loader in `useHls.js` read the PMT
from the first main fragment and swap the chosen PID into hls.js's slot in
every packet header. Verified 2026-10-03 on chtrm2 against the real file's
per-language AAC: 154/154 decoder samples Telugu at start; after switching,
67/67 Kannada then 36/36 Telugu, 0 cross-language. Limits: AAC (0x0f) tracks
only; ciphertext/fMP4/native-HLS (Safari) fall back to the default track.

## Hybrid audio (Castle Telugu + another provider's video) needs a VM

Measured 2026-10-03 on 1355228 (Gandhari): every pairing with Castle audio is
refused on the Vercel API - `409 "the audio source carries no switchable audio
renditions"` - although showsst/VaPlayer and Castle are the same cut (7000s vs
7008s). The hybrid path needs ffmpeg (castle-demux, ptsRebase) and in-process
state (castle-demux jobs, `/hybrid/:id` jobs, streamHeaders) - none of which
serverless provides. Same code in Docker: VaPlayer+Castle -> 200, Telugu
DEFAULT, audio-3 rendition with `pts=-1.478556`, segment ffprobes as `aac tel`;
in the browser a Source click on VaPlayer paired and kept playing in Telugu.

Run the API from `docker-compose.yml` (fixed 2026-10-03: copies lib/ and
routes/, installs ffmpeg, Node 24, PORT=8787 - PORT outranks the 8790 in
user-config.json). Behind https set `PUBLIC_BASE_URL`; every absolute url now
goes through `lib/runtime/publicBase.js` (eight call sites used to ignore it).
Then point the Vercel web project's `API_ORIGIN` at that https origin.

showsst's CDN (d.phantomflix.net) answers `429` wrapped in a 503 once an IP has
made a burst of requests; that is what failed showsst pairing locally, not code.

## Production API on VM1 (since 2026-10-03)

The API runs on VM1 of the Telegram fleet (187.127.137.163; access per
`~/Documents/Projects/local/docs/FLEET-DEBUGGING-RUNBOOK.md`). Session
survival of the fleet outranks this app: never restart the fleet to fix it.

- Public: `https://tmdb-187-127-137-163.sslip.io` (sslip.io = free DNS; Let's
  Encrypt cert, certbot.timer renews). Vercel `chtrm` has `API_ORIGIN` = that.
- Code: `/root/tmdb-embed-api` (shipped tarball, not a git checkout). Secrets in
  its `.env` (600). Admin password rotated off the public default; plaintext in
  `/root/tmdb-embed-api/ADMIN_PASSWORD` (600).
- Process: PM2 app `tmdb-embed-api`, `127.0.0.1:8787` only (ufw is inactive, so
  never bind 0.0.0.0), `--max-memory-restart 500M`. It IS in the fleet's PM2 dump
  (`/root/.pm2/dump.pm2`) and `pm2-root.service` resurrects it at boot
  (measured 2026-12-19: back by itself after the 2026-10-17 reboot). The dump
  entry has no `kill_timeout`, so after a resurrect PM2 uses 1600 ms until the
  next `scripts/deploy-vm.sh` restart sets 10000. Never run `pm2 save` from
  this repo: the dump belongs to the fleet.
- nginx: `/etc/nginx/sites-available/tmdb-embed-api.conf`, proxy_buffering off.
- ffmpeg 6.1.1 from apt; installed with `NEEDRESTART_SUSPEND=1` after an
  `apt-get -s` showed 149 new packages and 0 upgrades.
- Rollback: set Vercel `API_ORIGIN` back to `https://tmdb-embed-api-sand.vercel.app`,
  redeploy web, re-alias chtrm2.

## Reliability knobs (2026-11-16)

| Env | Default | Effect |
|---|---|---|
| `FIRST_ANSWER_GRACE_MS` | 400 | With `PRIMARY_PROVIDERS` set, once a preferred-language stream exists the rest get this long (floor 2.5 s from request start, none on a repeat play), then the answer goes out with `partial: true` and they finish in the background. No Telugu stream yet: see "First answer waits for Telugu" below. |
| `PRIMARY_PROVIDERS` | unset | Turns the early answer on. Since 2026-12-19 it is only the cold-start seed for the wait set (VM: `castletv,netmirror`). Unset = wait for every provider. One prod call (628241, 2026-11-20): Castle Telugu at +0.8s, NetMirror 7.5s, mapple 16.0s with 0 streams, answer 16.5s. The web follows a `partial: true` answer with one `?full=1` call. |
| `TELUGU_WAIT` | data | `static` makes `PRIMARY_PROVIDERS` the wait set again instead of the data-picked one. |
| `PREFERRED_AUDIO_LANGUAGE` | Telugu | Server: ranking, the first-answer wait, and the confirmed rule. |
| `NEXT_PUBLIC_PREFERRED_LANGUAGE` | Telugu | Web (`web/lib/backend.js`): tiers, remembered provider, switch-once. The APK uses its own setting (`prefs.preferredAudio()`). |
| `PROXY_RATE_LIMIT_PER_MIN` | 600 | Per IP, shared by /m3u8-proxy, /ts-proxy, /sub-proxy. 0 = off. |
| `SHUTDOWN_GRACE_MS` | 8000 | SIGTERM/SIGINT drain. PM2's default kill_timeout is 1600ms, so set `--kill-timeout 10000` on the app to use it. |
| `CASTLE_DEMUX_FETCH_TIMEOUT_MS` | 8000 | Castle playlist/probe fetch on the /api/streams path. |

- `/api/health` returns uptime, memory (MB), per-provider breakers, `openBreakers`, uncaught/unhandled counts.
- Every response has `X-Request-Id`; log lines a request causes start with `[<id>]`.
- Boot exits 1 on an invalid port or malformed `PUBLIC_BASE_URL`; other config problems log `[startup][warning]`.
- `utils/user-config.json` is gitignored (it held the TMDB key). The loader falls back to the tracked `utils/user-config.example.json`. The key belongs in `.env` as `TMDB_API_KEY`.
- Web: `/api/streams` retries 5xx/429/network errors twice (0.8s, 2.5s); complete answers are cached per title in sessionStorage for 4 min; any fatal hls.js error fails over to the next source before showing an error; the stall ladder is 12/25/40s and also fails over a source that never started.


### First answer waits for Telugu (2026-12-19)

Measured on TMDB 656908, request 5e8e32e5: Castle had 0 rows at +1.0 s and
NetMirror's breaker was open, so the old 1.5 s `SECONDARY_GRACE_MS` cut sent
insertunit (Russian), vidout and vidrift (Hindi) at +2.5 s. MultiMovies Telugu
came at +3.35 s, hubcloud at +4.4 s. The web played Russian and never left it.

- No Telugu row in hand: wait for one (then +400 ms) or for every provider that
  can still bring one. `REQUEST_BUDGET_MS` (12 s) caps it. Only providers with
  20+ calls and 0 Telugu calls in the window get `SECONDARY_GRACE_MS`.
- Wait set (`lib/runtime/teluguWait.js`): top 4 providers by Telugu hit rate x
  share of Telugu calls within 6 s, over 7 days of `metrics_minute`
  (`telugu_calls`, `telugu_hist`, store v9). Plus providers that gave this title
  Telugu before (`last_known_good`), minus breaker-open or throttled ones.
  Cached 10 min. Under 20 calls in the window: `PRIMARY_PROVIDERS` seed.
- VM data 2026-12-19 (14 min, 48 calls): hubcloud 3/3, multimovies 3/3,
  vidrift 1/3, castletv 1/5 Telugu. The 656908 wait set would be
  castletv, hubcloud, multimovies, vidrift.
- Replay of the real 656908 rows with prod timings: first answer at 3785 ms,
  MultiMovies Telugu first.
- Switch once (web `lib/player/lateTelugu.js` + `Player.jsx`, APK
  `player/LateTelugu.kt` + `PlayerVm.lateSwitch`): a later Telugu row replaces
  the playing row when its tags name other languages only and the position is
  under 60 s. Once per title. Never after a manual server, language or track
  pick. Never from an untagged row.
- A play without Telugu (`prefOk: false`, or APK `langOk: false` for Telugu)
  clears `play_fails` but does not set `played_ok_at`. It is not remembered as
  the title's provider unless picked by hand, and an old memory without Telugu
  never leads (web `applyLastProvider`, APK `LastPlayed.startRow`).

## Deploying the API to VM1

`SSHPASS=... scripts/deploy-vm.sh` (add `--dry-run` to stage and check only).
It ships `git archive HEAD` (no web/, tests, secrets), keeps the VM's `.env`,
`utils/user-config.json`, `ADMIN_PASSWORD` and node_modules, runs
`node --check`, backs up to `/root/tmdb-embed-api-backups/`, restarts only
`tmdb-embed-api`, health-checks local and public, and rolls back on failure.
It never runs `pm2 save`.

## Deploying the web app

`chtrm2.vercel.app` is a MANUAL alias, not a project domain: `vercel --prod`
moves `chtrm-shettysais-projects.vercel.app` but leaves chtrm2 on the old
build. After every deploy run
`vercel alias set <new-deployment-url> chtrm2.vercel.app` and confirm with
`vercel inspect chtrm2.vercel.app`.

## In-app updates (2026-12-21; APKs on GitHub Releases 2026-12-24)

Any user updates the APK from inside the app. No Play Store, no third party.
The VM keeps only the manifest; the APK bytes come from GitHub, so the VM is
no download bottleneck.

- Server (`routes/appUpdate.js`, `lib/appRelease/releases.js`):
  `GET /api/app/latest` returns `{versionCode, versionName, sha256, size, url,
  minSupported, notes, certSha256}`, or 404 `{"error":"NO_RELEASE"}`. `url` is
  `https://github.com/shruthie1/TMDB-Embed-API/releases/download/chitram-apk/Chitram-<v>.apk`.
  `GET /api/app/apk/<version>.apk` (cache 5 min) and `/api/app/apk/latest`
  (no-cache) answer 302 to that url, so old links and the web link keep
  working with no APK bytes from the VM. Only `latest` and `d.d.d` names resolve.
  `CHITRAM_APK_BASE_URL` overrides the base. `CHITRAM_APK_SOURCE=vm` is the
  explicit rollback: url and route go back to streaming
  `<releases dir>/Chitram-<v>.apk` from the VM with Range. Any other value
  stays on GitHub and logs a warning. Never a silent fallback.
- Manifest lives outside the code dir, so deploys keep it: `CHITRAM_RELEASES_DIR`,
  default the code dir's sibling `chitram-releases` (VM:
  `/root/chitram-releases/manifest.json`). APKs up to 1.2.97 are also there
  from the old flow; newer ones are not copied.
- GitHub side (`.github/workflows/chitram-apk-release.yml`): a push to `main`
  that changes `releases/android/*.apk` (or the workflow file), or a manual
  run, uploads every committed `Chitram-<d.d.d>.apk` to ONE prerelease, tag
  `chitram-apk`, never marked Latest. Same bytes are skipped; different bytes
  for an existing name fail the run (bump the version, never replace). Only
  `GITHUB_TOKEN` with `contents: write`; checkout pinned by SHA; uploads with
  `gh`. A tag made by `GITHUB_TOKEN` triggers no workflow, and `chitram-apk`
  does not match docker-publish's `v*` filter.
- Publish (`scripts/publish-apk.sh`, VM side `scripts/publish-apk-remote.sh`):
  1. Build, copy to `releases/android/Chitram-<v>.apk`, commit, push to `main`.
  2. `scripts/publish-apk.sh --dry-run`: package, version, pinned cert
     `54d3b357...0ee3`. No VM contact.
  3. `scripts/publish-apk.sh` (VM write, owner's go-ahead). Only the manifest
     goes over ssh (Keychain `tmdb-vm1-ssh`). On the VM it checks the live
     `/api/app/apk/<v>.apk` answers 302 to the asset (exit 7 if not), polls
     GitHub up to `--wait` s (default 900, every 20 s; exit 6), downloads
     anonymously and compares size and sha256 with the local file (exit 4),
     refuses a downgrade without `--force` (exit 5), then swaps the manifest.
     The check runs on the VM because the laptop's network intercepts TLS.
     `--min-supported N` forces the prompt for builds below N.
- Rollback:
  - Release: `scripts/publish-apk.sh --version <older> --force`. Every
    committed version is an asset, so this is a manifest swap. Takes effect
    on the next app check (6 h after a good check, 30 min after a failed one,
    or "App updates" in Settings).
    This only stops the bad version spreading: the app never installs a lower
    versionCode, so phones already on it need a NEW higher version with the
    old code (roll forward).
  - Host: set `CHITRAM_APK_SOURCE=vm` in the VM env, restart the API. Only
    APKs present in `/root/chitram-releases` are served (1.2.97 and older);
    copy a newer one there by hand first, or its download 404s.
- Why Releases, not raw.githubusercontent.com: GitHub documents "no limit on
  the total size of a release, nor bandwidth usage", 2 GiB per file, 1000
  assets per release
  (https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases).
  raw.githubusercontent.com has unauthenticated per-IP rate limits that GitHub
  tightened without publishing numbers
  (https://github.blog/changelog/2025-05-08-updated-rate-limits-for-unauthenticated-requests/),
  and raw serves whatever the branch holds, so a force push changes bytes
  under a fixed URL. A release asset is never replaced by the workflow.
  If the repo turns on GitHub "immutable releases", new assets cannot be
  added to `chitram-apk`: keep it off or move to one release per version.
- Measured 2026-12-24: a public release asset (`cli/cli` v2.63.2) answers
  `github.com` 302 to `release-assets.githubusercontent.com` (signed URL,
  expires in about 1 h), which answers `Range: bytes=0-99` with 206,
  `content-range: bytes 0-99/1856`, `content-length: 100`.
  `ApkRedirectTest` pins that the app's client (`Api.buildClient`) follows
  VM 302, github 302, asset host, keeps Range across the cross-host hop, and
  needs no Content-Disposition. No app change was needed.
  First real run (8fd2a9f): 14 assets in under 153 s; the VM fetched 1.2.97
  in 1.4 s, 2954087 bytes, sha256 equal to the committed file.
- App (`android/.../update/`, 1.2.98 code, unverified on a device): checks
  `Api.VM + /api/app/latest` on a cold start and on return to the app, 6 h
  after a check that reached the server, 30 min after a failed one, and on
  every cold start while a `minSupported` update is pending (`UpdatePolicy.checkDue`).
  A last check dated in the future (clock moved back) counts as due. The
  "App updates" row in Settings ignores the wait (phone and TV; a dot on the
  Settings tab marks a waiting update). An offer shows as a bar at the top of
  the app (`UpdateBar`), not a dialog. Dismiss hides that version for 24 h; a
  mandatory update has no Dismiss. The bar never shows while the player is open. Download goes to `cache/updates`,
  resumes with Range, then must match sha256, the same package, exactly the
  advertised versionCode (newer than installed), and the installed app's
  signing cert set. Install: PackageInstaller session on API 26+, the
  `ACTION_INSTALL_PACKAGE` + FileProvider intent on API 25 (Fire OS 6).
  Debug builds (`.debug`) never check.
- Unknown sources: API 26+ opens "Install unknown apps" for Chitram and resumes
  on return. Fire OS 6 has one global toggle: Settings > My Fire TV >
  Developer options > Apps from Unknown Sources. The TV panel shows that path.
- Fire TV icon: an in-app update is a PACKAGE_REPLACED, so the Appstore deletes
  the sideloaded icon record as with `adb install -r`. `PackageReplacedReceiver`
  sends install-apk.py's two broadcasts (PACKAGE_REMOVED, PACKAGE_ADDED to
  `com.amazon.venezia/...AppManagerBroadcastReceiver`) 4 s after
  MY_PACKAGE_REPLACED. UNVERIFIED: the shell can send them; an app may be
  refused, and Android then drops them silently. If the tile is blank after an
  in-app update: open Chitram once, press HOME; if still blank, run
  `python3 android/install-apk.py --serial <serial>` or the two `am broadcast`
  lines in `android/branding/firetv-packaging.md`, then restart the TV. No root.
- Web: Settings shows "Get the Android app" (`/api/app/apk/latest`,
  rewritten by `web/next.config.mjs`; Next 14.2.15's own rewrite passes
  the 302 on, verified live on Vercel 2026-12-24) on
  Android browsers only, not in TV mode.

## Other ruled-out items

- VaPlayer 522 is upstream Cloudflare — identical with the proxy out of the path.
- showsst `master.m3u8` 522 on 1273049 is upstream, unrelated.
- `vi.spyOn` cannot observe ESM-internal calls.
- NetMirror returned 0 streams for 1290190, 811941, 1273049 on a refresh sweep.

## UI rules and parity (2026-12-20, user rule)

Every UI change ships on web (desktop, phone, TV mode) AND the APK (phone,
Fire TV) in the same change. Follow `.claude/skills/chitram-ui-change/SKILL.md`.
Shared data lives in `web/lib/contracts/*.json`, which the APK bakes in. Tokens live in
`web/app/tokens.css`, mirrored in `Common.kt`/`PlayerUi.kt`, with guard tests.
Design rules: focus is a shape-matched ring plus the existing lift, per
component (2026-12-21; rounded rect for posters and Top 10, circle for avatars,
pill for buttons, chips and Play, inner ring on the TV rail row); cards (posters,
Top 10, Continue watching, stills, cast, similar) take a slim silver ring, 1.5px at
2px, TV 2px at 2px (`--card-focus-ring-*`, `Focus.CardRing`, 2026-12-25 user);
controls keep the white 2px / 2px, TV 3px / 3px ring; no rings at
rest; never the default browser outline or the CSS `outline` property (web
box-shadow `--focus-ring-*`, APK `Focus.Ring` / `Modifier.focusRing`, guarded by
`focusTokens.test.js` and `FocusSpecTest.kt`); one button style, except the primary Play gradient
and the player; plain nav icons; TV text as plain as desktop; panels hug their content;
no em or en dashes in copy. D-pad: every control is reachable in visual order, Back
closes the innermost layer first, and this is proven by key-sequence tests.

## Conventions

- Native APK installation: build/sign with `bash android/build-release.sh`,
  then use `python3 android/install-apk.py --serial <exact-adb-serial>`.
  It detects the target type automatically. An explicit `--apk <path>`
  is also supported; the embedded `assets/chitram-surface.txt` must match the
  target (or be `universal`), regardless of the filename. One shared APK keeps
  square mipmaps and a wide Android TV banner. Fire OS 6 forcibly squares
  sideloaded icons; changing the PNG to 16:9 does not create a full-width tile.
  The installer reads the APK's embedded package/version (filenames and output
  metadata can be stale), checks it against this checkout, checks target API/CPU
  compatibility and refuses downgrades. It uses `install -r`, verifies the
  installed version, and on Fire TV repairs Amazon Appstore's sideloaded icon
  registration before opening Chitram and returning HOME. Phones and other
  Android TVs receive no Amazon hooks. Verify the pinned home tile AND apps
  grid after Fire TV updates; a successful broadcast alone is not visual proof.
  Do not use a bare `adb install -r` for Fire TV: Fire OS 6 deletes the cached
  sideloaded icon on PACKAGE_REPLACED. APK art changes alone cannot repair it.
  See `android/branding/firetv-packaging.md` and `android/branding/README.md`.

- Work on `main`. Do not create branches, commits, pushes or merges unless asked.
- Measure before claiming. Static inspection is not behavioural verification —
  exercise the surface the user actually looks at and paste the output. If a
  stronger check is unavailable, say why and label the result `unverified`.
- Playwright: the server menu closes between separate `browser_evaluate` calls,
  so open-menu + click must happen in ONE call. Keep observation loops under
  ~45s to stay inside the tool timeout. The play control may read "Resume" when
  watch progress exists.

## Caller URLs: public addresses only (2026-12-25)

Measured live: `/ts-proxy` and `/sub-proxy` served the VM's own
`http://127.0.0.1:8787/api/health` to anyone. Every fetch of a caller-supplied
URL now goes through `lib/net/addressGuard.js`: guarded http/https Agents for
node-fetch (proxy routes) and `guardedFetch` (built-in fetch with a guarded
undici dispatcher) for hybrid, cast, castle-demux, rebase and the
`?capabilities=1` probe. The check sits at connection level: IP literals before connecting (Node
skips `lookup` for them), every resolved address, and the socket's real peer.
Refused: 403 `{"error":"address not allowed"}`, one `[addr-guard]` line per host.

- Own media routes on `http://127.0.0.1:<PORT>` (`/mm/hls/`, `/showsst/m/`,
  `/media/inline/`, `/castle-demux/`, `/hybrid/`, `/cast/`) stay allowed: with
  `PUBLIC_BASE_URL` unset an inline playlist row reaches `/m3u8-proxy` that way. Other loopback
  paths, such as `/api/health`, are refused.
- Tests with localhost upstreams call `addressGuard._setAllowForTests(addressGuard.isLoopback)`.
  It is code-only: never config, environment or a request.
- Not changed: `/api/thumbs` (own pinned public-https check), `/mm/hls/`
  (fixed MPD host), self-heal device offers (DNS-checked, not pinned).

## Security (outstanding)

- Febbox clientId/secret and a Supabase auth token for the account owner were
  exposed in a working session and **should be rotated**.
- TMDB v3 key lives in `web/.env.local`; confirmed gitignored
  (`git check-ignore -v web/.env.local` → `web/.gitignore:3:.env*`).


## Provider configuration persistence — verified 7 December 2026

Chitram now uses the existing Supabase project (`Prep Tracker and Chitram`),
with separate `chitram_provider_config` and `chitram_provider_config_history`
tables. Do not write OTT/prep/account tables for provider repairs.

- `lib/selfheal/cloudConfig.js`: server-only Supabase access, local SQLite
  cache/outbox, compare-and-swap revisions, retry, no playback-path network wait.
- VM secrets are `CHITRAM_SUPABASE_URL` and
  `CHITRAM_SUPABASE_SERVICE_ROLE_KEY` in its mode600 `.env`. Never send the
  service credential to browser/APK or log it.
- Config version7, ttlSec300. VM polls cloud every60s. `/api/resolve-config`
  exposes merged public provider configuration; `/api/providers` honors its
  enabled flags while retaining an explicit local user disable.
- Verified heals use SQLite `provider_heal_state` (schema5). Since 23 Dec 2026
  the `data/provider-heals.json` mirror is no longer written. An existing file
  is read once as a legacy import and never deleted
  (`test/healOneCopy.test.js`). A fresh VM can restore from Supabase. Publisher-proven MultiMovies
  site changes persist with publisher/title/previous-address evidence.
- Docker uses named `chitram-data:/app/data`; the image creates the mount point
  owned by its app user. PM2 deployment retains its existing `data/` directory.
- Migration: `migrations/20261207_chitram_provider_config.sql`. Tables use RLS,
  reject anon/authenticated access, and only the service role can publish.
- Current operational evidence and limitations:
  `docs/diagnostics/2026-12-07-supabase-provider-config.md`.

### Repair history, problems view, shared learning (23 Dec 2026, local only)

- `lib/selfheal/history.js`: one append-only row per heal change (applied,
  replaced, expired, undone). SQLite `selfheal_history` is the cache and
  outbox; Supabase `chitram_selfheal_history` is the shared record. Ids are
  content hashes, so polls and replays add no duplicates. Secrets are stored
  as `sha256:<12 hex>` only. 180 days, 2000 rows. A missing table logs one
  line and retries after a day.
- Admin undo (`POST /api/admin/heals/undo`) restores the previous value or the
  seed. The undone value is refused by heals for 30 days.
- `/admin` shows "Needs attention" (`lib/selfheal/needs.js`): state, failing
  since, failed heals, canary fails, last error, last heal, the human action.
  Provider pages show the repair history and the undo buttons.
- `lib/selfheal/learningShare.js`: `selfheal_variant` and `selfheal_header`
  copy to `chitram_selfheal_learning` once a day. Restore fills only an empty
  local table; local rows always win.
- `lib/selfheal/candidates.js`: `<name>.candidates` in resolve-config, tried
  only inside a rediscover, adopted only after title proof plus a media byte
  check. No built-in provider lists candidates now (nexus, the only one, was
  deleted 2026-12-26); vidout has no known alternative. Cineverse has no host of its own (MultiMovies hub).
- Migration: `migrations/20261223_chitram_selfheal_history.sql`. Not applied
  anywhere yet; rollback SQL is in its header.


### Applied provider snapshot — 7 December 2026

`chitram_provider_runtime` records the effective public config and all24registered
providers/enabled flags, with an observation time and base configuration
revision. It is an observed view, not an operator override. Capture occurs after
cloud apply/checkpoint; a failed observation retries without dropping newer
heals or republishing acknowledged config. Do not flatten temporary heals into
the base config, probe providers to collect this snapshot, or include secrets.
See `docs/diagnostics/2026-12-07-all-provider-persistence.md` for the capability
matrix: only implemented discovery contracts are marked automatic.

## HubCloud is asked directly (2026-12-25)

- The `hubcloud` record (`source.requests`, `ids.imdb.fallback`) builds the HDPlay4u address from ids
  (the code files `providers/hubcloud.js` and `HubcloudResolver.kt` were deleted 2026-12-29):
  `/watch/tt...`, `/watch/tmdb-<id>` (302 to the IMDb page), `/series/tmdb-tv-<id>/s-S/ep-E`.
  MultiMovies is not asked: its HubCloud link opens the same page.
- Measured: 4 of 10 titles HubCloud missed that day were on HDPlay4u. 375 of 375 Telugu films
  compared had the same IMDb id as TMDB (one more was deleted from TMDB). VM, direct: 1.6-2.2 s.
- Trap: a missing episode answers 302 to another episode of the same series (s-1/ep-99 to
  s-01/ep-01). That is `notListed`; without the check it counts as a fault and trips the breaker.
- Supabase takes the shipped `routes/resolve-config.json` only when its `version` is higher.
  A bump also needs `web/public/resolve-config.json` (and its `revision`) and the
  `ResolveConfig.kt` default.

## Deleted providers (2026-12-25)

- Deleted on owner approval: 4khdhub, hdghartv, vidlink, streamflix, zxcstreams, vixsrc, videasy,
  dahmermovies, and Showbox with all its FebBox cookie code. Evidence: one VM curl per provider on
  2026-12-25, unchanged since 2026-12-23 (Cloudflare block or challenge, service closed, CDN or
  PStream host NXDOMAIN, no Telugu). Do not re-add one without a fresh check that it serves Telugu.
- dahmermovies listed a real Telugu RRR file; only a Cloudflare JS challenge blocked the file.
  If it ever comes back, the cf_clearance path in `proxy/proxyServer.js` was its only user.
- The VM `utils/user-config.json` still holds `enable<Name>Provider` flags for deleted providers
  (and uhdmovies, lordflix, notorrent), plus `febboxCookies`, `enablePStreamApi`, `cfClearance`.
  The loader ignores unknown keys; clean them by hand. `.env` `FEBBOX_CLIENT_ID`/`_SECRET` are unused.
- Only the registry's AsyncLocalStorage was Showbox code. The others (`lib/mmhub/resolveContext.js`,
  multimovies, vidrift, `utils/upstreamBase.js`, `lib/runtime/requestId.js`) serve live providers.

- 2026-12-26, owner approval: **Nexus** and **InsertUnit** are deleted. Nexus (moviesnexus.fun)
  was down daily and "manifest format unavailable" had no fix; Atlantic reaches the same MovieBox
  files. InsertUnit served RU+EN only, 720p cap, and gave HTTP 410/422 to datacenter addresses.
  Records keep a `retired` list: `/api/resolve-config` serves `insertunit: {enabled:false}` and
  `nexus: {enabled:false}`, because installed APKs read a missing `insertunit` section as on and
  would run their own InsertUnit resolver. The MultiMovies page still lists Nexus: it stays a
  known server with no extractor, so it is not logged as new. GD mirror's InsertUnit embed now
  gives no rows. Shared code stays: `lib/mmhub/publishedSources.js`, the bcdnt host route,
  `lib/media/mp4AudioProbe.js`, `lib/media/masterRow.js` (was `taggedHlsRow.js`).

## Atlantic and Silverline (2026-12-26)

Both resolve on the server and play direct on web and APK. Measured 2026-12-26 from the laptop
and VM1 (one request per step). Both are records only (`type: "json-source"`, no code file):
the engine is `providers/types/jsonSourceFlow.js` and its parts, the contract is in
`docs/provider-architecture.md` section 3. A new JSON site is a new record, through admin.

- **Atlantic** (record `atlantic`): `GET https://stream.hls.lol/mbox?tmdbId=&type=movie|tv
  [&seasonId=&episodeId=]` answers JSON `tracks[]`: one signed MP4 per audio language on
  `bcdnt.hakunaymatata.com` (the MovieBox CDN Nexus used). RRR 10 tracks (Telugu 1080p and 480p),
  D54 12, Dhootha S1E1 8. The API's CORS allows only atlantic.bz, so the browser cannot call it.
- Atlantic files: Range 206, ACAO `*`, **no Referer** (a Referer gives 429). Not bound to the IP.
  Links carry `t` = signing time and die about 3 h later; `lib/urlExpiry.js` reads bcdnt
  `t` + 2 h 55 min (the record's `source.expiry`, for its `hostRoutes` hosts), so caches drop
  them first.
- The "Original" track is tagged `und`. It is never called Telugu: the row has no language until
  ffprobe (`lib/media/languagesLater.js`) reads a real tag. Dubs take their language from the label.
- One head read (64 KB, Range) of the best Telugu file checks the runtime against TMDB
  (`runtimeVerdict`, 0.82 rule): a wrong film is `not_listed`, "our filter kept none of N",
  no breaker miss.
- **Silverline** (record `silverline`): `https://player.silverlinehub.org/?tmdb_id=<id>&_=<ts>`
  (`&type=series` for series). The Next.js RSC records hold `playback.hls` (film) or
  `initialData.data.seasons` (series) and the page's TMDB id (a different id is `notListed`).
- Silverline master on `media.silverlinehub.org`: ACAO `*`, no Referer, tagged audio groups
  (RRR `tel` default + `hin`, 720/480/360p; Dhootha S1E1 tam/tel/hin/kan/mal; D54 hin+tam only).
  Token `e` lasts about 6 h. The first page can carry an expired token (master 410): the provider
  reads the page once more, then stops.
- RRR on Silverline runs 179 min against TMDB 187 min (cause unknown). The 0.82 rule passes it; a
  600 s clip still fails. Do not tighten the rule without checking RRR.
- A 429 from either is a provider-wide throttle (`throttleScope: 'provider'`), not a breaker miss.

## Provider records (2026-12-25)

- `lib/providers/records.json` is the only list of providers. The server reads names, labels,
  groups, entry functions, routes, language, canary and heal flags from it through
  `lib/providers/records.js`. Do not write a provider list in server code again.
- On/off: a provider runs on the server only when its record `state` is `on` AND its
  `enable<Name>Provider` and `enabled` config flags are not false (`providers/registry.js`).
  The app still reads the old per-server `enabled` settings in `ResolveConfig.kt`: a gap.
- Run order is the old `providers/` file scan, by name (`records.serverOrder()`). Order can decide ties.
- Route measurements moved with the values: each host entry's `why`, and `limits.why`.
- Guards: `test/providerRecords.test.js` (each list equals `test/fixtures/provider-tables-before.json`),
  `test/providerRecordOff.test.js` (a record set `off` stops the provider on every server route),
  `test/sharedCodeNoServerNames.test.js` (shared code names no server outside its allow list).
- Accepted change: the MultiMovies canary name is `VidBolt` (was `Vidbolt`).
- Still code, by design: Castle gate, VidRock languages from Castle, demux, the linked-resolver
  host map, and labels a provider writes on its own rows. `OFFER_TO` in `lib/events/ingest.js`
  became the record setting `heal.titlePageOffers` (2026-12-29).

## One engine (2026-12-29, main f7a139e)

- Every server but NetMirror, Mapple and VaPlayer is a `json-source` record (12 of 15). The server
  and the app run them on the shared engine. The web's own host runs the same Node engine
  (`lib/web/ownStreams.js`, build switch `WEB_OWN_STREAMS`) for each record it can find with nothing lost. Details:
  `docs/provider-architecture.md` sections 3 and 10, `docs/provider-engine-spec.md`.
- Deleted: the old server copies (`providers/legacy/`), the `PROVIDER_ENGINE_LEGACY` switch, and the
  app's old resolvers (`CastleResolver.kt`, `HubcloudResolver.kt`, `MultiMoviesResolver.kt` and the rest).
- Config version 20 (`routes/resolve-config.json`, `web/public/resolve-config.json`,
  `ResolveConfig.kt` default, `records.json` `configVersion`).
- App: `engine/GoodHosts.kt` keeps the host that last gave rows over an app start. VidBolt walks its
  two addresses in turn (`hosts.walk`); one address's token is never sent to the other. A late file
  header re-plans the label (`lateHeaderMs`, app only). Both subtitle lists are joined, no duplicates.
- The stream stamp has a version (`lib/providers/contentVersion.js` `STAMP_VERSION`, now `v3:`). A
  format change alone keeps saved backup rows and their change times.
- Rollback: no per-server switch. Server: the previous release folder on the VM plus git. App: a new,
  higher version. Web: the previous build.
- Known gaps: the server has no late-header pass; ShowSST heal does not start when every address
  fails DNS; HubCloud starts no pause on a 429 from a moved address and ignores the admin time limit;
  VidBolt's healed player path is not used; the app sends no Vidrift page-change report; old
  per-server settings in `ResolveConfig.kt` still decide on or off; Mapple and VaPlayer use their own code.
