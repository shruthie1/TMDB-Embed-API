# Device events: small gaps closed, 19 December 2026

Evidence rung: unit tests (node, vitest, gradle). Nothing is deployed. Nothing is verified on a device or the VM.

## 1. `appVersion` and `resolvePath` (events v1, optional)

- `appVersion`: on every event. The app version that recorded it. A queued event can outlive an upgrade, so it can differ from the envelope `app` (the sender). Server rule: 1 to 24 chars of `A-Z a-z 0-9 . _ + -`, starting with a letter or digit (`lib/events/schema.js` `APP_VERSION_RE`).
- `resolvePath`: on `play` only. `device` (on-device resolver row, `Source.onDevice != null`) or `server` (`/api/streams` row).
- Old APKs omit both. A bad value becomes null. The event is never rejected for them.
- Not stored. There is no raw events table: events fold into `source_stats`, `audio_evidence`, `device_provider_stats` and `device_heal_hint`. So no migration. Both go to the batch log line: `[events] batch ... path=device:1,server:1,-:1 appv=1.2.79:2,-:1`.
- APK: `Api.queueEvent` stamps every event with `BuildConfig.VERSION_NAME` (`DeviceEvents.stamp`, keeps an existing value). `PlayerVm.report` sets `resolvePath` from `s.onDevice`.
- No language field changed. `heardLangs` stays unstored. `langOk:false` still clears nothing.

## 2. `docs/api/events.md`

Both fields documented. Added a per-event `rejected[].error` table. `unknown_provider`: a `provider` or `heal` event whose provider is not in `providers/registry.js` and is not `vidbolt` (`lib/events/ingest.js` `registryProvider`). Never returned for `play`. `store_failed` is listed too.

## 3. `/api/events` rewrite

Already present in `web/next.config.mjs` (commit a0450ab) and tested in `web/test/playbackSink.test.js`. No change. The web player does not post `/api/events`: it posts `/api/playback-report` (`web/lib/api.js:305`). No web sender added.

## 4. `revision` in `web/public/resolve-config.json`

- Reader: the APK, not the web player. `ResolveConfigStore.REMOTE_PATH = "/resolve-config.json"` is the fallback when the VM fetch fails or the VM breaker is open. `App.kt:75` reads `revision` from the stored body as `cfgRev`. Before this change a device on that copy sent no `cfgRev`.
- Producer: none. No script copies `routes/resolve-config.json` to `web/public`. The two files were byte-identical, hand-synced.
- Added `"revision": "0837f6ceaf12c152"`, computed by `routes/resolveConfig.js` `revisionOf` (same hash as the route; it ignores `revision`). Regenerate after any edit:

  `node -e "const f='web/public/resolve-config.json',fs=require('fs'),{revisionOf}=require('./routes/resolveConfig');const d=JSON.parse(fs.readFileSync(f,'utf8'));d.revision=revisionOf(d);fs.writeFileSync(f,JSON.stringify(d,null,2)+'\n')"`

- `test/resolveConfig.test.js` fails when the stored revision does not match the content.
- The VM revision covers remote, heals and the serve-time `tmdb` block, so it differs from the static one. A device on the static copy still gets a refresh prompt from the flush response, as before.

## Tests

| Suite | Result |
|---|---|
| `node --test test/*.test.js` | 1343 tests, 1343 pass |
| `cd web && npx vitest run` | 154 files, 1436 tests pass |
| `./gradlew :app:testDebugUnitTest --rerun` | BUILD SUCCESSFUL, 99 result files, 1032 tests, 0 failures, 9 skipped |

New: `test/eventsAppVersionPath.test.js` (4), one test in `test/resolveConfig.test.js`, `android/.../EventsAppVersionPathTest.kt` (3).
