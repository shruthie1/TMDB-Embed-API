# Self-heal outcomes review (2026-12-19)

Read-only. Code read 14:20 to 14:50 IST from the working tree. No code, git, VM or upstream change.

**Prod does not run this code.** `lib/selfheal/ledger.js`, `lib/selfheal/cloudConfig.js`, `lib/runtime/providerVerdict.js`, `lib/events/` and the new tests are untracked (`git status --short`). The last commit is 2026-11-25. Every "what happens" below is the working tree, checked by tests and code reading. Nothing here is verified on the VM or a device.

Evidence rungs:
- Server: 41 test files, 298 pass, 0 fail. Command: `node --test test/<file>.test.js`, one file at a time (list at the end).
- Web: `cd web && npx vitest run test/serviceDown.test.js`, 9 pass. Plain `node --test` cannot load that file (ESM import error).
- Watchdog: `bash scripts/watchdog/test-watchdog.sh`, `passed 28, failed 0`.
- Android: tests read, not run.

## 1. Flow map

### Server

| Step | What runs | Where |
|---|---|---|
| Detect, request | Provider outcome to breaker: 5 misses, fixed 10 min, same title counts once | `lib/runtime/metrics.js:41-42,96-142,197-210` |
| Detect, request | 429 with a window: skip for Retry-After, no miss (memory only) | `apiServer.js:638-641`, `metrics.js:151-173` |
| Detect, request | Host streak: 5 host-class fails start a rediscover | `providers/registry.js:184-246`, `utils/upstreamBase.js:36,361` |
| Detect, request | Key streak (3), proxy master 404/410 streak (5) | `lib/selfheal/keys.js`, `registry.js:280-302` |
| Detect, timer | Provider canary: 1 provider per 10-min tick | `lib/selfheal/canary.js:97-113,162-258` |
| Detect, timer | MM hub canary per server, 30 min doubling to 6 h | `lib/mmhub/canary.js:43,126-147` |
| Detect, device | `POST /api/events`: play, provider, heal | `apiServer.js:416-428`, `lib/events/ingest.js` |
| Classify | One rule set: host, key, token, drift, down, blocked | `lib/selfheal/classify.js:48-72` |
| Route | `healRoute`: host, key, path, drift, wait. Shared by request path and canary | `classify.js:88-101`, `registry.js:229-240`, `canary.js:179-196` |
| Act | Host rediscover, 12-GET budget, title proof | `registry.js:251-272`, `upstreamBase.js:497-629` |
| Act | Key heal | `registry.js:326-330`, `keys.js` |
| Act | Title-page and device offers (5 per provider, 6 h, memory) | `lib/selfheal/titlePage.js:116-245` |
| Act | Drift: record only, no rediscover | `registry.js:216-234`, `ledger.js:93-98` |
| Act | Quarantine: out of fan-out, canary keeps probing | `registry.js:517-528`, `apiServer.js:1011-1012` |
| Persist | Heal ledger (state, failed, next_allowed_at), SQLite | `ledger.js:58-77` |
| Persist | Breaker `provider_health`, canary `provider_canary`, heals `provider_heal_state` + JSON mirror | `metrics.js:54-70`, `upstreamBase.js:142-168` |
| Persist | Supabase: config and verified heals only. Poll 60 s, write only on change | `cloudConfig.js:96-152` |
| Verify | Applied heal is `healing`. Canary reruns at once. Ok only after a rerun or a real request hit | `ledger.js:101-107,180-189`, `canary.js:189-221`, `upstreamBase.js:329-332` |
| Release | Canary pass releases quarantine. A request hit cannot | `ledger.js:180-189` |
| Release | A request hit after the streak began resets the fail count | `ledger.js:119-123` |
| Report | `/api/health`: `breakers`, `heal` (ledger snapshot), `multimovies` | `apiServer.js:202-230` |
| Report | `/api/status` verdict, including `quarantined` | `lib/runtime/providerVerdict.js:3-16` |

### APK

