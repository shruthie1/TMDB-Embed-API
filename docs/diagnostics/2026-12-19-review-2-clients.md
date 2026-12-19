# Review 2: Android and web client changes, 2026-12-19

Read-only. Rung: static reading plus the unit suites below. No device, no browser, no VM, no upstream request. "Old VM" means server HEAD (`git show HEAD:...`), which the VM still runs.

## Test runs

| Suite | Command | Result |
|---|---|---|
| Android | `cd android && JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home ./gradlew :app:testDebugUnitTest`, then summed 91 `TEST-*.xml` | 976 tests, 0 failures, 0 errors, 9 skipped. BUILD SUCCESSFUL in 5m 50s |
| Named suites | same XML | ServerParity1219Test 15/0, VidriftBigbangApkTest 9/0, EventQueueTest 6/0, DeviceEventsTest 18/0, ServiceDownTest 3/0 |
| Web | `cd web && npx vitest run` (`"test": "vitest run"`) | 147 files, 1406 passed (last known 1405) |

## Findings, most severe first

### 1. HIGH, Telugu: old-VM fallback writes viewer refutations that strip the Telugu label

- Where: `android/.../data/EventQueue.kt:171-172` (`legacyBody`), fed by `player/PlayerVm.kt:1470-1482` and `:1787-1792`.
- Path: VM on old code, so `POST /api/events` gets 404 and `EventSender` posts each play to `/api/playback-report`. `legacyBody` sends `audioLang = wantLang` ("Telugu") and `langOk = false` when the heard list lacks Telugu.
- Old server: `langOk !== null` stores `source:'viewer', refuted:true` (HEAD `apiServer.js:383-387`). `resolveAudioEvidence` puts it in `refuted` (HEAD `utils/store.js:563`). `applyEvidence` then sets that track's `language` to null (HEAD `lib/media/mp4AudioProbe.js:136-138`). The Telugu row loses its tag for every viewer.
- Trigger: `heard` keeps only tracks with `group.isTrackSupported(i)` (`PlayerVm.kt:1788`). A Telugu EAC3/AC3 5.1 track on a TV without that decoder is not in `heard`, so `langOk` is false while the file has Telugu.
- Before today: 1.2.67 always sent `langOk: null` (HEAD `data/Api.kt` `reportBody`). The new server already ignores `langOk:false` (`lib/events/ingest.js:83-92`). Only the fallback carries the risk, and the VM runs old code now.
- Test gap: `DeviceEventsTest.kt:188` checks only `langOk: true`.
- Fix: in `legacyBody`, send `langOk` and `audioLang` only when `langOk == true`, otherwise null. Also build `heard` from every audio track, including unsupported ones, or set `langOk` null when any audio track was unsupported.

### 2. MEDIUM: event queue disk and JSON work on the main thread

- `EventQueue.add`, `size` and `peek` read the prefs string, parse up to 200 events and write them back on the caller's thread (`EventQueue.kt:44-75`).
- Main-thread callers:
  - `PlayerVm.report` (`:1474`).
  - `reportProvider` from `viewModelScope.launch` (`:755-758`), about one per device provider per Play.
  - `Api` `init { flushEvents("app start") }` (`Api.kt:633`), built in `App.onCreate` (`App.kt:72`). This is the first `events` SharedPreferences load, a disk read.
- One `queueEvent` does 3 full parses (`add`, `flushEvents` size, `flushAsync` size) plus 1 serialize.
- Fix: run `add` and the size check inside `EventSender.scope` (IO). Keep an in-memory count.

### 3. MEDIUM: fallback drops stall data on the old VM

- `legacyBody` (`EventQueue.kt:165-174`) does not map `stalls`, `stallMs` or `recoveries`. The old server reads `stallCount`, `stallMs` and `recoveryCount` (HEAD `apiServer.js` `clampPlaybackReport`), so it stores 0.
- 1.2.67 sent them.
- Fix: add `stallCount`, `stallMs` and `recoveryCount`.

### 4. MEDIUM: a DNS failure that is not NXDOMAIN is remembered as NXDOMAIN for 6 h

- `HostBook.isNoName` takes any `UnknownHostException` in the cause chain (`HostBook.kt:185`).
- `HedgedDns.unwrap` turns any non-UHE lookup failure into a UHE (`HedgedDns.kt:95`).
- Android also raises UHE for a temporary resolver failure (EAI_AGAIN).
- When a later host answers, every earlier no-name host gets `markNxdomain` (`HostBook.kt` heal Ok branch; `NetmirrorResolver.kt:268`). One DNS blip on the primary host skips it for 6 h.
- The `.ifEmpty { walk }` fallback prevents total loss.
- Fix: mark only on a real NXDOMAIN (UdpDns `rcode 3`, or "No address associated"), or require two walks in a row.

### 5. LOW-MEDIUM: network waste on other 4xx

- `EventSender.drain` `else` branch (`EventQueue.kt:238`) keeps the batch on 401, 403, 405 or 410.
- Each trigger resends up to 50 events: every event, every network change, VM back, app start. This lasts up to 7 days (`MAX_AGE_MS`).
- Fix: drop on any other 4xx, or set `retryAt` to a long back-off.

### 6. LOW: TV focus on the SERVICE_DOWN card

- `LoadingModel` SERVICE_DOWN sets `showTryAgain = true` while the search runs. `PlayerScreen.kt:499` then shows "Try again", against its own rule "No Try again while anything is loading" (`:445`).
- A TV viewer who moves focus to it loses focus when the probe passes or rows land and the button goes. Focus is re-requested only when `failed` changes (`:458`).
- Unverified on a device.
- Fix: re-request `detailsFocus` when the phase leaves SERVICE_DOWN.

### 7. LOW: config refresh once a minute when the config came from the remote copy

- `web/public/resolve-config.json` has no `revision` (grep count 0). `cfgRev` is then null, and each successful batch calls `askRefresh` (60 s gap, `EventQueue.kt:275-281`).
- The cost is bounded: one resolve-config GET per minute at most.

## Checked, no bug found

- Privacy: no device id. `dev` is `tv` or `mobile`. `identity` is host plus path with no query (`DeviceEvents.identity`). `heal` sends the origin only. The legacy body no longer sends `mediaUrl`.
- `reason` and `note` can carry exception text. The server replaces URLs with `<url>`, per the contract.
- Contract: provider names are lower-cased and all are in the registry (`listProviders`: castletv, mapple, multimovies, netmirror, onetouchtv, showsst, vaplayer, vidrift, hubcloud, insertunit, vidout). Batch is at most 50 events and 32768 bytes. Status handling matches `docs/api/events.md`.
- Health probe loops: the APK stops on list ready, Failed (45 s cap in the VM), probe pass or new play (`PlayerVm.kt:1728-1742`). The web stops on settle, abort or unmount (`web/lib/backend.js` `stopProbe`).
- Codec rule: `anyVariantPlays` ignores audio codecs because `familyOf` returns null for them.
- The web `Copy` import exists (`Player.jsx:22`).
- Carried from the compat report: a 500 from new `/api/health` (untracked `lib/selfheal/ledger.js`) shows "service down" on both clients. Deploy the untracked files.

## Not verified

- Device behaviour: jank size, TV focus, Android EAI_AGAIN mapping.
- Real EAC3 decoder spread on viewers' TVs (finding 1 trigger rate).
- MultiMovies and HubCloud resolver logic beyond the coroutine and scope scan.
