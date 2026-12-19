# ShowsSt canary second title, Saiyaara GD identity (2026-12-19)

## 1. ShowsSt canary

Before: the canary ran only Inception 27205. A `source: null` answer was `drift rule=empty` and wrote a ledger drift-fail. Old VM code started a host rediscover on it.

Now (`lib/selfheal/canary.js`):

- When the validation title comes back empty, ShowsSt runs a second title, 634649 (Spider-Man: No Way Home).
- Second title has rows: pass.
- Both titles answer HTTP 200 JSON `source: null` (`notListed`): state and kind `empty`, rule `upstream-empty`. No heal, no ledger write, next run +6 h. Log: `[canary] upstream-empty showsst titles=27205,634649 (no drift, no heal)`.
- Second title fails another way (for example ENOTFOUND): that failure is recorded with no heal. The tick stays at 2 resolves.
- `lib/selfheal/classify.js` `healRoute`: kind `empty` routes to `wait`.
- Other providers do not change: no second title, one validation title.

Why 634649: VM logs Dec 12 to 19 (`tr '\r' '\n' < F | grep -a '\[showsst\] (Got|No source)'`, per-title count): 634649 has 3 passes and 0 nulls. 27205 has 27 nulls and 2 passes.

## 2. Saiyaara (1241634) GD identity error

Prod 08:42:34 to 08:42:38, requests 65fa355f, d52844e9, bc1f6a22: `GD mirror IMDb identity not verified` x3.

| Check | Result |
|---|---|
| IMDb lookup on the VM | Worked. In request 65fa355f, insertunit uses the same `resolveImdbId('movie', 1241634)` (6 h in-process cache) and logged `runtime ok 1241634: 150m vs 150m`, `ok ... rows=1` at 08:42:34. |
| Live 1, 10:27:44Z, GD page `streams.theneozen.com/embed/movie/tt28037987` | HTTP 200, `FinalID = "tt28037987"`, `idType = "imdbid"`. This page passes the check. |
| Live 2, 10:28:03Z, `m1.multimovies.bar/api/search?q=Saiyaara` | 1 hit: `/movie/saiyaara-93876`, year 2025. |
| Where the error comes from | Only the start page (MultiMovies' GD server URL) or its redirect can raise this message. Nested pages catch errors as `linked-page`. |

Verdict: the GD link that MultiMovies lists for Saiyaara opens a page whose `FinalID` is not `tt28037987`. Our IMDb id is correct, and the `tt28037987` page passes. The rejection is correct, so the identity check does not change.

Not verified: the exact id in MultiMovies' GD link. That needs a GET of `/movie/saiyaara-93876`, a third live request, which was over the limit.

Change: the error now names both ids and the page (no query string):
`GD mirror IMDb identity not verified: page <FinalID>, TMDB <imdb|none> (<page>)`. The next case is readable from the log alone. The error class is unchanged: `explain()` gives `drift/unexpected` before and after.

## Tests

- New, failed first: 3 in `test/selfhealCanary.test.js`, 1 in `test/selfhealClassify.test.js`, 1 in `test/mmGdDirectory.test.js`. A 4th canary test (castletv keeps one title) passed before and after as a guard.
- `node --test test/*.test.js`: 1344 tests, 1344 pass, 0 fail.

## Open

- `providers/registry.js` (not in scope) still calls `noteDrift` for an empty Inception answer (MAINSTREAM_IDS). The ledger state can still read `drift` from the request path. That write does not count toward quarantine.
- `lib/runtime/providerVerdict.js` reads any canary state other than `ok` as failing or degraded. `empty` shows like `drift` did.
- Not deployed. The VM still runs the old canary.

## 3. Request path and verdict follow-up

Both open items from section 1 are closed.

- `providers/registry.js` `noteUpstream`: a ShowsSt answer of HTTP 200 JSON `source: null` (`notListed`) on the validation title writes no ledger drift. Log: `[heal] showsst upstream-empty on validation title 27205 (source null): no drift, no rediscover`. The rule uses the canary's `SECOND_TITLE`, so it covers the providers the canary covers: ShowsSt only.
- Still drift: an empty without `notListed`, a `notListed` empty from any other provider, and a classify-drift error (unexpected page shape).
- `lib/runtime/providerVerdict.js`: canary state `empty` gives verdict `upstream-empty`, not `failing` or `degraded`. Quarantine, an open breaker, and 5 or more current request misses still win. Rows served after the canary run give the normal metric verdict.
- Readers: only `GET /api/admin/status` `providers[].verdict` carries the verdict. No reader in `web/` or `android/` uses it.
- `web/lib/adminStatus.js` reads `canary.state`, not the verdict. `empty` shows as the warn badge `Canary: empty`. It does not fall through to an error. `docs/api/admin.md` line 53 does not list `empty`. Neither was edited.
- Caveat: ShowsSt marks any JSON with no `source.url` as `notListed`, including `{}`. The canary and the request path treat both as upstream-empty.

Tests: 4 new (3 in `test/upstreamBase.test.js`, 1 in `test/showsstSelfheal.test.js`). The changed upstreamBase test and the new verdict test failed first. `node --test test/*.test.js`: 1348 tests, 1348 pass, 0 fail. Not deployed.
