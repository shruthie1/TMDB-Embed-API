# Home rows: `recent` and `top10` contents (2026-12-19)

Contents only. Kinds, labels, order and `thin` are unchanged, so the APK gets this with no release.
Not deployed. The VM endpoint and the Vercel code both need a deploy before anything changes live.

## Languages

Both clients already send the viewer's languages as `?langs=` on `/api/rows/:kind`:
web `web/lib/earlyRows.js:61` and `web/lib/api.js:208`, APK `ui/common/Vms.kt:216` (`langs=` + `loadedFor`).
`parseLangs` (`web/lib/prefs.js`) turns an empty or junk value into the default `te,ta,hi,ml,kn`, so Telugu leads only when nothing is chosen.
The route cache key is `kind|langs` and the URL carries `langs`, so different selections never share an answer. No APK change is needed.

## `recent`

`recentlyAdded` (`web/lib/catalog.js`): `/discover/movie`, `region=IN`, `with_release_type=4|5`, `release_date` from 60 days ago to today, popularity order.
Tiers: each chosen language in the viewer's order, then other Indian languages (`INDIAN_LANGS` minus chosen), then any language.
A tier is asked only while the row is short. Titles dated after today are dropped.

Live, default langs, 2 TMDB requests: 34 Telugu in the window, row 30/30 Telugu, 0 future, 27/30 with backdrop.
If Telugu runs short, Tamil, Hindi, Malayalam and Kannada fill next, then mr, bn, pa, gu, or, as, then any language.

Sort is popularity, not date. By date the head was 0-vote micro releases (Micro Xerox, Dark Chocolate, Missing Meghana).
Page 1 by popularity has 4 zero-vote titles, all at position 6 or lower.

| # | title | lang | IN digital date | votes |
|---|---|---|---|---|
| 1 | DNK | te | 2026-12-10 | 3 |
| 2 | ENE Repeat | te | 2026-12-17 | 3 |
| 3 | Itllu Arjuna | te | 2026-12-11 | 6 |
| 4 | Aadarsha Kutumbam House No 47 | te | 2026-11-27 | 8 |
| 5 | Ranabaali | te | 2026-11-13 | 10 |
| 6 | Bhogi | te | 2026-12-10 | 0 |
| 7 | The Paradise | te | 2026-10-22 | 21 |
| 8 | 418 | te | 2026-11-20 | 13 |
| 9 | Summer Holidays | te | 2026-12-11 | 1 |
| 10 | Don't Trouble the Trouble | te | 2026-10-30 | 4 |

## `top10`

VM: `GET /api/rows-signal` (`routes/rowsSignal.js`, `lib/rowsSignal.js`, registered in `apiServer.js`).
Per title: `{type, id, asks, okLangs}`. `asks` is the 7-day sum from `request_title_day`.
`okLangs` holds the audio languages with `played_ok_at` in the last 14 days and `play_fails=0`, as TMDB codes, newest first.
`noPreferred` plays never set `played_ok_at`, so they do not count. Top 200 by asks. Rebuilt at most every 10 min.
`Cache-Control: public, max-age=300, s-maxage=600`. No IPs, devices, connections or providers. No provider call.
The SQL is in `lib/rowsSignal.js`, on its own read-only SQLite handle to `getStore().file`. `utils/store.js` has no per-title read for these tables.

Web: `web/lib/rowsSignal.js` fetches `${API_ORIGIN}/api/rows-signal`, the same origin `next.config.mjs` uses.
It uses a 1.5 s timeout, caches a success for 10 min and a failure for 60 s.
`lib/backend.js` is a client module, so it is not used here.
`rankBySignal` lifts titles that played well in one of the viewer's languages, more asks first. Everything else keeps its order.
No title is dropped. With no signal the pool order is returned unchanged. The `/api/rows/top10` cache and `s-maxage` drop to 600 s.
TMDB pages stay cached 6 h upstream, so a rebuild costs no TMDB call.

Vote floor: 15 for every language, plus one extra page for the first chosen language at 10.
10 is the floor the `te` rail (`languageRow`) already ships with. Ranabaali has 10 votes.
The extra page returned 20 of 21 Telugu candidates (live). Lowest votes in the row: Dacoit 11, Ranabaali 10.

Live, default langs, signal unreachable (fallback path), 3 TMDB requests: 30 titles, te 9, ta 9, hi 8, ml 3, kn 1. 0 future, 30/30 with backdrop.

| # | title | lang | release | votes |
|---|---|---|---|---|
| 1 | Ranabaali | te | 2026-10-15 | 10 |
| 2 | Scene | ta | 2026-11-05 | 49 |
| 3 | Ramayana: Rise of a Legend | hi | 2026-11-05 | 101 |
| 4 | Bethlehem Kudumba Unit | ml | 2026-08-21 | 52 |
| 5 | Toxic | kn | 2026-08-26 | 91 |
| 6 | Peddi | te | 2026-06-03 | 78 |
| 7 | Blast | ta | 2026-05-28 | 81 |
| 8 | Drishyam: The Conclusion | hi | 2026-10-01 | 34 |
| 9 | Khalifa: The Ruler | ml | 2026-08-20 | 16 |
| 10 | The Paradise | te | 2026-09-23 | 21 |

Hero (APK `Vms.kt:293`, `heroPool` keeps titles with a backdrop, takes 6): top10 has 10/10 backdrops in its first 10, recent 20/20 on page 1. The hero gets valid items.

## Tests

- `node --test test/*.test.js`: 1397 pass, 0 fail. New: `test/rowsSignal.test.js` (6).
- `cd web && npx vitest run`: 157 files, 1462 pass, 0 fail. New: `web/test/homeRowsContent.test.js` (14).
  Two old assertions on the `recent` query moved to the new one (`searchAll.test.js`, `catalogReliability.test.js`).

## Not verified

- Signal on real data: the local store has 0 rows in `request_title_day` and 0 `played_ok_at`. VM was not touched.
  The local route answered HTTP 200, `available:true`, 0 titles.
- Ranking with a live signal: covered by unit and route tests only.
- Ranabaali leads `top10` because the extra page adds it at popularity 8, above Peddi at 6. The ordering rule (popularity, turns by language) is today's rule, but the pool is larger. So "today's order" without a signal means today's rule on the new pool.
- On the home page, `recent` comes before `top10` and claims shared titles first. Ranabaali, The Paradise and 418 then show in `recent`, not `top10`.
- Contract `recent` keeps `sort: primary_release_date.desc` (contract not touched). See All ignores it for row pools, but the browse filter shows that sort.
- Legacy kind `trending` shares the pool, so it also gets the floor-10 page. It does not use the signal.
