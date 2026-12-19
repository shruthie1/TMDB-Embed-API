# Direct-first playback (2026-12-19, night)

Owner rule: "We need to avoid proxy wherever it's possible. Proxy is just for some providers who just don't support directly."

Trigger: on the Fire TV, HubCloud played through the VM `ts-proxy` at 0.18 to 0.4 Mbit/s for a stream of about 0.9 Mbit/s. First frame 38 s after the tap, then a stall. The VM HubCloud row had no `directUrl`, so the APK always proxied it. NetMirror played direct on the same TV at 3.7 to 4.9 Mbit/s.

Result: every row now plays direct first on the APK. The only proxy-only host is vidrock on `vercetti.org`. Nothing was deployed, built or installed.

## Audit

Before = what the VM sent at 21:39:31 IST (request `adcaa960`) and how the APK routed it. "Device" = the APK has an on-device resolver that plays direct with `StreamInterceptor` headers.

| Provider | Server route before | directUrl before | Headers the upstream needs | IP-bound | Proxy rewrites beyond URLs | APK before | APK now |
|---|---|---|---|---|---|---|---|
| castletv | web+apk direct | yes | none (generic UA) | no (4/4, matrix) | CT fix: `.jpg` segments as `image/jpeg` | direct, device | direct, device |
| cineverse | proxy both | no | UA, Referer | no: VM URL 200 x3 from laptop | CT fix: `.woff2` segments, fMP4 init | proxy | direct |
| gdmirror | proxy both | no | UA, Referer, Origin | no: VM URL 200 x3 | CT fix: `.woff2` | proxy | direct |
| hubcloud | proxy both (default) | no | UA, Referer, Origin of the player | no: VM URL 200 x3 | CT fix: master `application/javascript`, variant `text/css`, `.jpg` segments | proxy (VM row), direct (device row) | direct |
| insertunit | apk direct | yes | User-Agent (segments 410 with another UA) | no (matrix, 2026-11-24) | none | direct, device | direct, device |
| mapple | proxy both (default) | no | UA, Referer, Origin | not measured | segments `.html`, `text/html`, PNG header | device only | direct, device |
| multimovies | apk direct (VidBolt bridge web direct) | yes | UA, Referer, Origin | VidBolt segment 403 from laptop and via VM | none | direct, device | direct, device |
| netmirror | apk direct | yes | Referer (429 without) | no (matrix 1/1) | CT fix: `.jpg` / `.js` | direct, device | direct, device |
| nexus | proxy both | no | UA plus server headers | not measured | unknown | proxy | direct |
| onetouchtv | apk direct | yes | UA; any foreign Referer is refused | no (matrix 1/1) | CT fix: `.png` | direct, device | direct, device |
| showsst | apk direct | yes | Referer (mp4 via `ts-proxy`) | no (13/13, matrix) | none | direct, device | direct, device |
| vaplayer | proxy both (default) | no | segment `token` query | not measured | none | device only | direct, device |
| vidout | apk direct | yes | Referer `vidout.pages.dev` (404 without) | no: VM URL 200 x3 | CT fix: `.woff2` | direct, device | direct, device |
| vidrift | apk direct | yes | Referer, Origin (403 to a foreign Origin) | no: VM URL 200 x3 | CT fix: fMP4 init as `image/jpeg` | direct, device | direct, device |
| vidrock | proxy both | no | UA, Referer, Origin | Castle CDN no (200 x3); `vercetti.org` master yes | CT fix; `vercetti.org` PNG-headed segments | proxy | direct, except `vercetti.org` |

The proxy also adds `CODECS` to a master when `?codecs=` is set. The APK does that itself (`MasterCodecs`). The content-type fix serves browsers (MSE). The APK sets the HLS mime itself (`PlayPolicy.mimeFor`) and media3 sniffs segment bytes, so the APK does not need it. Key URIs: no measured row carries `#EXT-X-KEY`.

## Measurements

