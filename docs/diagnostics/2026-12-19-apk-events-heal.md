# APK events and backend healing: audit, 19 December 2026

Read-only audit. No code, VM or git changes. Evidence rung: static reading, plus one GET of prod `/api/health` at 2026-12-19T08:04:00Z. Nothing here is verified on a device.

## Verdict

The APK sends one event type, `POST /api/playback-report`, fire-and-forget, with no queue. A failed send is dropped. Most of what the device learns (provider outcomes, breaker trips, discovered audio, missing Telugu, host heals) stays in logcat or device memory. The server stores playback reports in SQLite and uses them for ranking and cache eviction, but the APK leaves out the fields that feed audio evidence. Heals reach the APK only by its existing pull of `/api/resolve-config`, which carries no content revision.

## 1. What exists now

### APK to backend calls (`android/app/src/main/java/com/chitram/app/data/Api.kt`)

| Call | Where | Kind |
|---|---|---|
| Catalog GETs: rows, search, title, similar, person, discover, season | Api.kt:327-364 | read |
| `GET /api/streams/...` (and `refresh=1`) | Api.kt:457-490 | read |
| `GET /api/status` (VM liveness) | Api.kt:561 | read |
| `POST /hybrid/pair` | Api.kt:397-400 | action |
| `POST /api/playback-report` | Api.kt:376-389 | the only event |
| `GET /api/resolve-config` | resolve/ResolveConfig.kt:464-490 | config pull |

`reportPlayback` (Api.kt:376-389): enqueued on a 5 s client (Api.kt:217, 366-369). `onFailure` logs `[report] dropped` and discards the event (Api.kt:381-383). No retry, no disk queue.

`reportBody` (Api.kt:219-228) hard-codes `mediaIdentity: null`, `langOk: null`, `connection: null`.

Caller: `PlayerVm.report()` (player/PlayerVm.kt:1390-1401), 6 call sites (1179, 1199, 1224, 1333, 1374, 1384). Findings:
- A success is reported only at PlayerVm.kt:1374, when the runtime verdict is OK. `PlayPolicy.runtimeVerdict` (player/PlayPolicy.kt:23-26) returns UNKNOWN when TMDB has no runtime. Those plays never report success.
- `audioLang = ctxLang` (PlayerVm.kt:1397): the language asked for, not the language heard.
- `stallCount`, `stallMs`, `recoveryCount` are never set (`rg -n "stallCount|recoveryCount" player/PlayerVm.kt` returns 0 lines), so they are always 0.

### On-device results that are NOT reported

| Signal | Where | Kept |
|---|---|---|
| Per-provider outcome (failed, network, skipped, note) | resolve/OnDevice.kt:416-424, 756-800 | logcat, Check row |
| Breaker trips | OnDevice.kt:82-83, 788-800 | memory only |
| Mapple host heal | resolve/HostBook.kt:12-30, MappleResolver.kt:150 | SharedPreferences |
| Mapple front book | resolve/FrontBook.kt:25 | SharedPreferences |
| Vidrift healed host | resolve/VidriftResolver.kt:186-192 | memory, TTL |
| Audio languages read from tracks or PMT | PlayerVm.kt:1607-1635 (`discoveredAudio`) | memory |
| "Telugu audio missing" failover | PlayerVm.kt:1617-1618, 1635 | logcat |
| Refresh answers per provider | resolve/SourceRefresh.kt, player/RefreshModel.kt:44 | UI chips |
| Shared Telugu master warning | PlayerVm.kt:1603, data/Ranking.kt | logcat |
| FailPolicy actions | player/FailPolicy.kt:21 | none |

Scheduling: no WorkManager, JobScheduler or AlarmManager (`rg -ln "WorkManager|JobScheduler|AlarmManager|CoroutineWorker" app/src` returns 0 files; build.gradle.kts:82-104 has no `work-runtime`). Device storage is `PrefsKeyValue` over SharedPreferences (data/Store.kt:16).

### Server side

- `POST /api/playback-report` (apiServer.js:366-389). Unauthenticated, no rate limit (the only limiter is on the proxy routes, apiServer.js:47-50). Body clamp at apiServer.js:322-358 lowercases provider and derives `mediaIdentity` from `mediaUrl`.
- Writes: `store.recordPlayback` (utils/store.js:432-454) into `source_stats` (store.js:45-66). `putAudioEvidence` runs only when `langOk` is a boolean (apiServer.js:375), which the APK never sends.
- On failure: `evictReportedRow` (apiServer.js:669-676) drops cached rows and memo, and `lastKnownGood.evictReported` (lib/mmhub/lastKnownGood.js:122).
- Consumer: `playStatsByProvider` feeds MultiMovies ranking (lib/mmhub/ranking.js:22).
- No other event or telemetry endpoint exists. Route list: `rg -n "app\.(get|post|put|delete|use)\(" apiServer.js routes/*.js`.

### Where heal data lives

- SQLite `data/` (utils/store.js): `source_stats`, `audio_evidence`, `provider_health`, `provider_canary` (heal_how, heal_at, telugu_ok), `last_known_good`, `provider_heal_state` (heal snapshot and cloud outbox).
- Breaker logic: `recordProviderOutcome` (lib/runtime/metrics.js:96).
- Config layers: built-in `routes/resolve-config.json` (version 7, ttlSec 300) < remote < Supabase < verified heals (lib/selfheal/config.js:1-17). Served by `GET /api/resolve-config` (routes/resolveConfig.js:23-35, Cache-Control 300 s).
- Supabase: `chitram_provider_config` (+ history) and `chitram_provider_runtime` (migrations/20261207_*.sql). Sync in lib/selfheal/cloudConfig.js:85-110, polled every 60 s.
- The APK pulls config on use when the TTL has passed (OnDevice.kt:138, ResolveConfig.kt:464-490). `version` is the schema version. No content revision or ETag reaches the APK.

