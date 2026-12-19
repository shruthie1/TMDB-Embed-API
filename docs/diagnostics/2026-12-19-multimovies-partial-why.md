# MultiMovies "partial": why, and what makes it full (2026-12-19)

Read-only. Code read 15:05-15:08 IST. Local file mtimes: `providers/multimovies.js` 14:20, `lib/mmhub/canary.js` 13:46, `lib/media/languagesLater.js` 14:22, `lib/media/segmentVerify.js` 13:38, `apiServer.js` 15:01. Another agent is editing these files, so line numbers may move.

Evidence rung: prod VM out-logs (old code) plus static reading of local code. Local unit tests: `node --test test/mmLateHeal.test.js test/multimovies.test.js` gives 68 pass, 0 fail. No live local run. No local API was listening, and no upstream request was sent. Local behaviour on real traffic is **unverified**.

## 1. What "partial" means

Only `providers/multimovies.js` (the VidBolt resolver) logs `[multimovies] partial for`. An answer is partial when one of these is true:

| Cause | Code (local) | Effect |
| --- | --- | --- |
| A listed VidBolt server, or the plain resolve, has no 2xx answer when the phase ends: `cut`, `timeout`, `error(HTTP …)` | `:1016-1022` (`unheard`, `partialWhy`) | `rows.upstreamError = "multimovies vidbolt server(s) not heard: …"` |
| A server skipped because its own 429 pause runs (`paused 429`) | `:1020` | same |
| Plain resolve got 429, so per-server asks are skipped for 60 s | `:1021` | `"vidbolt 429 back-off …"` |
| A master playlist dropped on 5xx, timeout or network error | `:1080-1083` | `"master(s) dropped …"` |

How it differs from the other outcomes:
- Empty: VidBolt answered 2xx with no source, from the plain resolve or from every server (`:1042`). This is cached as no streams. If some server was unheard, the result is partial and `titleEmpty`. It does not move the host.
- Error: no 2xx anywhere (all 429 or transport errors). The code throws (`:1053`), and the result is unknown.
- Cooled servers (3 unanswered asks in a row, 1 h, `:232-256`) are not asked and do not count toward partial. `callisto` is never cooled.

In apiServer, a partial answer with rows is cached 5 min with `partialError` (`apiServer.js:537`, `:619-629`). A cache hit stays partial (`:1034-1038`). A 0-row partial is not cached.

The phase ends at `resolveStepMs` = 5000 ms from the call start (`:914`). That includes the embed-page bootstrap, so a server gets less than 5 s.

## 2. Prod numbers, 2026-12-17 00:00 to 2026-12-19 09:36 UTC

Prod runs old code. On the VM, `providers/multimovies.js:89` has `settleMs: 2000`, there is no `lateAskMs`, and pm2 started 2026-12-14 15:48 UTC. Logs: `tmdb-embed-api-out__2026-12-18…`, `…12-19…`, and `out.log`. Lines were pulled with `tr '\r' '\n' | grep -a '\[multimovies\]|…'`, which gave 2035 lines, then parsed with a scratch Python script.

| Measure | Value |
| --- | --- |
| MM runs (`Fetching streams`) | 145 (67 / 53 / 25 per day) |
| From user `/api/streams` (`invoking provider multimovies`) | 37. The rest are warm, canary and other internal callers |
| `partial for` lines | 97 of 145 (67%). User path: 9 `provider-partial multimovies`, all with rows |
| Phase end | settled 94, all answered 48, step cap 3 |
| Unheard servers per run | 0: 43, 1: 49, 2: 34, 3: 11, 4: 4, 7: 1, 8: 3 |
| Cut by the 2 s settle, per server | quantum 53, vega 40, dracula 32, comet 27, atlas 9, default 3, orion 1, stray 0 |
| Runs where every server and the plain resolve got HTTP 429 | 4 (200946 x3, 230930). These threw and were not partial |
| Partial reasons (partial lines) | 96 settle `cut` only, 1 cut plus `stray(HTTP 429)`, 0 master drops |
| What happened to cut asks (`server-late`) | 146 answered within the 5 s cap, 16 timed out at 5 s (comet 7, quantum 6, orion 1, vega 1, atlas 1) |
| Late answer delay after the settle line (1 s resolution) | 0 s: 66, 1 s: 45, 2 s: 8, 3 s: 2 |
| Runs ending with Got N rows | 130. Telugu present in 45. Partial 89, of which 24 had Telugu. Full 41, of which 21 had Telugu (no runs overlapped, so attribution is safe) |
| 0-row partials | 15. Pushpa 2 857598 three times: quantum, vega and dracula cut while every other server said 0 |

Each partial run, joined to its `server-late` outcomes:
- 78 (80%): every cut server answered within 5 s. The settle alone made these partial.
- 15 (15%): a cut server also missed the 5 s cap (comet 7, quantum 5, vega 1, default+orion 1, default+atlas 1).
- 4 (4%): a non-cut unheard server (429).

Not verifiable: old code drops a late answer without logging its sources. So it is unknown whether the 146 late answers carried rows or Telugu. The code comment says 857598's Telugu master is on quantum, vega and dracula, but no prod line proves that.

Other MM-family partials (separate providers, same window): cineverse 4 and gdmirror 2, both "Some linked services failed".

## 3. Today's local fixes against each cause

