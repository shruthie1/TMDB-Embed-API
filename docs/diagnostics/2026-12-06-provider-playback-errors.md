# Hanuman Ansh provider playback investigation — 6 December 2026

## Observed device and title
OnePlus CPH2447, Android API 36, Chitram 1.2.75/code88. Hanuman Ansh, movie TMDB 1709391, expected runtime 150 minutes (confirmed through the existing TMDB helper). No APK was installed during reproduction. Phone app data and credentials were preserved.

## Actual findings
- NetMirror: a live native-resolver test returned one source, three video qualities and five audio tracks including Telugu. Video and Telugu audio playlists and bounded first-segment reads succeeded. ffprobe identified H.264 1920x1080 and AAC 48kHz stereo. The actual phone rendered its first frame in 11,180ms total / 10,874ms since player attachment. This proves the captured attempt works; the earlier failure is not present in retained logs and its cause is unconfirmed.
- Vidrock: reproduced on the same phone by selecting its source for this title. At 23:30:28 the player logged a landed switch in 2,167ms, followed by runtime mismatch (20m vs 150m) and automatic fallback to NetMirror. A separate read of the returned playlist found 330 segments, total duration 1,200.2 seconds and EXT-X-ENDLIST. Thus it is completed shortened content, not a decoder failure or rolling-window duration estimate. The runtime guard remains enabled.
- Vidrift: both pages explicitly returned orionStreams:null. The API already treats this as not-listed. The APK incorrectly represented it as a held-back/error-like result. Mixed empty/transport failures and actual all-host failures remain distinct.
- Vidout: phone catalog request hit its existing 6,000ms deadline. The same public title catalog subsequently answered HTTP 200 in 406ms (known-title control: 386ms). Exact cause of the earlier timeout is not proven; no arbitrary timeout increase or retry loop was added.
- Phone main/system log rings are 256KiB. Detailed old app failures were no longer present in the retained dump. Live ADB capture obtained the Vidrock error. Unrelated OS/other-app crashes were excluded from findings.

## Fixes and branch review
- Vidrock resolution now checks duration already present in completed movie media playlists against shared runtime policy. Runtime metadata is shared once per resolve across servers. Known-short rows are dropped before listing and all-known-invalid answers are not-listed rather than a provider outage. Unknown runtime, master-only duration, live windows and TV episodes retain existing playback validation. Partial transport errors keep their incomplete-answer marker. No extra CDN probe is added.
- Last-known-good verification now retains finite duration metadata from its existing playlist read. Known-short cached movie rows are evicted so fallback cannot resurrect them. Unknown metadata stays available. Verifier invalidation is per URL and stale in-flight results cannot refill the cache after invalidation.
- APK runtime mismatch now evicts kept playback rows/playlists before failover or the final failed report. Existing API failure-report invalidation and web recoverBySwitching already clear their cached sources.
- APK Vidrift now returns a clean empty list when every contacted host explicitly reports the title absent. Mixed failures remain retryable skips, genuine host errors remain failures, and a subsequent newly available title still resolves. Native and API logs distinguish not-listed from failed.

## Verification
Regression tests failed before fixes. Final selected API suites: 163 passed, 0 failed. APK resolver/cache/runtime suites: 104 passed, 0 failed. Web failure/warm-source/provider suites: 33 passed, 0 failed. Signed APK 1.2.76/code89 built successfully, including installer/artwork checks. Diff whitespace checks passed.

## Delivery state and limits

Installed signed APK **1.2.76 / code89** on OnePlus CPH2447 on 7 December 2026; confirmed through Android package metadata. App data and credentials preserved.

Deployed only the four reviewed backend files (`providers/vidrock.js`, `providers/vidrift.js`, `lib/media/segmentVerify.js`, `lib/mmhub/lastKnownGood.js`). Deployment verified hashes and API health. Only `tmdb-embed-api` restarted (restart count 33 → 34); fingerprints of the other 19 PM2 processes were unchanged. Rollback originals: `/root/tmdb-embed-api-backups/chitram-providers-20261207-183758/original`.

Public API health and website API status returned HTTP 200 after deployment. Live website API request `/api/streams/vidrock/movie/1709391` returned count 0, streams 0 (provider timing 866ms), compared with two streams before the fix. The shortened source is no longer offered by that API request. Website UI source was not modified.

The earlier NetMirror failure remains unproven. This investigation does not establish every provider/title works, or prove post-install playback on every device. Raw captures remain in private local temporary files; this note contains no tokens, pairing codes or signed stream URLs.

Backend patch artifact: `/private/tmp/chitram-provider-fixes-20261206.tar.gz` (four selected JS files; no environment/configuration secrets). Deployment result: `/private/tmp/chitram-provider-deployment-result.log`.
