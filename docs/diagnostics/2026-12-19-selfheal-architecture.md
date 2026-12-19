# Self-heal architecture audit (2026-12-19)

Read-only. Code read 13:33 to 13:41 IST from the working tree. Five other agents were editing code at the same time, so line numbers can move. Prod read 08:04 to 08:09 UTC: `/api/health`, `/api/status`, VM SQLite (opened read-only), and PM2 logs 2026-12-12 00:00 to 2026-12-19 08:04 UTC (57,862 lines).

Prod does not run the working tree. Prod uptime is 404,147 s (started 2026-12-14 15:48 UTC). md5 differs for `apiServer.js`, `lib/selfheal/canary.js`, `lib/mmhub/canary.js`, `lib/mmhub/state.js` and `lib/runtime/metrics.js`. The working tree already holds uncommitted fixes for two findings below: the duplicate server keys (`lib/mmhub/state.js` fold, `lib/mmhub/canary.js` LABELS) and Retry-After throttling (`lib/runtime/metrics.js` `recordProviderThrottle`). Both are undeployed and unverified.

## Headline numbers

The canary never healed anything in 8 days. Request-path rediscovery healed once in 151 runs.

| Day (UTC) | Canary runs | Pass | Fail | Canary heal calls | Rediscover runs | Adopted | Breaker trips | mm-canary degraded / ok |
|---|---|---|---|---|---|---|---|---|
| 12-12 | 102 | 20 | 82 | 0 | 13 | 0 | 12 | 21 / 8 |
| 12-13 | 102 | 19 | 83 | 0 | 8 | 0 | 4 | 23 / 7 |
| 12-14 | 82 | 20 | 62 | 0 | 14 | 0 | 2 | 21 / 8 |
| 12-15 | 95 | 16 | 79 | 0 | 23 | 0 | 12 | 25 / 5 |
| 12-16 | 103 | 14 | 89 | 0 | 34 | 1 | 54 | 24 / 4 |
| 12-17 | 84 | 17 | 67 | 0 | 30 | 0 | 24 | 24 / 4 |
| 12-18 | 83 | 20 | 63 | 0 | 23 | 0 | 2 | 22 / 4 |
| 12-19 (to 08:04) | 20 | 8 | 12 | 0 | 6 | 0 | 6 | 8 / 1 |
| Total | 671 | 134 | 537 | 0 | 151 | 1 | 116 | 168 / 41 |

Commands: logs copied to scratch, then `tr '\r' '\n'` and `grep -a "^$D" all.log | grep -a -c PATTERN`. Patterns: `[canary] run|pass|fail`, `[canary] heal .* applied=`, `[upstream] <p>: candidates|no candidate host found` (one per real run), `[upstream] <p>: applied`, `tripped breaker`, `[mm-canary] .* degraded fails|ok next`.

The one adopt was `multimovies https://vidbolt.pro (previous https://vidbolt.xyz, via config)` at 2026-12-16 17:19:09. It came from a config host, not from discovery.

Rediscover runs by provider (8 days): vidrift 103, onetouchtv 20, vaplayer 14, showsst 13, multimovies 1. Vidrift: 103 runs, 0 adopts. Every run had one candidate (the seed `embed.vidrift.net`). Rejects: `orionStreams null` 76, `master aborted` 24.

## 1. Flow as it really runs

Detection (5 independent detectors):

1. Request outcome to breaker. `apiServer.js:555-599` calls `recordProviderOutcome` (`lib/runtime/metrics.js:96-142`). It trips after 5 misses (`:41`) for a fixed 10 min (`:42`). `breakerOpen` (`:166-178`) lets one probe through and sets misses to 4. State persists in SQLite `provider_health`.
2. Request outcome to host streak. `providers/registry.js:183-227` `noteUpstream` feeds `utils/upstreamBase.js:359` `noteFail`. At 5 (`:36`) it starts a rediscover. This counter is separate from the breaker counter.
3. Key streak. `lib/selfheal/keys.js:145,158` counts to 3 (`:25`) for decrypt failures.
4. Proxy streak. `providers/registry.js:260-283` counts master 404/410 seen by `/m3u8-proxy` on the base host.
5. Canaries. Provider canary `lib/selfheal/canary.js:205-219` runs one provider per 10-min tick. MM hub canary `lib/mmhub/canary.js:140-191` runs every server due, every 10 min. Both write table `provider_canary`, under different keys (`vidrift` and `mm:vidrift`). Request observation for MM servers is `lib/mmhub/hub.js:28-48`, called from `apiServer.js:1229-1243`, into in-memory `lib/mmhub/state.js:58-78`.