| Fix (local) | Cause it hits | Status |
| --- | --- | --- |
| `settleMs: null` (`multimovies.js:95`) | Settle cut: 78 of 97 partials | Closed, if prod timings repeat. Cost: those runs wait up to about 3 s more (still under the 5 s cap) |
| `lateAskMs: 20000`, late rows kept 5 min, `rowsLater` (`:108`, `:950-1006`, `languagesLater.js:100`) | The 15 step-cap timeouts | Not closed. Late rows reach the NEXT run or cache hit. `partialWhy` (`:1016`) ignores carried rows, so the answer stays partial. A 0-row run has no anchors (`:1078`), so nothing joins the cached answer. Whether those servers answer by 20 s is unmeasured on prod |
| fMP4 init exempt from the 1 KiB check (`segmentVerify.js:151-161`) | Segment verdicts and canary | Does not affect the partial flag |
| Canary partial fails only if Telugu is lost (`canary.js:79-88`) | Canary failing 100 of 100 on "partial" | Stops false degradation. The answer is still partial |
| Nexus/HubCloud 429 = throttle | Nexus and HubCloud providers | Does not affect `[multimovies] partial` |
| Vidrift BigBang parser | Vidrift provider | Does not affect `[multimovies] partial` |
| (prod, already) 5 min partial cache | Rerun cost | Rows are served, still labelled partial |

What remains, and whether "full" is achievable:
- A slow server over 5 s (about 15 of 145 runs): full is achievable if the server answers within a larger cap. In November, vega took 9.2 s and quantum 10.8-14.1 s. A slow server can hold Telugu, so it must not be cut (CLAUDE.md rule 1).
- VidBolt IP 429 (4 runs threw, 1 partial): partial or unknown is the correct answer. Full only comes after the back-off.
- A server that is down or dead: the cooldown already removes it from the partial count after 3 misses. That is the honest "full minus dead".
- Linked third-party hosts (cineverse, gdmirror children) when they are down: partial is correct.

## 4. Recommendations, ranked (not implemented)

1. Deploy the local `settleMs: null` (`multimovies.js:95`). Measured effect: 78 of 97 partials (80%) become full. For Pushpa 2 857598, 29 of 30 cut asks answered within 5 s (1 vega timeout), so its 0-row result goes too. Whether those answers carry the Telugu master is unverified.
2. Raise the phase cap from 5 s to about 12 s, keeping `budgetMs` 15 s (`:85`, `:87`, `:914`). Apply the cap from the ask start, not the call start, so bootstrap time is not taken off it. Target: the 15 step-cap partials. Basis: November times of 9.2-14.1 s. The apiServer grace (`apiServer.js:497`, `:1324`) already serves the Telugu primaries first, so a slower MM costs a late follow-up, not a blank screen. Measure comet and quantum first-answer times after step 1 before you choose the number.
3. Clear the partial label when a late heal completes the set. When every unheard server answers 2xx in the background (`multimovies.js:976-1003`), drop `partialError` on the cached entry (`apiServer.js:625`). Also let carried rows from a server that answered on an earlier run count as heard (`:1016`). Then a healed answer reads full on the same 5 min entry. Add a 0-row path: with no anchors, store the late rows under the title so the next cache read finds them.
4. Keep 429 and dead servers partial. On a plain-resolve 429, one retry after `Retry-After` is the most that is honest. Do not relabel these as full.

## 5. Fix applied (2026-12-19, local only, not deployed)

Recommendations 2, 3 and 4 are now in local code. Rec 1 (`settleMs: null`) was already local.

| Change | Where | Basis |
| --- | --- | --- |
| Per-server wait 5 s to 12 s, measured from when the asks go out. The embed page keeps its own 5 s cap (`bootstrapStepMs`) | `providers/multimovies.js` `_config.resolveStepMs`, cap timer after the bootstrap | 16 prod asks timed out at 5 s. Nov: vega 9.2 s, quantum 10.8 s |
| Phase also ends at `budgetMs` minus `masterReserveMs` (2.5 s, never more than half the budget). `budgetMs` stays 15 s | same, `budgetTimer` | Prod after-phase time with rows: median 1.06 s, p90 2.46 s, 101 of 110 runs within 2.5 s |
| A partial run reports "healed" when every unheard server answers 2xx late and its masters build | `providers/multimovies.js` late-heal block, `lib/mmhub/partialHeal.js` (new) | Rec 3 |
| apiServer drops `partialError` in place on the cached entry that holds the run's rows. It keeps the 5 min expiry. A 0-row run gets its late rows cached for 5 min, unlabelled | `apiServer.js` `partialHeal.onHealed` | Rec 3, 0-row case |
| No heal on 429, paused 429, throttle, timeout, 5xx or a master blip (in phase or late) | same | Rec 4 |
| APK twin: same wait, reserve and bootstrap cap. `resolveAll(onHealed = …)` reports a heal | `android/.../resolve/MultiMoviesResolver.kt` | Port |

Not done:
- Carried rows from an earlier run still do not count as heard.
- A 0-row run that heals with no rows does not write the empty cache.
- The APK `onHealed` has no caller yet. `OnDevice.keepLate` still marks late rows `incomplete`. Wiring needs `OnDevice.kt` and `StreamCache`, which were out of scope.

Evidence:
- `node --test test/*.test.js`: 1333 tests, 1333 pass, 0 fail. New files: `test/mmFullAfterHeal.test.js` (10 tests) and `test/mmPartialHealCache.test.js` (3 tests).
- `./gradlew :app:testDebugUnitTest --rerun`: 1012 tests, 0 failures, 9 skipped. New file: `MmFullAfterHealTest.kt` (7 tests).
- One live provider call at 10:16:25Z, 857598 (Pushpa 2), made directly with `getMultimoviesStreams`, not through a server. Result: all 11 asks answered in 3772 ms, a full answer, 2 rows in 5800 ms. One row has `te`. No heal was needed, so the heal path is **unverified** on live traffic.
