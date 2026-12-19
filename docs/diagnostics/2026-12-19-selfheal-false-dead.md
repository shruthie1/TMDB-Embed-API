# Self-heal: stop marking live providers dead (2026-12-19)

Six providers looked dead today while the upstream still served media. Each case
below names the mechanism that now catches it and the test that proves it.
Server tests: `test/selfhealFalseDead.test.js`, `test/selfhealFalseDeadMm.test.js`.
APK tests: `SelfhealDropAccountApkTest.kt`, `SelfhealSegmentTimeoutTest.kt`.
Web test: `web/test/adminProviderSelfheal.test.jsx`.

| # | Case | Mechanism | Test |
|---|---|---|---|
| 1 | VidBolt (multimovies): upstream gave 12 MP4 + vega HLS. We kept only the "dracula" row, its segments 403, and called it dead. | Drop account (`lib/selfheal/dropAccount.js`): found vs kept, a reason per drop. State `dropped-all` when the upstream listed rows and our filter kept nothing usable. It skips the breaker, the empty cache and drift (`providers/registry.js`, `apiServer.js`). The canary reads media bytes per variant and reports `dropped-all`, not a failed heal. A file host that 429s with Referer and 206s without learns the no-referer profile per host. | A1, A3, A4, MM-A, MM-C, D2; APK `multimoviesCountsUnsupportedKindsAndUnreadableMasters` |
| 2 | ShowsSt: 200 with `source:null` on the old route; the site moved to s1 to s4. Reported "upstream-empty". | Sources `s4, s1, s3, s2, default`, with `&vh=1` on s2 and s3. The order is learned in SQLite (`selfheal_variant`): a working source is promoted, a source that fails 3 times is demoted and re-probed once per 6 h. Canary explore asks every source once and flags `variant-missed`. | B1, B2, B3, B4, B5, D3; APK `showsstAsksS3AndS2WithVhAndCountsHevc` |
| 3 | Server byteCheck wrote `timeout` over the provider's own 403. | Fixed before this work. Added: `segmentVerdict` (`lib/selfheal/classify.js`): 403/404/410 on a segment is refused, a timeout or network error is slow, never refused. Slow is a wait route: no heal. | C2, D5 |
| 4 | Nexus: Cloudflare 1027 (daily quota until 00:00 UTC) read as a 900 s rate limit. | `isDailyQuota` scans 64 KB of the body (was 4 KB). `quotaError` waits until the next 00:00 UTC; Retry-After still wins. | C1, C3, `mmUpstreamFailure` "Retry-After handles..." |
| 5 | A stale saved stream list from an older app hid new flags. | Fixed before this work (app build stamp on kept answers). | APK `SegmentRefusedFastTest.keptAnswerWithoutAnAppStampIsNotServed` |
| 6 | OneTouchTV: uncached segments take about 30 s; a 20 s cut-off called it dead. | `segmentTimeoutMs` per provider in `lib/routing/providerRoutes.js` (onetouchtv 35000, clamp 5 to 120 s), in the generated JSON and the served `routes`. The APK reads it in `RouteTable`, sets the player read timeout and the no-frame limit. No sign of life is still dead at 8 s. | E1; APK `SelfhealSegmentTimeoutTest` (4 tests) |

## Budgets

- Canary media reads: `CANARY_BYTES_MAX = 6` per run, one row per variant.
- Canary explore: at most 1 call per run, no segment reads.
- Variant re-probe: at most 1 demoted variant per resolve, once per 6 h.
- Header profile: at most 1 alternate request per 403/429.

## Rules kept

- No row and no audio label is dropped to heal. Label drops are counted apart.
- Every heal action logs a `[selfheal]` or `[canary]` line with its reason.
- newtv is not touched. `masterMatchesTitle` is not touched.

## Not done

- The proxy (`proxy/proxyServer.js`, 30 s body timeout) has no per-provider timeout: it does not know the provider.
- MultiMovies asks every server in parallel, so the learned order does not change its requests. The canary records its variants only.
- The APK ShowsSt resolver uses the fixed source order. The learned order is server only.
- Nexus has classification changes only, no drop account.