## 2. Gaps

1. **Events lost.** Any send failure drops the event (Api.kt:381-383). Offline plays, VM-down periods and app kills lose all reports.
2. **No queue, no batching.** One HTTP call per event.
3. **Telugu evidence never reaches the server from the APK.** `langOk` and `mediaIdentity` are null, `audioLang` is the request. The `audio_evidence` viewer path (apiServer.js:375-379) never fires for APK plays. This conflicts with the Telugu-first requirement.
4. **Success under-reported.** Only runtime-verified plays count as success. Failures are reported more often than successes, which biases `source_stats`.
5. **Device provider outcomes and heals are invisible.** The server cannot learn that NetMirror throttles a home IP, that a Mapple host moved, or that a provider fails only on devices.
6. **No auth, no rate limit, no dedupe** on `/api/playback-report`. One client can inflate `play_fails` and evict good rows for any title (apiServer.js:380). `express.json()` default 100 KB is the only size limit (apiServer.js:90).
7. **Provider names differ.** Prod `/api/health` `multimovies.servers` keys at 08:04Z: `Vidbolt, Vidrift, VIDOUT, HubCloud, gd mirror, cineverse, nexus, Cineverse, GD mirror, Nexus` (3 pairs). Cause: `state.server()` keys by raw string (lib/mmhub/state.js:48-54). `hub.js:45` passes the site label ("GD mirror"). The canary passes `displayName`, which strips anchors from `^gd mirror$` (lib/mmhub/canary.js:196-199). `identity.js:2` and `ProviderFamilies.kt:5` say "VidBolt", the canary says "Vidbolt". Playback reports are safe: the clamp lowercases provider.
8. **Heals not pushed.** The APK sees a heal only at its next TTL pull (up to 300 s, plus 300 s HTTP cache). It cannot tell if its copy is current.
9. **Config versioning.** Supabase has `revision`. `/api/resolve-config` does not serve it. The APK cannot report which revision it resolved with, so a failure cannot be tied to stale config.

## 3. Recommended design (ranked: impact first, then effort)

| # | Change | Impact | Effort | Extend |
|---|---|---|---|---|
| 1 | Send real audio evidence: `mediaIdentity` from the source, `audioLang` from `discoveredAudio`, `langOk` false on "audio missing" and true when the wanted language is in the tracks | High (Telugu) | S | PlayerVm.kt:1390, Api.kt:219 |
| 2 | Report success at first frame plus N seconds when runtime is UNKNOWN; set stall fields | High | S | PlayerVm.kt:1374 |
| 3 | Disk queue on device: append events to a capped JSON list in `PrefsKeyValue` (max 200, drop oldest). Flush on app start, on `NetworkWatch` online, after each play, when `vmUp()` | High | M | Store.kt, data/NetworkWatch.kt, Api.kt |
| 4 | `POST /api/events` batch endpoint (max 50 events, 32 KB). Per-IP limit via `createRateLimit` (lib/runtime/rateLimit.js), dedupe by event `id` in a new `event_seen` table (7-day prune). Map `play` events to the existing `recordPlayback` and `putAudioEvidence` | High | M | apiServer.js, utils/store.js (new additive migration) |
| 5 | Normalise server labels: key `state.server()` by `lc(name)`, keep a display label | Medium | S | lib/mmhub/state.js:49 |
| 6 | Serve `revision` in `/api/resolve-config` and accept `If-None-Match`; the APK sends `cfgRev` with each event; the flush response returns `{cfgRev}` so the APK refreshes config at once when it is behind | Medium | S | lib/selfheal/config.js:248, routes/resolveConfig.js, ResolveConfig.kt |
| 7 | `provider` events fold into a separate device dimension of provider health (`recordProviderOutcome` with `countsTowardBreaker=false`), so device evidence ranks but never trips the server breaker | Medium | M | lib/runtime/metrics.js:96 |
| 8 | `heal` events (Mapple host, Vidrift host) are hints only: they queue a server proof run (lib/selfheal/proof.js titleProof) and are adopted only after it passes. Mapple stays device-only per owner rule | Medium | M | lib/selfheal |

Event schema v1 (one envelope, three kinds):

```json
{"v":1,"app":"1.2.xx","dev":"tv|mobile","cfgRev":12,"events":[
 {"id":"<uuid>","at":1734595200000,"kind":"play","t":"movie","tmdb":579974,"s":0,"e":0,
  "provider":"multimovies","identity":"<host+path hash>","ok":false,"reason":"runtime mismatch",
  "startupMs":2100,"stalls":0,"wantLang":"te","heardLangs":["te","hi"],"langOk":true},
 {"id":"...","kind":"provider","provider":"netmirror","outcome":"error|empty|skipped|ok",
  "ms":6000,"rows":0,"note":"throttled","tmdb":579974},
 {"id":"...","kind":"heal","provider":"vidrift","field":"host","value":"https://...","proofTitle":579974}]}
```

Privacy: no device ID, account, IP storage, or full stream URL. Send the identity hash in place of `mediaUrl`, because signed URLs carry tokens. The random event `id` is per event, not per install.

Abuse guard: the APK cannot hold a secret. Rely on the per-IP limit, strict clamps, dedupe, and a rule that one IP's failures for a title count once per hour toward eviction.

## Not verified

- Prod volume of `[learn] playback-report` lines: VM logs not read (no VM access in scope).
- Whether `mediaIdentityOf` unwraps the proxied `DirectRoute.proxyOf(s).url` the APK sends.
- Device behaviour of every path above: no device, no build.
