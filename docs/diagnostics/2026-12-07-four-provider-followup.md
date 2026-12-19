# Four-provider follow-up — 7 December 2026

## Live evidence for Hanuman Ansh (TMDB 1709391 / IMDb tt39390582)

- OneTouchTV: public provider API returned one entry in 1.54 seconds; the actual Kotlin resolver running on the laptop returned one entry in 1543ms. The returned media playlist answered HTTP200 with #EXTM3U in a bounded 256KiB read. This is not proof of decoded TV playback, full duration or recovery from every timeout. No persistent timeout reproduced; no timeout inflation added.
- ShowsST: native laptop resolver returned zero entries in 1727ms. Direct API with the app's existing headers returned HTTP200/source:null for the failing title and control RRR (579974). This cannot distinguish catalog absence from an upstream network/IP gate. The q.vidgold.vip and m.vidgold.vip certificates begin 27 November 2026; the Fire TV clock at 21 November makes those certificates not-yet-valid independently of the current null responses.
- VaPlayer: native laptop resolver reached the player page but threw missing-token at HTTP200 in 2215ms. Actual page inspection found the visible heading “Our service is under maintenance”, no apiToken and no CONFIG. The page advertises third-party iframe players; these are not VaPlayer direct streams and are not relabelled or added as a VaPlayer fix. Its nextgencloudfabric.com certificate begins 30 November, so the TV clock also prevents reaching this maintenance notice over TLS. The wrapper certificate itself begins 1 November.
- MultiMovies (initial observation; superseded by the [holistic follow-up](2026-12-07-multimovies-holistic.md)): both API and actual Kotlin resolver reported HTTP403 from VidBolt. The public MultiMovies homepage is reachable, and its published scraper still names multimovies.wtf and vidbolt.xyz; no verified replacement discovered. No host rotation or challenge bypass for a 403. No claim of repaired availability.

## Local fix and propagation audit

The actual VaPlayer maintenance page was misrepresented as token/schema drift. API token extraction and Kotlin resolution now detect its visible maintenance heading only when no valid token exists. API throws UPSTREAM_MAINTENANCE/status503; the existing registry classifier recognizes down/5xx and declines rediscovery. Kotlin throws StepException(vaplayer,503) with the maintenance reason; existing error handling retains failure semantics instead of caching a title-empty success. Browser callers receive the provider error through the existing API path. Rate limits retain their original handling. Valid regex/CONFIG tokens still proceed, even if a page also contains a maintenance notice. Comments, CSS and script strings do not count as visible notices.

API and native regressions failed before the change, then passed. Recovery tests exercise the next request after a maintenance page, including the same native resolver instance. No token, API, wasm or media request starts after the maintenance rejection; an ordinary subsequent page proceeds. Native metadata/host caches do not gain an empty title answer from the exception.

Shared refresh regression fixture corrected: in production, native origins and VM origins are distinct. The old fixture put both on one MockWebServer and one OkHttp dispatcher; intentionally blocked native calls could occupy every per-host slot and queue the VM request behind their own latch. VM and native fixture dispatchers are now independent, with explicit cleanup. Production request scheduling is unchanged.

Added opt-in ProviderPlaybackLiveProbeTest: one chosen provider, bounded duration, source counts or stage/status only, no credentials or signed URLs, client cleanup. Disabled unless CHITRAM_LIVE_PROVIDER chooses one supported provider. Live diagnostic test completion is not counted as proof a provider works.

## Verification and delivery

A live run of the updated Kotlin resolver against the actual maintenance page now reports StepException at step=vaplayer/status=503. This verifies the corrected classification on real upstream data, not restored availability.

139 API tests passed. 90 selected native regression tests passed, covering VaPlayer config/maintenance, ShowsST config and routes, OneTouchTV, MultiMovies, refresh progress, cancellation and the next refresh. JS syntax and whitespace checks passed. Evidence is under /private/tmp/chitram-four-providers-*.log and /private/tmp/chitram-native-result-*.txt; raw player HTML remains private temporary data and is not exported.

Changes are local and have not been committed, pushed, deployed or installed. The currently installed release remains 1.2.77/code90. Fire TV became unreachable at its previous IP during investigation, blocking final on-device verification. Clock synchronization and on-device playback remain unresolved.