| Step | What runs | Where |
|---|---|---|
| Detect | Per-provider breaker: 3 fails, 5 min doubling to 30 min. Memory only | `resolve/OnDevice.kt:84-87,835-865,930-937` |
| Detect | 429: `ProviderThrottled`, pause for Retry-After, no miss. Memory only | `OnDevice.kt:842-847` |
| Act | `HostBook.heal`: healed, configured, built-in, then up to 3 redirect targets | `resolve/HostBook.kt:63-108` |
| Act | NXDOMAIN host skipped 6 h, only when another host answered | `HostBook.kt:117-128` |
| Act | Vidrift own walk, same ledger | `resolve/VidriftResolver.kt:84-151` |
| Persist | Host pin (7 days), ledger, NX marks in prefs | `HostBook.kt:14-31,130-170` |
| Persist | Vidrift healed host: memory only | `VidriftResolver.kt:225-231` |
| Persist | Event queue: 200 events, 7 days, own prefs file | `data/EventQueue.kt:35-83` |
| Back-off | Failed walk: 30 min doubling to 24 h. 6 in a row: quarantine | `HostBook.kt:142-180` |
| Report | play (heardLangs, langOk), provider (with drift note), heal (vidrift, multimovies only) | `player/PlayerVm.kt:1503-1537` |
| Learn | VM heals arrive in resolve-config (ttlSec 300). A newer `cfgRev` in the events reply forces a refresh | `ResolveConfig.kt:162,469-501`, `EventQueue.kt:224,275-281` |

## 2. Gaps from the architecture audit

| # | Gap | Status | Evidence |
|---|---|---|---|
| 1 | Canary cannot heal | Closed in code | `canary.js:179-196` routes host/key/path to `healNow`. `canaryHeal`: "a timeout heals by host rediscovery". Most prod fail kinds (drift, partial, throttle) still have no heal by design |
| 2 | Drift loops rediscovery | Closed | `registry.js:229-234`. `healRouting`: "a vidrift drift streak never starts a host rediscover" |
| 3 | Failed heals forgotten | Closed | Ledger in SQLite, streak reset `upstreamBase.js:613-615`. `healRouting`: "blocks the next run after a restart" |
| 4 | Back-off wrong way | Partly | Canary and heals back off 30 min to 24 h. Throttle waits for Retry-After. Breaker cooldown is still a fixed 10 min (`metrics.js:42`). Throttle window is memory only |
| 5 | No escalation | Partly | Quarantine after 6 failed heals. No alert: neither `uptime-monitor.yml` nor the watchdog reads `heal.quarantined` |
| 6 | Canary false negatives | Closed | `canaryRuntime`: "a wrong-cut castletv row beside a right-length row is logged, not a fail". `mmCanaryPartial` 3 pass |
| 7 | Duplicate MM keys | Closed in code | `lib/mmhub/state.js:53` fold, `mmhub/canary.js:208-213`. `mmHubServerKey` 3 pass |
| 8 | `lastObservedAt` frozen | Open | Still set only on a non-error result (`state.js:91`). Root cause unverified |
| 9 | Four views disagree | Partly | Verdict reads quarantine (`healHealth`). Breaker, ledger, `provider_canary`, MM state are still four stores |
| 10 | Cloud sync churn | Closed for writes | Unchanged poll writes and posts nothing (`cloudSyncChurn` 6 pass). The 60 s GET remains: about 1,440 a day |
| 11 | Expired heals kept | Closed | `cloudConfig.js:16-27`. `cloudSyncChurn`: "pruneExpired drops fields past expiresAt" |
| 12 | Stale offers | Partly | 5 per provider, 6 h, public https only (`reviewHealOffers` 4 pass). Offers stay in memory |
| Arch | Two canaries | Open | Both still start at `apiServer.js:1599-1601` |
| Arch | Canary pass inflates metrics | Open | `canary.js:219` still records a hit, which also feeds `ledger.lastHit` |
| Arch | Capabilities hard-coded | Open | `lib/selfheal/runtimeSnapshot.js:3-5` |
| Arch | Dead code, `.bak` files | Open | `allProviderHealth` `utils/store.js:759`. `web/.env.local.bak.1788603926`, `utils/user-config.json.bak-20261120-220554` exist |
| T7 | Undo a heal whose rerun fails | Open | Rerun failure is `failing`. The adopted host stays (`canary.js:192-194`) |
| T9 | Ledger in Supabase | Open | Cloud doc holds config and heals only (`cloudConfig.js:101-110`) |
| T10 | Heal state on `/api/health` | Partly | Ledger shown. Canary rows, cloud revision and last sync are not |

## 3. Expected outcomes

Times assume the working tree is deployed. "Ledger back-off" means 30 min, 1 h, 2 h, 4 h, 8 h. The 6th failed heal comes about 15.5 h after the 1st and quarantines.

### Server

