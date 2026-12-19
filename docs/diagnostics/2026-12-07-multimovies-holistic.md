# MultiMovies holistic recovery — 7 December 2026

> Superseded persistence/release status: the [Supabase follow-up](2026-12-07-supabase-provider-config.md) deploys these changes, persists verified findings centrally, and changes config TTL to five minutes. The implementation below describes the earlier local checkpoint.

## Root causes and implementation

1. **Catalog origin:** the configured `.courses` search responds301; Chitram's manual-redirect reader treats that as failure. A separate redirect-following diagnostic client masked this. API and web configuration now use `https://m1.multimovies.bar`, the destination actually published by `https://multimovies.wtf/`.
2. **Future moves:** explicitly approved by the owner in this chat. Only after a real catalog failure, read actual anchor links on that fixed publisher, try one different public HTTPS MultiMovies origin, and require normal exact title-ID proof before accepting a six-hour in-memory lease. No arbitrary Location adoption, periodic GitHub tracking, persistent settings rewrite, or broad domain guessing. Publisher redirects fail closed. Wrong titles, empty/ambiguous results, aborts and late stale responses do not adopt an address. Leases are capped at16.
3. **VidBolt protocol:** the public iframe HTML issues a fresh `__vbTok`; the published player sends `X-VB-Token` plus normal iframe/fetch request context to its resolve endpoint. The API resolver, native resolver, and self-heal validator now share that protocol. Tokens exist only for that resolve, never in persistent caches/config or media/CDN headers. Token-bearing requests do not follow redirects. Fresh tokens are fetched even when server IDs are cached. The API's settle timer also now uses an explicit expiry flag, preventing an early timer tick from waiting until the hard deadline.
4. **GD mirror:** recognize both catalog-approved old and current hosts, including `streams.theneozen.com`. Normalize the page's scheme-less public API/player origins to HTTPS. Preserve working child services when another fails, audio metadata and required media headers. Invalid origins or copied scripts on unapproved hosts cannot activate directory discovery.
5. **HubCloud:** new backend and native adapters for the observed HDPlay4u movie/episode paths. Parse bounded public JSON and the page-published `pa!~` encoding/key without executing remote JS. Exact title/episode identity, configured-origin page boundaries, public-address DNS checks, bounded redirects/body/budget and per-origin429 cooldowns apply. Partial verified results survive the resolver's own deadline; owner cancellation propagates. Missing native IMDb metadata is a self-imposed skip rather than a negative title answer.
6. **Metadata:** retain HLS rendition names, groups, URI, channels, languages and measured video width/height through backend schema and native Source conversion/serialization. Telugu comes from actual track tags. Stereo and5.1 renditions remain distinct. Existing canonical quality policy remains authoritative; dimensions are not relabelled from advertising text.

## Producer / consumer / recovery audit

| Value/state | Producers and consumers checked | Branch evidence |
| --- | --- | --- |
| Catalog address | Official publisher, `siteDiscovery`, `page.read`, shared `titlePage`, both resolve-config JSON files | Published move, removed search404/410, wrong ID, unlinked text/scripts, abort then next success, expiry, inflight reset; `mmSiteDiscovery.test.js` and catalog suites |
| Fresh VidBolt token | Public embed, Node and Kotlin resolve paths, healer validation/path probes | Rotation, blocked embed then next resolve, stale generation, cancellation, redirect isolation and no CDN token; bootstrap/transport tests |
| Transport policy | VidBolt and Vidrift healer wrappers, shared catalog reader | Caller manual redirect and abort preserved; successful next request tested in `mmHealTransport.test.js` |
| GD directory entries | Approved catalog map, directory parser, linked resolver, child adapters, row serialization | Current scheme-less origins, invalid-origin0calls, fallback partial, cancellation then next invocation; `mmMirrorProtocol.test.js` |
| HubCloud rows | Registry, catalog mapping, backend adapter, family/ranking/canary label, API serialization, web consumer; Android config/fingerprint/enable/resolveOne/resolveAll/refresh/failure policy/family | Disabled0calls then recovery, base change, quota next attempt, runtime mismatch, deadline partial, external cancellation, movie/episode identity and config invalidation; HubCloud tests |
| Audio/levels | HLS parser, tagged rows, stream schema, native RawAudio/Level/Source, ranking and web audio choices | Channel variants, measured dimensions, serialized native/API parity and family/config; `streamSchema`, `HubSourceParityTest`, web track tests |

API-only linked adapters (GD mirror, Cineverse, Nexus) remain API-backed in the APK. VidBolt, Vidrift, Insertunit, VIDOUT and HubCloud have native paths. A reachable/up-to-date API is therefore still needed for those API-only adapters. Native and web configuration use the same current approved values; this is not a claim that the entire catalog scraper runs on the phone.

## Actual public-response evidence

These are resolver/master-playlist checks, not proof of playback on every device. Signed media URLs and response bodies are deliberately omitted.

| Server | Observed result for Hanuman Ansh1709391 unless stated |
| --- | --- |
| VidBolt | Actual Node resolver2rows; actual Kotlin resolver3rows in~2.9s. Public browser demo separately reached readyState4 without a playback error. |
| GD mirror |5real rows in~16.2s, partial because one or more child services failed. One1080p source has12tracks across6languages including Telugu. |
| Cineverse |1Hindi1080p row in~11.7s. No speculative protocol change needed. |
| HubCloud | Backend movie1row/~4.3s,12stereo/5.1 tracks across6languages including Telugu,3measured rungs. The Boys76479 S1E1 also1row/~5s,6languages and2rungs. Actual final native live test also returned1movie row with12tracks and1episode row with6tracks (Telugu present in both), all measured dimensions preserved;8.5s combined test duration. |
| VIDOUT | Existing live API returned1row/720p in~0.95s. Variant playlist200 with892segments/148.6min. No declared audio rendition language; none invented. |
| Nexus |HTTP429. Stopped rather than repeatedly probing or treating quota as title absence. No authentication/challenge bypass. |
| Vidrift | Catalog entry recognized; not separately replayed in this follow-up. Existing resolver/healer regression suite covered. |

Local evidence logs: `/private/tmp/chitram-mm-api-all.log`, `chitram-mm-web-parity.log`, `chitram-mm-release-178.log`, `chitram-multimovies-bootstrap-live-api.log`, `chitram-vb-bootstrap-live-native.log`, `chitram-gdmirror-after-live.log`, `chitram-hubcloud-live-resolver-reviewed.log`.

## Verification and release state

- Full API suite:1090tests pass,0failures.
- Focused web backend/audio/provider-choice suite:55tests pass.
- Full native release gate:887tests,878passed,9explicit skips,0failures/errors. HubCloud deterministic15, metadata/config parity3, VidBolt bootstrap4 all pass. The separate opt-in live HubCloud movie/episode test passed after the release gate.
- Installer/artwork Python checks:19passed. Signed release build succeeded in3minutes. APK1.2.78/code91: `/Users/SaiKumar.Shetty/Documents/Projects/local/chitram-android/Chitram-1.2.78.apk`.
- Live native evidence: `/private/tmp/chitram-hubcloud-native-final-live.log`; sanitized row/track/dimension output in the matching Gradle XML. The filtered live run replaces Gradle's prior full-suite XML; full counts were saved to `/private/tmp/chitram-mm-full-native-counts.txt`.
- `git diff --check` clean at review.
- No deployment, installation, commit or push in this follow-up. Devices currently absent from ADB.
- Physical Fire TV playback is unverified. Its earlier clock was21November while current date is7December; certificate timestamp failures are a separate unresolved device condition. Do not disable TLS validation or claim these provider fixes correct the clock.