One VM request: `curl 'https://tmdb-187-127-137-163.sslip.io/api/streams/movie/1384528?full=1'`, 21:39:31 IST, HTTP 200, 21919 B, 16.4 s, 12 rows from 7 providers. One local resolve of 628241 (no VM) for the providers with no row. Script: master, lowest variant, first segment (or the init segment), with the row's own headers, from the laptop. Max 3 requests per provider. URLs are VM-resolved unless marked local.

| Provider | Master | Variant | First segment or init | Audio renditions in the direct master |
|---|---|---|---|---|
| hubcloud (`neopulse.vip`) | 200, 4359 B, 438 ms | 200, 367639 B, 390 ms | 200, 6016 B, 231 ms, TS (1 s pre-roll) | 10: hi, ta, te, kn, ml x2 |
| vidrock (`img1.hscow.com`) | 200, 403265 B, 747 ms | (media playlist) | 200, 311892 B, 428 ms, 5.83 Mbit/s, TS | n/a (muxed) |
| multimovies (`proxy.vidbolt.xyz`) | 200, 6863 B, 1114 ms | 200, 762251 B, 1582 ms | **403**, 54 B JSON | 10: hi, ta, te, kn, ml x2 |
| cineverse (`s36.velvetbloomart.shop`) | 200, 806 B | 200, 50857 B | init 200, 724 B, fMP4 | 2: hi, ta |
| vidout (`globalexportgoods.shop`) | 200, 1176 B | 200, 102140 B | 200, 310200 B, 418 ms, 5.94 Mbit/s, TS | 2: hi, ta |
| gdmirror (same host as vidout) | 200, 1176 B | 200, 102140 B | 200, 310200 B, 186 ms, 13.34 Mbit/s, TS | 2: hi, ta |
| vidrift (`hazel9.grey58.top`) | 200, 443 B | 200, 157089 B | init 200, 3290 B, fMP4 | 1 |
| castletv (local, `img1.hscow.com`) | 200, 232545 B | (media playlist) | 200, 144948 B, 360 ms, 3.22 Mbit/s, TS | n/a (muxed) |
| mapple (local, `jordanblackwell.bid`) | 200, 1428 B | 200, 1305941 B | 200, 153864 B, 2.47 Mbit/s, PNG header | 0 |
| onetouchtv (local, `devcorp.me`) | 200, 380 B | 200, 240682 B | init: timeout at 20 s (`elechnologlovin.store`) | 0 |

- 628241 local: insertunit 0 rows, showsst 0 rows, nexus "upstream rate limited", vaplayer timeout. See the second round below.
- netmirror: see the second round below. The TV log shows it direct at 3.7 to 4.9 Mbit/s.
- Small first segments (hubcloud 6 KB, inits) give no useful throughput number.
- multimovies VidBolt 403 matches the known upstream refusal (VM `ts-proxy` 403 too). The proxy does not fix it.

## Change

Server, `lib/routing/providerRoutes.js`:
- The default for a provider with no entry is now web proxy, APK direct. Before it was proxy for both.
- hubcloud, cineverse, gdmirror, nexus: APK direct, with the evidence in comments. vidrock: APK direct, `vercetti.org` stays proxy for both.
- A row with APK proxy gets `route.proxyOnly: true` and no `directUrl`. The `[route]` log line keeps counts only, never header values.
- `url` stays proxied for web. Web reads `directUrl` only when `route.web == "direct"` (`web/lib/backend.js:284`), so web routing is unchanged.

APK:
- `player/DirectRoute.kt`: `PROXY_ONLY` (vidrock on `vercetti.org`, evidence in the comment), `proxyOnly()`, `unwrap()`, `directOf()`, `refusedFallsBack()`.
- `data/Ranking.kt`: every row gets a direct form, from the server's `directUrl`, or else from the upstream inside its own `/m3u8-proxy` or `/ts-proxy` url. A wrapper with any param other than `url`, `headers` or `codecs` (hybrid `rebase`/`pts`, range options) stays on the VM. `route.apk == "proxy"` alone no longer blocks direct. Only `route.proxyOnly` or `PROXY_ONLY` does.
- `player/PlayerVm.kt`: a direct media segment 403 before the first frame retries the same row once through the proxy. 404 and 410 do not. A row the VM already saw refused (`byteCheck` 403) does not.
- `App.kt`: prewarm warms the direct form of the top row. It used to skip VM rows.
- Languages, audio renditions and row count are untouched. The direct master is the upstream master, so its `#EXT-X-MEDIA` renditions reach media3 as they are (hubcloud: 10).