| Scenario | What happens | Time to heal or pause | Owner sees | Test |
|---|---|---|---|---|
| a. Host moves | Host-class fails: request streak 5, or the canary. Rediscover tries redirect, bundle, aggregator, title page, config extras, device offers. Proof, adopt, evict old rows, publish | Immediate after 5 failed requests. With no traffic: next canary due (up to 6 h + 10 min). No candidate: quarantine after about 15.5 h. Only 8 providers have `UPSTREAM` (castletv, mapple, multimovies, onetouchtv, showsst, vaplayer, vidrift, vidrock) | `[registry] ... rediscovering`, `[upstream] ... applied`, `heal.providers.<p>.state` healing then ok | `upstreamBase` "a failure streak heals showsst onto the host its old api redirects to". `selfhealVidrift` (a). `selfhealVidbolt` (a). `healRouting` "an applied host is healing" |
| b. Page drift, host fine | Recorded `drift`. No rediscover. Canary re-checks at max(30 min, 2 x age), cap 24 h. Never quarantined. Path 404 heals only for vidrift and multimovies. A parser change needs code | Never heals by itself. Paused only by the breaker (10 min cycles) | `heal.providers.<p>.state: "drift"`, `[heal] <p> ledger drift`. No alert | `healRouting` "vidrift drift streak", `reviewQuarantineDrift` "drift ... never quarantine". `selfhealVidrift` (f) for path |
| c. 429 with Retry-After | Request path skips for the window, no miss. Canary skips inside the window; a canary 429 is `recordWait`, not a fail | Paused for exactly the window | `breakers.<p>.reason: "throttle"`, `reopensInS`. `heal...state: "throttled"` | `providerThrottleBreaker` 5 pass. `canaryHeal` "throttle: never probed inside the Retry-After window". `healLedger` "a throttle wait does not count" |
| d. NXDOMAIN | NetMirror mirrors: DoH NX skipped 6 h (memory). Other providers: ENOTFOUND is `host`, same as (a) | NetMirror: one lookup per 6 h. Others: as (a) | `[doh] <host> NXDOMAIN; skipped for 360 min` | `dohNxdomain` 6 pass. `reviewNetmirrorNxdomain` 2 pass. `selfhealClassify` |
| e. Dead for days | Each failed heal backs off. 6th quarantines. Canary probes every 24 h. One pass releases | Quarantine about 15.5 h after the 1st failed heal. A request hit in between resets the count. netmirror and mapple are never quarantined. Throttle-only providers (nexus) never are | `heal.quarantined: [...]`, `/api/status` verdict `quarantined`, `[heal] <p> quarantine after 6 failed heals`. No push alert | `healLedger` "six failed heals quarantine", `canaryHeal` "quarantine after 6 failed re-verifies", `healRouting` "quarantine takes a provider out of the request fan-out" |
| f. Slow server after step cap | MM late answer is kept and joins the next run. A slow secondary answers the next request | Next request for the title | `provider-partial-cached ... ttl=5min` | `mmLateHeal` 3 pass. `fanoutBreakerRetry` "a slow secondary provider does not hold the response" |
| g. Restart mid-back-off | Kept: ledger, quarantine, breaker trip, canary due time. Lost: Retry-After window, host streak, offers, provider cooldowns | Back-off continues. A throttled provider is asked again at once; its next 429 reopens the window | Same `/api/health` values after restart | `healLedger` "the ledger survives a restart". `healRouting` "blocks the next run after a restart". Throttle loss: untested |
| h. Fresh VM from Supabase | First sync restores config and verified heals. Ledger, quarantine, breaker and canary history start empty. Needs `CHITRAM_SUPABASE_URL` and key in `.env` | Heals at once. A dead provider re-enters fan-out and needs about 15.5 h to re-quarantine | `[selfheal-cloud] sync ok rev=N published=false applied=true` | `cloudSyncChurn` "a fresh VM restores heals from Supabase once". Ledger loss: untested |
| i. Device heal hint | vidrift, vidbolt, multimovies hints become offers (memory, 6 h). Used only by the next heal run, after proof. Other providers: recorded only | No run is started by a hint. If no heal runs in 6 h, it expires | `[events] heal hint ... offered`, `[heal] titlepage offer ... from=device` | `eventsIngest` "heal hints are offered to the proof-gated heal run". `reviewHealOffers` 4 pass. Hint-to-adopt end to end: untested |
| j. Telugu heard / not heard | Heard (`langOk:true` or `heardLangs`): manifest-grade audio evidence, ranks Telugu rows. Not heard: nothing stored, label kept (CLAUDE.md rule 1). `ok:false` evicts the cached row, once per IP and title per hour | Next ranking for that title | `[events] batch ... play=N` | `eventsIngest` "a play event lands Telugu viewer evidence". `reviewLangOkPositiveOnly` 3 pass |
| k. API hung | Watchdog: 3 failed checks, one a minute, then `pm2 restart`, max 3 an hour, GChat post | About 3 min. **Not installed** (`scripts/watchdog/` untracked; README says ask the fleet owner) | GChat restart and recovery posts | `test-watchdog.sh` 28 pass. Not on the VM |
| l. API down | External monitor every 10 min posts down and up to GChat. **Workflow untracked, so not active.** Website: catalogue works; player probes `/api/health` and shows "Streams service is down, retrying"; OneTouchTV resolves in the browser | Alert 10 to 20 min after the outage, once pushed | GChat post | `web/test/serviceDown.test.js` 9 pass. `uptime-monitor.yml`: untested |