Decision:

- `lib/selfheal/classify.js:30-55` maps an error to blocked, down, host, key, token or drift. `shouldHeal` (`:58-62`) heals everything except blocked, quota, throttle and 5xx. Drift therefore heals on the request path.
- The canary heals only `HEAL_KINDS = host|key|token` (`lib/selfheal/canary.js:41,148`). Drift and down never heal there.
- Verdict for `/api/status`: `lib/runtime/providerVerdict.js:3-14`. MM server state ok/degraded/down: `lib/mmhub/state.js:58-89`. Ranking demotes degraded extractors: `lib/mmhub/ranking.js:38`.

Action:

- Host rediscover: `providers/registry.js:231-252` to `utils/upstreamBase.js:598-608` (single flight, 30-min cooldown held in memory, `:43,601`) to `rediscover` (`:495-592`). Candidates come from redirect, player bundle, aggregator, previous heal, seed, config extras, then provider trails. Each passes `makeVerify` (`providers/registry.js:122-153`): own resolve plus title proof, 12-GET budget.
- Key heal: `providers/registry.js:171-181`, `lib/selfheal/keys.js:167`.
- Canary heal: `providers/registry.js:290-310` `healNow`.
- Title-page offers: `lib/selfheal/titlePage.js:175-185`, from `lib/selfheal/vidrift.js:167` and `lib/selfheal/vidbolt.js:84`.
- MM site move: `lib/mmhub/page.js:390-405` (publisher discovery, 6 h lease `lib/mmhub/siteDiscovery.js:7`).
- Last known good Telugu rows: `apiServer.js:1348,1362`, `lib/mmhub/lastKnownGood.js:37,82`.
- Cache eviction on host change: `apiServer.js:680`, `lib/selfheal/evictOnHeal.js`.
- Canary pass resets the breaker: `lib/selfheal/canary.js:184`.

Persistence (6 places):

| Store | Holds | Written by |
|---|---|---|
| SQLite `provider_health` | breaker misses, trips, attempts, successes, EWMA | `metrics.js:57-70` |
| SQLite `provider_canary` | provider canary rows and `mm:*` rows | both canaries |
| SQLite `provider_heal_state` | heal document (namespace = JSON path) and Supabase outbox (`chitram-supabase-config`) | `upstreamBase.js:142-168`, `cloudConfig.js:41` |
| `data/provider-heals.json` | mirror of the heal document | `upstreamBase.js:155-160` |
| Supabase `chitram_provider_config` | config and verified heals, plus runtime observation RPC | `lib/selfheal/cloudConfig.js:65-111` |
| `data/resolve-config.remote.json` | last good `RESOLVE_CONFIG_URL` copy | `lib/selfheal/config.js` |

In memory only: host streak, rediscover cooldown, key streak, proxy streak, MM server state, title-page offers, and the new throttle window.

Reporting: `/api/health` (`apiServer.js:202-222`) shows breakers only for providers touched since restart, plus `mmState.snapshot()`. It shows no canary state, no heal state, no cloud sync state. `/api/status` (`apiServer.js:265-302`) shows `verdict` and `heal` per provider.

## 2. Gaps, with prod evidence

