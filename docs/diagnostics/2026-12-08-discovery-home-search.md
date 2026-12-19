# Homepage and search reliability — 8 December 2026

## Delivered behavior

Web and native phone/TV share `web/lib/contracts/discovery.v1.json` at runtime (Android embeds the same file in generated BuildConfig). Order: Continue Watching, Recent movies streaming in India, Series to start, one meaningful personalized rail, Popular picks, selected-language pairs, genres, My List, Coming Soon. The featured hero uses existing metadata artwork, with no video autoplay.

MultiMovies is not a homepage/search dependency. TMDB provides discovery and metadata; India subscription availability is a catalog observation, not proof of playback/audio or an OTT arrival timestamp. Popularity is not a real country watch chart. Exact title matching wins over language/popularity; preference order includes Telugu first and native-script search is preserved.

Viewing signals stay local. Meaningful watched titles seed recommendations; My List provides a weaker cold-start seed. Only title IDs go to the first-party similarity endpoint. Finished movies are excluded from discovery but remain in My List. Original cached pools are preserved so changes to history can restore them.

## Producer/consumer fixes

- Catalog fetches distinguish valid empty, success, degraded and error; malformed/failed upstream responses never become successful cached empties. Last-good server pools are process-local, age/size bounded; clients retain bounded durable snapshots for cold restarts/outages.
- Healthy per-URL upstream responses are coalesced/cached, and series enrichment fan-out is bounded. Source timestamps survive assembly/CDN caches; fetching another row or writing local history cannot renew old discovery freshness.
- Rows, search, Browse and similarity endpoints use the typed catalog contract. The service worker migrates its cache schema, validates source age and returns explicitly degraded stale responses. Explicit Retry waits for network recovery rather than returning stale data immediately.
- Web and native cancel/reject obsolete queries and preference generations. Per-row ordering also prevents initial/resume/queued work from undoing a successful explicit retry.
- Search loading, empty and failure differ; recent queries record submit/open, not every typing prefix. Enter transfers focus without activating the card in the same key event. Back restores the query and result focus with fallback actions.
- See All retains its exact row/language scope. Pagination preserves successful pages and retries failed/degraded pages before advancing; cold URL restoration is bounded. Explicit filters exit the rail scope.
- Late rails cannot steal an already visible card from another rail; hidden thin rails release claims. Row failures stay visible and retained cards remain usable with Retry.
- Resume refreshes expired/failed catalog pools and local recommendation signals without taking focus. Abort/unmount cleanup releases controllers, listeners and timers.

## UI follow-ups

Claude implemented scoped styling/presentation changes using existing tokens. Search width aligns with the results grid; 360px phone and 1920px simulated TV measurements confirmed identical field/grid edges without horizontal overflow. The requested homepage notice is removed from web and native.

Detail buttons inherited a 104% focus transform, causing a full-width Play button to extend beyond My List/Refresh. Hero action buttons now keep fixed geometry and retain visible focus styling. A separate portrait breakpoint gap at width580 produced an approximately669px cover; the corrected cover is426px at580×861. At390×844 it is305px;719×1024 is515px;667×375 landscape retains375px full-bleed art. All measured without horizontal overflow. Play aligns with both action-row edges in compact portrait and its focused transform is none.

## Verification

- Web full suite: **1396 tests passed across146 files** on the final implementation, including real component async-flow and shipped service-worker VM tests.
- Android full suite: **903 tests,894 passed,9 opt-in skipped**. Final affected runs:52 passed for recovery/Browse changes, then27 passed including completed-movie parity. Latest assembleDebug succeeded.
- Local real HTTP: Hanuman Ansh search resolves TMDB1709391; Telugu recent rail and its See All page returned matching16 entries with healthy typed status and preserved freshness.
- Browser screenshots and layout measurements are from local Chromium, not a physical TV. Native behavior verified with actual ViewModels/MockWebServer and JVM tests; no device UI claim.
- Targeted production-file ESLint passed with no warnings/errors. Production web build passed using NEXT_DIST_DIR=.next-discovery-check. git diff --check passed.

## Limits

No new licensed availability provider or independent fresh-discovery feed was added. Last-good caching improves outage survival, not data freshness during an extended TMDB outage. Precise service-arrival dates, real cross-OTT charts and dubbed audio require separate verified data.

Website deployment was subsequently authorized and completed (see below). No commit, push or device installation was performed. The APK is a debug build, not a published release. Player seekbar and below-player controls were outside this work.

## Local evidence

Chromium captures (actual UI, TV-sized capture is simulation):

- `/Users/SaiKumar.Shetty/.playwright-mcp/chitram-search-phone-after.png`
- `/Users/SaiKumar.Shetty/.playwright-mcp/chitram-search-tv-simulation-after.png`
- `/Users/SaiKumar.Shetty/.playwright-mcp/chitram-detail-current-desktop-after.png` (1920×1080; user navigated to another title during capture). Portrait580 evidence is the measured DOM matrix above.

Latest debug APK: `android/app/build/outputs/apk/debug/app-debug.apk`, SHA256 `1d70482b43dc62ba2ea83adcbd8b9e67c033156430d28d81f092fb327e0fc4a5`.

Local verification logs: `/private/tmp/chitram-discovery-final-web.log`, `/private/tmp/chitram-discovery-final-build.log`, `/private/tmp/chitram-discovery-lint.log`.

## Production deployment — 8 December 2026

User explicitly requested deployment after local verification. Uploaded307 source files (~2.4MB); dry-run confirmed local environment files, generated build output and dependencies excluded.

- Vercel project `chtrm`, scope `team_TMU8z8GZooAlE2xBo8V7FDjY`.
- Deployment `dpl_G7iwyki4RTWF35Kb3un8KKZEo6BN`: Ready, production.
- URL: https://chtrm-f4nuboz7h-shettysais-projects.vercel.app
- Stable web/native API alias https://chtrm2.vercel.app explicitly reassigned and inspected.
- Previous deployment: https://chtrm-bxr1lji78-shettysais-projects.vercel.app

Live HTTP checks: homepage200 with new labels and removed notice; emitted CSS contains search width/detail breakpoint fixes; service worker v5/catalog-v2. Exact Hanuman Ansh search returned TMDB1709391 with healthy status. Telugu recent rail16 entries matched its See All identity/order; Telugu combined series18 entries healthy.

Production browser check: search Enter stayed on /search and focused the Hanuman Ansh card; search field/grid edges aligned; zero horizontal overflow. No physical-TV assertion. Deployment logs `/private/tmp/chitram-discovery-deploy.log`; sanitized live result `/private/tmp/chitram-discovery-production-check.json`.

This deploy includes Next homepage/search/browse/recommendation APIs. No provider VM deployment/restart or APK installation was needed/performed.