### APK

| Scenario | What happens | Time to heal or pause | Owner sees | Test |
|---|---|---|---|---|
| a. Host moves | Walk: healed, configured, built-in, redirects (3 max). The device finds no new domain unless a redirect points to it. Otherwise it waits for the VM heal in resolve-config | Redirect: first play. Otherwise VM heal time plus up to 5 min (ttlSec 300), or at once when an events reply shows a new `cfgRev` | logcat `heal: <p> using <base>`. Heal event to VM for vidrift and multimovies | `HostHealApkTest` `castleRedirectToAnotherOriginIsFollowed`, `multiMoviesVmHealedHostUsedWhenDefaultDead`. `DeviceEventsTest` `newerServerRevisionRefreshesConfig` |
| b. Drift | `ShapeDrift` fails the resolve, counts toward the breaker, sent as a provider event with a drift note. VM stores it only | Never heals by itself | `device_provider_stats` only | `DeviceEventsTest` `providerOutcomeCarriesShapeDrift` |
| c. 429 | Pause for Retry-After, no miss. HostBook: a 429 is not a failed heal | Window length | Check row "rate limited, try in N min" | `ServerParity1219Test` `aThrottlePausesForItsWindowAndCountsNoMiss`, `hubcloudRateLimitCarriesItsRetryAfterWindow`. `HostHealApkTest` `multiMovies429KeepsTheHostAndThrows` |
| d. NXDOMAIN | Skipped 6 h, persisted, only if another host answered. No answer at all is treated as offline | 6 h | logcat `[dns] <host> has no DNS record` | `ServerParity1219Test` `aHostWithNoDnsRecordIsSkippedForSixHours`, `noDnsAnywhereIsOfflineNotDeadHosts` |
| e. Dead for days | Failed full walks back off. 6 quarantine (`HealQuarantined`, not a breaker miss). A new configured list from the VM resets | Walks happen only on plays, so 6 walks need at least about 15.5 h of plays | Check row "quarantined after failed heals" | `ServerParity1219Test` `failedHealsBackOffThenQuarantineAndComeBackOnAPass`, `aNewConfiguredListStartsAFreshLedger`, `vidriftHostWalkBacksOffToo` |
| f. Slow server after cap | Late row joins the next resolve, kept 5 min | Next resolve | none | `ServerParity1219Test` `aServerThatAnswersAfterTheStepCapAddsItsRowToTheNextResolve`, `lateRowsLastFiveMinutes` |
| g. App restart mid-back-off | Kept: host pin, ledger, NX marks, event queue. Lost: breaker, Retry-After window, vidrift healed host | Throttled provider asked again at once | none | `EventQueueTest` `keptOnDiskAcrossInstances`. Breaker loss: untested |
| h. Fresh VM restore | Device keeps its cached VM config (up to 7 days) and pins. New VM heals arrive by resolve-config | Next config refresh | none | `ResolveConfigTest` (read, not run). Untested end to end |
| i. Heal hint sent | Once per host per process after a good on-device play. vidrift and multimovies only | Queued, sent on app start, network change, new event, VM back | VM log `[events] heal hint` | `DeviceEventsTest` `providerAndHealEventsFollowContract` |
| j. Telugu heard | `heardLangs` from track tags, `langOk` | Next flush | VM evidence | `DeviceEventsTest` `playEventCarriesHeardLanguagesAndIdentityNotTheUrl`, `langOkIsNullWhenNoTrackWasRead`, `playerReportsHeardAudioAndSuccessWithoutTmdbRuntime` |
| k. API hung | Config: 4 s wait, then cached copy. On-device providers resolve without the VM | No added wait per play after 4 s | "Streams service is down" view | `ServiceDownTest` `healthFailsOnDeadHostAndSlowAnswer` |
| l. API down | Same as (k). Events stay queued (200, 7 days). Remote static config fills only when there is no VM copy | Flush on "vm back" | none | `ServiceDownTest` 3 tests. `DeviceEventsTest` `failedSendStaysQueued` |