1. **Canary cannot heal what it finds.** 537 fails, 0 heal calls. Fail kinds: gdmirror down/partial 122, nexus down/throttle 89, multimovies down/partial 74, vidrift drift/empty 28, castletv drift/runtime 28, vaplayer token 28, showsst drift/empty 27, cineverse drift 27, onetouchtv drift 24, hubcloud drift 15. None is host, key or token on a heal-capable provider (`lib/selfheal/canary.js:41`).
2. **Request path and canary disagree on drift.** The request path rediscovers on drift (`classify.js:58`). The vidrift heal run itself logs `probe https://embed.vidrift.in drift rule=unexpected` 103 times, then rediscovers anyway. The host works; the parser does not. A host move cannot fix a parser change, so 103 runs spent budget for nothing.
3. **Failed heals are not remembered.** The host streak is not reset after a failed run. `failed 19x ... 23x in a row - rediscovering` repeats, and the line also prints inside the cooldown (202 lines against 151 real runs). The cooldown is a fixed 30 min held in memory, so a restart resets it.
4. **Back-off goes the wrong way.** A failing provider canary runs every 30 min (`FAILING_MS`), and a throttle counts as down. Nexus: 670 canary runs, 670 fails, never ok. `provider_health` shows 144 attempts, 0 successes, 114 lifetime trips. The breaker cools after a fixed 10 min with no growth. Nexus and netmirror tripped 33 times each in 8 days.
5. **No escalation.** Nothing disables a provider or raises an alert after N failed heals. Spec non-goal (`docs/superpowers/specs/2026-11-21-provider-selfheal-design.md`, "No alerts"). Examples: HubCloud last canary pass 2026-12-15 19:19, and `[mm] HubCloud` errStreak is 29. Cineverse, nexus and vidrift have no canary pass in 8 days. Vidrift's last pass was 2026-12-03 18:21 (`provider_canary.last_ok_at`).
6. **Canary false negatives that never clear.** castletv: canary `drift rule=runtime` (99m vs 154m on 784572 row 2) every run since 2026-11-24, while `provider_health` shows 490 of 492 successes. `mm:multimovies`: 100 runs, 100 fails, never ok ("partial RRR; partial Pushpa 2"), while provider canary `multimovies` is ok. Vidbolt is therefore ranked lower all the time (`ranking.js:38`).
7. **Duplicate MM state keys.** Prod `/api/health` shows `gd mirror`, `cineverse`, `nexus` (written by the canary) beside `GD mirror`, `Cineverse`, `Nexus` (written by the request path). Cause in the deployed code: `displayName` LABELS maps `insertunit` to "GD mirror" and has no entry for `gdmirror`, `cineverse` or `nexus`. The working tree fixes this, undeployed. Orphan row `mm:insertunit` was last run 2026-11-24.
8. **lastObservedAt frozen at 2026-12-17T15:37:59.960Z** for every server, while `hostLastOk` is 2026-12-19 06:18 and `provider_health` multimovies `last_ok_at` is 2026-12-19 08:04. `serverResult` sets `lastObservedAt` only on a non-error result (`state.js:75`), and the field is in memory only. Zero `[mm] observe failed` lines. Root cause unverified: `observe` writes no success log, so I could not confirm whether it stopped running or stopped reaching `serverResult`. Next check: one log line per observe.
9. **Four health views disagree.** For gdmirror: canary ok, mm canary degraded (98 of 99 fails), `/api/status` verdict degraded, breaker closed. The verdict counts catalogue empties as failures (`providerVerdict.js:10-13`). castletv verdict is `healthy` while its canary is drift.
10. **Cloud sync churn.** `provider-heals.json` mtime: 08:05:46, 08:07:47, 08:08:48. A successful sync reschedules every 60 s (`cloudConfig.js:104`). Each sync calls `replaceFromCloud` (`:85`), which rewrites the JSON and SQLite (`upstreamBase.js:131-140`), then posts the runtime RPC. That is about 1,440 local writes and 2,880 Supabase calls a day with no change. `RESOLVE_CONFIG_URL` is polled as well: 2,120 `remote ok version 7` lines in 8 days. A successful sync logs nothing, so success cannot be seen. 0 `sync deferred` lines.
11. **Expired heals are never pruned.** `mmhub.fields.site` expired 2026-12-08 00:02 UTC and is still in `provider-heals.json` and published to Supabase.
12. **Stale offers.** `titlepage offer multimovies https://vidbolt.xyz` logged 100 times. That host was replaced by `vidbolt.pro` on 12-16.

## 3. Clean-architecture findings

- **Three counters for one question ("is the provider failing").** Breaker `consecutiveMisses` (`metrics.js`), host `streak` (`upstreamBase.js:65`), key `streak` (`keys.js:145`), proxy streak (`registry.js:260`), and MM `errStreak` (`state.js`). Each has different rules for empties and titles. Two of them can trigger work.
- **Two canaries on the same providers.** The provider canary and the MM canary both resolve vidrift, multimovies, gdmirror, cineverse, nexus, hubcloud and vidout, with different titles and pass rules. They write one table under two key schemes. Neither knows the other's result.
- **Policy spread over files.** Heal eligibility lives in `classify.js:58`, `canary.js:41`, `registry.js:209-224` and per-provider `healRun`. Capabilities are hard-coded again in `lib/selfheal/runtimeSnapshot.js:3-5`, apart from the providers' `UPSTREAM` and `keyHeal` exports. Cadences live in `canary.js:32-34`, `mmhub/canary.js:27-29`, `metrics.js:41-42` and `upstreamBase.js:36-43`.
- **Unclear ownership.** `utils/upstreamBase.js` (628 lines) does discovery, the heal store, TTLs, the cloud outbox hook and the streak. `lib/selfheal/` does not own its own store.
- **Dead or stale code and data.** `allProviderHealth` is exported from `utils/store.js` with no caller. The legacy `provider-bases.json` import has no file on the VM. Stale rows: `provider_health` mapple (tripped 2026-11-22), vaplayer (2026-11-21), `mm:insertunit`.
- **.bak files in the tree:** `web/.env.local.bak.1788603926` (may hold secrets; check before any commit) and `utils/user-config.json.bak-20261120-220554` (the file once held the TMDB key).
- **The canary inflates request metrics.** A pass calls `recordProviderOutcome(name,'hit',0,1)` (`canary.js:184,277`).

