# APK: MultiMovies "now full" and drift on the Play path (2026-12-19)

## 1. MultiMovies "now full" is wired

`MultiMoviesResolver.resolveAll(onHealed = ...)` now has a caller. `OnDevice.resolveMultiMovies`
passes `onHealed` to the new `keepHealed`. That calls the new `StreamCache.healDevice`.

Server twin: `lib/mmhub/partialHeal.js` and the heal handler in `apiServer.js` (about line 697).
The device mirrors it:

- The kept MultiMovies slot that holds one of the heal's anchor urls loses its partial mark in place.
- Every row stays. No row keeps `incomplete`. Late rows the slot lacks join it.
- The slot keeps its end (5 min for a partial answer). A joined row's earlier url expiry can only shorten it.
- No heal for a missing slot, a complete slot, a slot from another config fingerprint, or a slot
  without an anchor (another answer replaced it).
- No heal under a replaced config (`config.ifCurrent(lease)`, as `keepLate` does).
- A 429, a timeout, a 5xx or a failed late master never calls `onHealed` (resolver rule, `MmFullAfterHealTest`).
  So those answers stay partial.

The heal runs through `resolveMultiMovies`, so Play, prewarm, partial refresh and Check all get it.

Known gap: if the late answers land before `keep()` stores the first answer, the heal finds no
anchor and does nothing. The slot then stays partial until the next Play refreshes it.
Not seen in tests. The late asks wait at least the slow server's answer time.

## 2. Drift on launchAll: already handled, no code change

The premise did not reproduce. Commit `a0450ab` (2026-12-19 15:46 IST) already gives
`launchAll` an `Outcome` per provider. `guarded` puts the drift on it. `PlayerVm.launchOutcome`
reports it as `error` with `drift: <reason> (<fields>)`.

`LaunchAllDriftTest` passed 4 of 4 against the unchanged `OnDevice.kt`:

- Play (`launchAll`) and Check (`providerCheck` over `resolveAll`) both carry the drift.
- A prewarm that drifted is not reused as an empty answer. Play resolves again and reports the drift.
- A second Play of the same title still reports the drift.

Both paths share one policy: drift counts toward the breaker (`guarded` then `countFailure`).
After 3 drifted titles, Play skips the provider and says "Vidrift paused, try in N min" (`skipped`).
Check passes `fresh = true`, so it skips the breaker and still reports the drift.
That difference applies to every failure, not only drift. I made no change.

Decision for the user: should a drift pause the provider (today, same as any failure), or skip it once?

## Files

- `android/app/src/main/java/com/chitram/app/resolve/OnDevice.kt`: `onHealed` wiring, `keepHealed`.
- `android/app/src/main/java/com/chitram/app/resolve/StreamCache.kt`: `healDevice`.
- `android/app/src/test/java/com/chitram/app/MmHealCacheTest.kt` (new, 6 tests).
- `android/app/src/test/java/com/chitram/app/LaunchAllDriftTest.kt` (new, 4 tests).
- `android/app/src/test/java/com/chitram/app/AuditFixes1219Test.kt`: the late-row test now expects
  the slot to turn complete. Before, it asserted that the slot stays partial.

## Verification

Rung: unit tests and a debug build. No device run, so behaviour on a phone is `unverified`.

- Red first: before the wiring, `MmHealCacheTest.everyUnheardServerAnsweringLaterMakesTheKeptAnswerComplete`
  failed with `TimeoutCancellationException: Timed out waiting for 5000 ms` (the slot never turned complete).
  The 429, 503 and failed-master cases passed. They must stay partial.
- Other agents ran gradle in `android/` at the same time, and runs there failed with "Could not write XML
  test results". So the full runs used a copy of the working tree in the session scratchpad
  (`cmp` showed the 5 changed files are byte-identical).
- `./gradlew :app:testDebugUnitTest`: BUILD SUCCESSFUL. Result XML: 99 suites, 1032 tests, 0 failures,
  0 errors, 9 skipped. Per class: MmHealCacheTest 6/6, LaunchAllDriftTest 4/4, MmFullAfterHealTest 7/7,
  AuditFixes1219Test 8/8.
- `./gradlew :app:assembleDebug`: BUILD SUCCESSFUL, `app-debug.apk` 22,366,288 bytes.