## 4. Weak points that still need a human, ranked

| # | Weak point | Smallest fix |
|---|---|---|
| 1 | None of this is deployed. Prod still has 0 canary heals | Commit, deploy, then read `/api/health` `heal` and grep `[heal]` after 24 h |
| 2 | Page drift (parser change) never heals and pages nobody. This was most prod canary fails | Add `heal.providers.*.state == "drift"` for more than 24 h to `uptime-monitor.yml` as a GChat post |
| 3 | Quarantine is silent. It needs the owner to read `/api/health` | Same monitor: post when `heal.quarantined` changes |
| 4 | Hang watchdog and uptime monitor exist but are not installed or pushed | Install the watchdog with the fleet owner. Push the workflow and set `GCHAT_WEBHOOK_URL` |
| 5 | A host move on a provider with no `UPSTREAM` (gdmirror, cineverse, nexus, hubcloud, insertunit, vidout, netmirror) cannot heal | Add the new host to Supabase config. Longer term: give each an `UPSTREAM` seed and `extra` list |
| 6 | A canary drift back-off (up to 24 h) also blocks host rediscovery from the request path (`ledger.canAttempt`, `upstreamBase.js:606`). A drifting provider that then moves waits for its canary | In `triggerRediscover`, ignore `next_allowed_at` when the ledger state is `drift` |
| 7 | Fresh VM loses ledger and quarantine | Add the ledger rows to the Supabase heals document (`cloudConfig.js:106`) |
| 8 | Device hints start no heal and expire in 6 h | On a hint for a provider not `ok`, mark it due in `provider_canary` (`next_due_at = now`) |
| 9 | Retry-After windows (server and APK) are lost on restart | Persist `throttledUntil` in `provider_health` next to `tripped_until` |
| 10 | Breaker cooldown fixed 10 min for a provider failing for hours (not quarantined yet) | Double the cooldown per trip, cap 2 h, in `metrics.js:121-124` |
| 11 | Heal whose rerun fails keeps the new host | Restore `previous` in the canary when the rerun fails |
| 12 | Canary pass counts as a request hit and resets the ledger streak | Drop `recordOutcome(...,'hit')` at `canary.js:219`; clear the breaker directly |
| 13 | `lastObservedAt` not set on error, two canaries, `.bak` files | Set `lastObservedAt` in the error branch of `state.js:77`. Delete the `.bak` files after a secrets check |

## Could not verify

- Prod behaviour of any of this. The code is undeployed.
- Android tests. Read, not run.
- Supabase state, VM `.env` keys, whether GitHub Actions has `GCHAT_WEBHOOK_URL`.
- Retry-After loss on restart, ledger loss on fresh VM, hint-to-adopt end to end, drift blocking host heal (item 6): static reading only, no test.

## Test files run (server, all `node --test test/<f>.test.js`)

canaryHeal 11, canaryRuntime 5, healLedger 11, healHealth 2, healPersistence 4, healRouting 7, cloudConfig 13, cloudSyncChurn 6, dnsFallbackFetch 3, dohNxdomain 6, eventsIngest 16, eventsRoute 5, providerThrottleBreaker 5, providerBreaker 4, fanoutBreakerRetry 5, mmLateHeal 3, mmOnceRequest 1, mmCanaryPartial 3, mmHubCanary 14, mmHubServerKey 3, reviewHealOffers 4, reviewQuarantineDrift 2, reviewLangOkPositiveOnly 3, reviewNetmirrorNxdomain 2, selfhealCanary 19, selfhealClassify 20, selfhealWiring 3, selfhealHeals 8, selfhealKeys 20, selfhealVidrift 16, selfhealVidbolt 20, upstreamBase 14, proxyHeal 5, allProviderPersistence 1, playbackReportEvict 2, partialCache 1, singleProviderLateRows 1, resolveConfig 9, runtimeSnapshot 2, mmLastKnownGood 13, reliability 6. All 0 fail.