Tests, written first:
- `test/directFirst.test.js`: 6 tests, 6 failed before the change, 6 passed after. `test/providerRoutes.test.js`: 3 tests that encoded the old proxy default were updated.
- `DirectFirstTest.kt`: 9 tests. Against stubs, 7 failed and 2 passed (guards). All 9 pass. `DirectRouteTest.kt`: 3 tests that encoded the old rule were updated.
- `node --test test/*.test.js`: 1432 tests, 1432 pass, 0 fail. The baseline was 1426. After the second round: 1435 tests, 1435 pass, 0 fail.
- `./gradlew :app:testDebugUnitTest`: 1120 tests, 0 failures, 0 errors, 9 skipped.

## Final verdict, all 15 providers (22:00 IST audit)

| Provider | Verdict | Evidence |
|---|---|---|
| castletv | direct | `img1.hscow.com` 200 x3, TS 3.22 Mbit/s; matrix 4/4, not IP-bound |
| cineverse | direct | VM row `velvetbloomart.shop` 200 x3, fMP4 init |
| gdmirror | direct | VM row 200 x3, TS 13.34 Mbit/s |
| hubcloud | direct | VM row `neopulse.vip` 200 x3; not IP-bound |
| insertunit | direct | VM row (27205) `interkh.com` 200 x3, TS 1155448 B, 3.04 Mbit/s, 18 audio renditions |
| mapple | direct, device resolve | VM row (628241) `proxy2.jordanblackwell.bid` 200 x2, segment 244964 B, 16.2 Mbit/s, TS bytes under `.html` / `text/html`. Not IP-bound |
| multimovies | direct (VidBolt `proxy.vidbolt.xyz` rows: dead upstream) | segment 403 from laptop and via VM; VM log 403 on 6 requests today; proxy does not fix it |
| netmirror | direct, measured on device only | the one resolve (VM 27205 aggregate) failed: `providerErrors` netmirror; TV log 3.7 to 4.9 Mbit/s direct |
| nexus | dead | VM 27205: `providerErrors` nexus; laptop 579974: "Nexus upstream rate limited" on the first call; canary 670/670 fail |
| onetouchtv | dead (init CDN) | VM row (628241) master 200 380 B, variant 200 240682 B from laptop; init on `te.elechnologlovin.store` timed out at 20 s (2/2, laptop) and VM `ts-proxy` answered 524 after 16.6 s. TCP 443 connects in 0.2 s. Proxy does not help |
| showsst | dead today; direct when it resolves | 0 rows: VM 27205 (aggregate and per-provider), laptop 27205 and 579974 (`q.vidgold.vip` source null). Matrix 2026-11: APK 13/13 direct |
| vaplayer | IP-bound, device resolve | VM: "no apiToken on the player page", 0 rows. Laptop row: master, variant, segment 200 with `?token=` on every request, segment JPEG-headed, 2.73 Mbit/s. Variant without the token: 401. Token bound to the resolver's /24 (`VaplayerResolver.kt`) |
| vidout | direct | VM row 200 x3, TS 5.94 Mbit/s |
| vidrift | direct | VM row `grey58.top` 200 x3, fMP4 init |
| vidrock | direct, `vercetti.org` proxy-only | Castle CDN 200 x3, 5.83 Mbit/s; `vercetti.org` master 403 from a non-VM IP |

