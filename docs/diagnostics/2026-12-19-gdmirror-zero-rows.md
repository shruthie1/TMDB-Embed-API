# gdmirror: 0 rows on user requests, canary passes (2026-12-19)

Root cause: the MultiMovies catalogue search drops new titles. GD mirror never
gets a server URL, so it answers notListed and the API logs "returned 0 streams".
The canary uses RRR (2022), an old title, so it never hits the bug.

## Prod requests today (VM1, pm2 out/error logs, read at 09:54Z)

Command: `tr '\r' '\n' < tmdb-embed-api-{out,error}.log | grep -a -i -E "gd ?mirror|gd directory"`

| Time (UTC) | Req | TMDB id | Title | Outcome | Duration |
|---|---|---|---|---|---|
| 04:17:46 | 4ea7d34c | 1384528 | O.M: Operation Mole (2026, ta) | timeout. `[mm] site down m1.multimovies.bar The user aborted a request.` | 16 s |
| 04:52:28 | 6ff9e8ab | 1384528 | same | 0 rows (notListed) | 2034 ms |
| 06:19:06 | 9399cf47 | 1384528 | same | 0 rows | 3103 ms |
| 06:19:34 | 6cae68e2 | 1384528 | same | 0 rows (cached) | 10 ms |
| 08:04:28 | 8ee370a9 | 656908 | Ramayana: Rise of a Legend (2026, hi) | 0 rows | 3179 ms |
| 08:42:31 | 65fa355f, d52844e9, bc1f6a22 | 1241634 | Saiyaara (2025, hi) | `GD mirror IMDb identity not verified` x3 | about 3 s |
| 08:45:37 | 2538568d | 1384528 | O.M | 0 rows | 2832 ms |
| 08:48:02 | fa561734 | 656908 | Ramayana | 0 rows | 2454 ms |
| 08:58:46 | 1c2e5c79 | 1384528 | O.M | 0 rows (cached) | 16 ms |

11 gdmirror runs: 7 empty, 3 identity errors, 1 timeout. Canary 09:08:54 to
09:09:09: `pass gdmirror rows=5 telugu_ok=1` on 579974 (RRR).

In both the VM and local code, an empty array only comes from the notListed
branch in `providers/gdmirror.js`. `resolveLinked` throws when it finds nothing.
So all 7 empty runs mean the catalogue read gave no GD mirror server.

## Hypotheses

| Hypothesis | Result |
|---|---|
| Title not on MultiMovies | Rejected. Search finds both titles (probe 3). |
| Different path (hub vs direct) | Rejected. One path: `page.read`, then `resolveLinked`. |
| Timeout or budget cut | 1 of 11 (04:17, catalogue site aborted). |
| Unlisted directory host skip (Finding 9) | 0 of 11. The 7 empty runs stop before the directory page. The 3 identity errors happen inside `gdDirectory.links`, which runs only on a listed host. |
| Parser or format drift | Confirmed. The catalogue search reply changed format. Details below. |

## Live checks from the laptop (3 in total, no newtv, no GD host)

1. 09:55:36Z: `node probe1.js 1384528` runs `page.read` without an IMDb id. Result: `notListed:true`, 4848 ms.
2. 09:55:44Z: `node probe1.js 1384528 tt34515768` with the IMDb id. Result: `notListed:true`, 2465 ms. The IMDb id is not the cause.
3. 09:56:01Z: three GETs to `m1.multimovies.bar/api/search`:
   - `Operation Mole`: 1 hit, `/movie/o-m-operation-mole`
   - `OM Operation Mole`: 0 hits
   - `Ramayana`: 3 hits, including `/movie/ramayana-rise-of-a-legend`

## Cause

1. `jsonCandidates` in `lib/mmhub/page.js` accepted only paths that end in a
   numeric id, `-\d+`. New titles have no suffix, so every one was dropped as
   notListed. RRR is `/movie/rrr-10105`, which is why the canary passes.
2. `searchQueries('O.M: Operation Mole')` gives `OM Operation Mole` and `OM`.
   Removing the dots makes `OM`, a word the site does not have.

This also affects every other `page.read` user for new titles: the MultiMovies
hub observe, cineverse, nexus and hubcloud.

## Fix

- `lib/mmhub/page.js`:
  - `jsonCandidates` accepts paths with or without the numeric suffix.
  - `searchQueries` adds the part after the separator, but only when the head
    lost punctuation inside a word.
  - The page ID proof (`provesId`) still decides which page is accepted.
- `providers/gdmirror.js` logs the empty reason:
  - `[gdmirror] <id> not listed: MultiMovies catalogue has no page for the title`
  - `... page <path> has no GD mirror server`
- New tests: 4 in `test/mmHubPage.test.js` and 1 in `test/mmNewProviders.test.js`.
  All 5 failed first, then passed.

## Not verified

- The fix has not run against the live site. I had already used the limit of 3
  live requests. Not checked: whether the title pages
  `/movie/o-m-operation-mole` and `/movie/ramayana-rise-of-a-legend` pass the
  ID proof and list GD mirror. Next step: one `page.read` per title after deploy.
- Saiyaara (1241634): the GD directory page uses `idType=imdbid` with a
  `FinalID` that did not match. It could also be that `resolveImdbId` returned
  null on the VM. TMDB gives `tt28037987` today. I could not check without a
  request to the GD host.
- The HTML search fallback (`titleLinkPatterns` in `routes/resolve-config.json`
  and `DEFAULTS`) still requires `-\d+`. It runs only when the JSON search
  fails. I did not change it.
- The VM runs older code, but `gdmirror.js`, `gdDirectory.js` and `page.js` match
  local byte for byte (diff = 0 lines). The same bug is live.