## 4. Target design, ranked

| # | Change | Extends | Impact | Effort |
|---|---|---|---|---|
| 1 | Route drift to the right action. On the request path, `shouldHeal` returns false for drift unless the probe says the host is gone. For drift, run the provider's path or trail heal (vidrift, multimovies have `PATH`), else record it. Stops 103 wasted vidrift runs. | `classify.js:58`, `registry.js:216-226` | High | S |
| 2 | One heal ledger per provider: `attempts`, `lastAttemptAt`, `lastResult`, `consecutiveFailedHeals`, `nextHealAt`, held in SQLite. Reset the host streak after a failed run. Back off exponentially (30 min, 1 h, 2 h, cap 24 h), the way `mmhub/canary.js:43` already does. A restart keeps it. | `provider_canary` columns, `upstreamBase.triggerRediscover` | High | S |
| 3 | Escalation. After N failed heals (suggest 6: 30 min to 16 h back-off adds up to about 31.5 h) set state `quarantined`. Skip the provider in fan-out, keep one daily canary, and write one `[heal] escalate` line plus a GChat or `/api/health` flag. Owner decision needed: the spec ruled out alerts. Nexus (0 of 144) would be quarantined. | `canary.js` state, `registry.isEnabled` (`registry.js:491`), `cfg(name,'enabled')` | High | M |
| 4 | Canary back-off on throttle. Treat throttle and quota as "wait for Retry-After or the cap", never `FAILING_MS`. Use the in-flight `recordProviderThrottle`. | `canary.js:196`, `metrics.js` | Med | S |
| 5 | One provider-health state machine: `ok, degraded, failing, healing, quarantined, blocked`. Inputs: request outcomes, canary results, heal results. One module owns it (`lib/runtime/providerVerdict.js` grows into it) and writes one row. The breaker, `/api/status` verdict, MM ranking and `/api/health` all read it. Removes four disagreeing views. | `providerVerdict.js`, `provider_health` | High | M |
| 6 | One canary. Fold the MM canary in as a per-provider check list (rows, Telugu, runtime, segment) in the provider canary. Key every row by registry provider name, lowercase. Display labels come from config only. Fixes duplicates and `mm:*` drift. | `selfheal/canary.js`, `mmhub/canary.js` | Med | M |
| 7 | Verify a heal before marking ok. The canary already reruns after an applied heal (`canary.js:154-160`). Extend it so state goes `healing`, then `ok` only after the rerun passes on a Telugu title. Undo the adopt (`previous` is logged) when the rerun fails. | `canary.js`, `upstreamBase` | Med | S |
| 8 | Fix false negatives that never clear. castletv runtime rule: fail only when every checked row mismatches. MM partial: pass when at least one server yields Telugu rows. | `canary.js:116-134`, `mmhub/canary.js` | Med | S |
| 9 | Cloud sync: apply and rewrite only when revision or hash changes. Poll every 10 min, push on enqueue. Log one `[selfheal-cloud] sync ok rev=N` per change. Prune expired fields at save. Removes about 1,440 writes and 2,880 calls a day. A fresh VM already restores from Supabase at `start()` (`cloudConfig.js:113-126`). Add the ledger from item 2 to the same document so quarantine survives a fresh VM. | `cloudConfig.js`, `upstreamBase.save` | Med | S |
| 10 | Put heal state on `/api/health`: per provider state, last heal, next heal, failed-heal count, cloud revision and last sync. | `apiServer.js:202-222` | Med | S |
| 11 | Housekeeping: delete the two .bak files, `allProviderHealth`, and stale `provider_health` and `mm:insertunit` rows. Derive `runtimeSnapshot` capabilities from provider exports. | listed files | Low | S |

No new framework is needed. SQLite, the existing tables and the Supabase document cover every item. The load is under 700 canary runs and 200 heal runs a week.

## Could not verify

- Root cause of the `lastObservedAt` freeze (item 8). No success log exists.
- Supabase-side state. I made no Supabase reads. Sync success is inferred from 0 `sync deferred` lines and the 61 s rewrite cadence.
- Whether the working-tree fixes work. They are not deployed.
- Upstream reality (vidrift parser change, HubCloud 404). No upstream requests were made.