No new provider failed direct with a 403 from a non-VM IP, so `PROXY_ONLY` and the server `proxyOnly` rule are unchanged. The APK already resolves mapple and vaplayer on the device (`resolve/OnDevice.kt`), and also castletv, multimovies, netmirror, showsst, onetouchtv, vidrift, insertunit, vidout and hubcloud.

## Second round of measurements (21:56 to 22:01 IST)

VM requests, 6 in total, 10 to 20 s apart:

1. `/api/streams/movie/27205?full=1`, 21:56:50, HTTP 200, 55875 B, 11.6 s, 31 rows from 7 providers. `providerErrors`: hubcloud, netmirror, nexus. showsst and onetouchtv ran with 0 rows. This was the only netmirror resolve. VM log `dc9aa834`, 16:26:56Z: the newtv block had just expired, so it sent 2 newtv calls (`checknewtv.php`, `ott.php`), got `HTTP 403: newtv refused (Page Not Found)` and set a 6 h newtv block. Netflix: `fetch failed`. No further netmirror calls were made.
2. `/api/streams/mapple/movie/628241`, 21:57:43, 200, 1 row, 3.8 s.
3. `/api/streams/onetouchtv/movie/628241`, 21:58:12, 200, 1 row, 2.6 s.
4. `/api/streams/vaplayer/movie/27205`, 21:59:24, 200, 0 rows, "no apiToken on the player page".
5. `/api/streams/showsst/movie/27205`, 21:59:44, 200, 0 rows.
6. `ts-proxy` of the onetouchtv init, 22:00:15, HTTP 524, `{"error":"TS fetch failed: 524"}`, 16.6 s.

Laptop resolves, one each: showsst 27205 and 579974 (0 rows), nexus 579974 (rate limited), vaplayer 27205 (1 row, 6.9 s).

