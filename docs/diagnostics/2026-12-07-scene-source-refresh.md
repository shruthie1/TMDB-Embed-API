# Scene source refresh — 7 December 2026

User clarified title as Scene. Chitram catalog search identifies Scene (2026), movie TMDB 1402181, IMDb tt38192494, original language Tamil.

## Live API evidence

Public website API `/api/streams/movie/1402181` returned 11 entries. Explicit `?refresh=1` returned 11 entries in 1.4 seconds: CastleTV 3, Vidrock 5, ShowsST 2, VIDOUT 1. MultiMovies was marked in providerErrors. This disproves a current all-provider-zero API answer for this title. Several rows list Telugu among their languages.

One returned Vidrock playlist was fetched with a 256 KiB read bound: HTTP 200 and an actual #EXTM3U prefix. This verifies playlist availability, not decoded playback or full movie duration.

## Device limit

OnePlus remained connected, Chitram PID 14095. Foreground UI at inspection was another app; no foreground switch or playback was forced. Retained app-specific Chitram logs did not contain the source refresh. Requested user open Scene and refresh once. No device-side root cause established; do not label this a cache/network/breaker bug without captured evidence.

Static trace: SourceRefresh.run refreshes on-device providers and separately asks the VM when vmUp permits; refresh chips reflect on-device answers and the VM callback. PlayerVm.finishRefresh preserves current playback and existing rows on an empty/failed refresh. Zero chips therefore cannot independently establish that existing playable rows are absent. Requires the exact device reproduction to distinguish a skipped VM, failed request, native-provider empty answer, or display issue.

No production code or app settings changed during this check. Local raw API responses remain private in temporary files and are not included here.

## Captured phone reproduction

Tapped the observed Refresh sources control on the OnePlus details screen. It displays Suriya 47 (2027), although search identifies the same TMDB ID as Scene (2026). The current public title-full endpoint also returns Suriya 47 (2027), so the mismatch is not proven to originate in phone caching.

App logs: refresh started for movie/1402181 with VM refresh enabled. VM returned 11 entries in 1589ms. ShowsST returned 2 native rows in 1312ms. Entire refresh completed in 6027ms with vm=11, device=2. These counts can overlap and are not a unique-source total.

Native failures: CastleTV and OneTouchTV did not find the supplied Suriya 47 name; NetMirror returned empty; Vidrift explicitly not-listed on both hosts; MultiMovies HTTP 403; Mapple access challenge; VaPlayer missing apiToken; VIDOUT timed out at its existing 6000ms deadline. No access controls were bypassed.

A genuine screenshot during refresh shows zero-count providers at the front of an ellipsized status message. The VM callback was withheld until all native providers completed, despite its earlier successful response. This explains misleading all-zero feedback in the captured attempt. It does not establish the cause of an earlier playback failure. User switched apps before the final screenshot; no further foreground changes were forced.

Local fix: SourceRefresh publishes VM progress immediately after its response, independently of native providers; RefreshModel displays positive counts before zero counts. All three consumers (phone details, TV details, player menu) share this model. No provider-selection or playback change. New regressions failed before the fix; all 17 RefreshSourcesTest cases pass after it, including cancellation followed by a successful refresh, offline recovery, cache retention, next refresh, and late Telugu results. Installed signed universal APK 1.2.77/code90 on OnePlus CPH2447 with the device-aware installer, preserving app data. Android package metadata confirms versionName=1.2.77 and versionCode=90. Release build and 19 installer/artwork Python checks passed. This change has not been committed/pushed or deployed to the web; playback after installation remains unverified.