Laptop probes (master, lowest variant, first segment or init, with the row's headers):

| Provider | Master | Variant | First segment or init |
|---|---|---|---|
| insertunit (VM) | 200, 9456 B, 1214 ms | 200, 231571 B, 2498 ms | 200, 1155448 B, 3039 ms, 3.04 Mbit/s, `video/mp2t`, TS |
| mapple (VM) | 200, 395 B (media playlist) | n/a | 200, 244964 B, 121 ms, 16.2 Mbit/s, `text/html`, TS bytes at offset 0 |
| onetouchtv (VM) | 200, 380 B, 685 ms | 200, 240682 B, 530 ms | init `.png`: timeout at 20 s |
| vaplayer (laptop) | 200, 945 B, `text/plain` | 200, 222135 B, 1102 ms (401 without `?token=`) | 200, 539602 B, 1579 ms, 2.73 Mbit/s, `image/jpeg`, JPEG header |

Over budget: onetouchtv had 2 extra laptop GETs (master and variant, to read the init url for the VM `ts-proxy` test). vaplayer had 6 GETs: the first variant 401 because the probe did not add `?token=`, so the chain was rerun with it.

## VidBolt byteCheck `timeout`: fixed

Cause: `lib/media/segmentVerify.js` `annotate()` replaced a row's existing `byteCheck` with its own verdict. Request `adcaa960` (VM log, 16:09:44Z): multimovies logged `first segment refused for 1384528: http 403 (proxy.vidbolt.xyz)`, then the generic check ran out of its 2500 ms attempt (master 1114 ms plus a 762251 B variant at 1582 ms) and wrote `timeout` over the 403. The APK treats only `http 403` as refused (`Ranking.refusedBy`), so it spent a proxy try on the row.

Fix: an inconclusive verdict (`timeout`, `network`, `unreachable`, `error`) no longer replaces a provider's `ok:false`. A verdict that proves the bytes play still does. Tests: `test/segmentVerify.test.js` +2. The first failed before the fix (19/20) and passes after (20/20). The second is a guard and passed both times.

Not changed: the generic check still reads up to 512 KB of a VidBolt variant, so it can still time out on rows the provider did not flag.

## Release order

- The APK alone helps today. It unwraps the VM's proxied url, so the current VM HubCloud row plays direct with no server deploy.
- The server deploy is second. It sends `directUrl` and `proxyOnly` outright, and it moves old APK builds (1.2.84 and earlier) to direct for hubcloud, cineverse, gdmirror, nexus and vidrock. Old builds do not retry a direct segment 403 through the proxy. Measured from the laptop, none of those hosts is IP-bound.
- Order: release the APK, check one HubCloud play on the TV (`[route] apk direct provider=hubcloud`), then deploy the server.

## Not verified

- No device run. Direct HubCloud throughput on the TV is not measured.
- netmirror: one resolve only, and it failed on the VM. Direct play is measured on the TV only.
- showsst and nexus gave no row from any IP, so their direct play is not measured today.
- vaplayer IP binding comes from the token design in `VaplayerResolver.kt`. The VM cannot resolve it, so a VM row was not tested.
- The vaplayer segment starts with a JPEG header and the mapple one is served as `text/html`. media3 1.5.1 playback of these direct is not verified on a device today.
- onetouchtv: two vantage points (laptop, VM) both fail on one init host, one title. Other titles may use other hosts.
- `PreCheck` now probes the direct form. A direct 403 there sinks the row inside its language, even when the proxy could serve it. The row is never dropped.
- A VidBolt row costs one proxy try after its direct 403 unless the server `byteCheck` says 403. With the `annotate()` fix the server keeps the provider's 403. Not deployed.

## Centralised routes (22:20 IST)

Owner ask: "can we make it centralised without duplication?"

One source: `lib/routing/providerRoutes.js` `PROVIDER_ROUTES`. Every one of the 15 providers has a row with `web`, `apk`, `proxyReason` (why a surface is proxied, null when none is) and `checkedAt` (2026-12-19). The per-provider evidence moved from code comments into `proxyReason`. `vercetti.org` carries its own `proxyReason`.

Flow:

| Consumer | Reads |
|---|---|
| Server rows | `routeFor` / `routeStreams`, unchanged. A row with APK proxy still gets `route.proxyOnly: true`. |
| `/api/resolve-config` | `routes` = `routesTable()`: the effective table after remote overrides, computed at serve time from the same config source as the snapshot. `revision` and ETag cover it. |
| APK baked fallback | `lib/routing/provider-routes.generated.json`, written by `node scripts/gen-provider-routes.js`, baked as `BuildConfig.PROVIDER_ROUTES` (same pattern as `DISCOVERY_CONTRACT`). |
| APK decision | `DirectRoute.directOf`: (a) row `route.proxyOnly`; else (b) fetched `routes` merged per provider over (c) the baked table (`RouteTable.kt`). The hand-written `PROXY_ONLY` is gone. |
| Admin | `/api/admin/providers/:name` returns `route` (web, apk, hosts, proxyReason, checkedAt, `stale` after 14 days). The provider page shows a Route panel. |

Entry format (the remote override format, fully resolved): `{web, apk, proxyReason, checkedAt, hostPatterns?: [{re, web, apk}], hosts?: {suffix: {web, apk}}}`. A surface stands in for the route word: mapple and vaplayer are `web: off, apk: device`. The APK treats only `proxy` as proxy-only.

Decisions:
- `routes` is not written into `routes/resolve-config.json` or `web/public/resolve-config.json`. Those files have no generator (the web copy is a hand mirror with a `node -e` revision line). A built-in `routes` block would also feed `cfg('routes', p)` as an override of every provider. A device on the static copy uses the baked table, which equals the built-in table.
- The APK merges per provider, as the server's `routeConfig`: a word replaces web/apk, a given `hosts` or `hostPatterns` replaces the baked list, an unnamed provider keeps its baked row. So a remote override of one provider cannot drop vidrock's `vercetti.org` row.
- `route.apk == "proxy"` alone still does not block direct. Old VM rows carry it for hubcloud.

Old APKs: they read `routes.<p>.apk` (off, device, direct, proxy). The served table keeps those words, so no provider is switched off. Their per-provider config fingerprint changes once when the server starts serving `routes`, so in-flight on-device resolves started before that fetch are not cached once.

Before/after, all 15 providers (server `routeFor`, web/apk; APK proxy-only):

| Provider | Hosts tested | web | apk | APK proxy-only |
|---|---|---|---|---|
| castletv | img1.hscow.com | direct | direct | no |
| cineverse | s36.velvetbloomart.shop, hazel9.grey58.top | proxy | direct | no |
| gdmirror | globalexportgoods.shop | proxy | direct | no |
| hubcloud | neopulse.vip | proxy | direct | no |
| insertunit | api.insertunit.ws, cdn.interkh.com | proxy | direct | no |
| mapple | proxy2.jordanblackwell.bid | proxy (surface off) | direct (device) | no |
| multimovies | proxy.vidbolt.xyz, gzip.rousav.tech, a.gzip.rousav.tech, img.rousav.tech, dash-hls-bridge.other.workers.dev | proxy | direct | no |
| multimovies | dash-hls-bridge.{johndoesdmc,johndoesjkc,john1mc}.workers.dev | direct | direct | no |
| netmirror | bcdnxw.hakunaymatata.com | proxy | direct | no |
| nexus | example.com | proxy | direct | no |
| onetouchtv | devcorp.me, te.elechnologlovin.store | proxy | direct | no |
| showsst | x.surrealviews.com | proxy | direct | no |
| vaplayer | example.com | proxy (surface off) | direct (device) | no |
| vidout | globalexportgoods.shop | proxy | direct | no |
| vidrift | embed.vidrift.net, hazel9.grey58.top | proxy | direct | no |
| vidrock | img1.hscow.com, evilvercetti.org | proxy | direct | no |
| vidrock | vercetti.org, cdn.vercetti.org | proxy | proxy | yes |
| unknown provider | example.com | proxy | direct | no |

"Before" was captured from the uncommitted direct-first code before this change and is pinned in `test/routesTable.test.js` (server, 30 provider-host pairs plus surfaces) and `RouteTableTest.kt` (APK, 27 pairs, `proxyOnly` and the parsed row's `directUrl`). Same answers after.

Tests, written first:
- `test/routesTable.test.js`: 8 tests. Before the change 1 passed (the before/after guard) and 7 failed. After: 8 pass. Includes the drift guard: the generated JSON must equal `builtInRoutesTable()` byte for byte (`node scripts/gen-provider-routes.js --check` does the same).
- `test/adminApi.test.js`: +5 assertions on `route`; failed before (7/8), 8/8 after.
- `test/resolveConfig.test.js`: "unknown top-level keys survive" now expects the effective table, not the raw `routes` block.
- `RouteTableTest.kt`: 7 tests, all pass. Not run red: it referenced `RouteTable`, which did not exist yet.
- `web/test/adminProviderRoute.test.jsx`: 2 tests, written with the panel, not run red.

Results:
- `node --test test/*.test.js`: 1451 tests, 1442 pass, 9 fail. All 9 are in `test/multimovies.test.js`, after another worker changed `providers/multimovies.js` at 22:19 IST. The run before that edit: 1443 tests, 1442 pass, 1 fail (the `resolveConfig` test above, then fixed). The 8 affected suites alone: 112 tests, 112 pass.
- `cd web && npx vitest run`: 162 files, 1505 tests, 1505 pass.
- `./gradlew :app:testDebugUnitTest`: 1127 tests, 0 failures, 0 errors, 9 skipped (before: 1120).

Release order:
- The new APK does not depend on the server: with no `routes` in the fetched config it uses the baked table, which equals the server's built-in table. So the direct-first order above stands: release the APK, check one HubCloud play on the TV, then deploy the server.
- The server deploy adds `routes`. From then on a remote route override reaches new APKs on their next config fetch without an APK release.
- After a route edit: change `providerRoutes.js`, run `node scripts/gen-provider-routes.js`, deploy the server. The baked copy updates with the next APK.

Not verified: no device run, no deploy. The served `routes` was checked through an in-process Express server only.
