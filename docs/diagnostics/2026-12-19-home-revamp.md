# Home revamp: India OTT arrivals and the viewer's languages (2026-12-19)

Contents only. Kinds, labels, order and `thin` are unchanged, so the APK gets this with no release.
The APK does not compute row contents: it calls `/api/rows/:kind?langs=` and only dedupes (`Vms.kt` `HomeRows.dedupe`). No Android file changed.
Not deployed. Prod changes only after a Vercel deploy.

## Answer first

- Ramayana (656908) is on prod home today, but only in `top10` (#1) and only when Hindi is selected. It is never in `recent`, the first catalogue row.
- Cause: `recent` asked languages one after another. 34 Telugu arrivals filled all 30 places, so Hindi was never asked. Live `recent` for te,ta,hi,ml,kn: 30 of 30 Telugu.
- The same rule hid other India hits this week. Chor Nikal Ke Bhaga 2 (Netflix India #2) and Prahaar were in no row. The vote floors (15 in `top10`, 10 in the language rail) dropped them at 9 and 6 votes.
- `series` ignored the language order: 13 of the first 15 were Hindi, mostly 2022 to 2024.
- After the change, local, te,ta,hi,ml,kn: Ramayana is `recent` #3, seen in the browser. Each chosen language gets a share: te 8, ta 8, hi 7, ml 6, kn 1.
- With `langs=te` only, Ramayana stays out of every row. Rows follow the selected languages.

## 1. Measured before (prod, https://chtrm2.vercel.app, 2026-12-19 ~17:00 IST)

Command: `node scratchpad/home/fetchlive.mjs https://chtrm2.vercel.app <langs> live-<x>.json`, one GET per kind, all HTTP 200 `success`.
Shown position = the real `web/lib/homeRows.js` `dedupeRows` on the fetched rows (`npx vite-node scratchpad/home/where.mjs`).

| title (TMDB id, lang) | why it trends | te,ta,hi,ml,kn raw | shown | hi shown | cause when absent |
|---|---|---|---|---|---|
| Ramayana (656908, hi) | JioHotstar 12-17, TMDB trending/day #9 | top10 #1, hi #1, genre-28 #3 | top10 #1 | recent #1 | `recent`: Telugu tier fills 30, hi never asked |
| Chor Nikal Ke Bhaga 2 (1417487, hi) | Netflix India #2 (FlixPatrol), trending/day #11 | absent | absent | recent #2 | `recent` tiers; 9 votes < 15 (`top10`) and < 10 (`hi`) |
| Prahaar (1081010, hi) | Netflix India #4 | absent | absent | recent #6 | same, 6 votes |
| O.M: Operation Mole (1384528, ta) | Netflix India #1 | ta #2, genre-28 #2 | ta #1 | n/a | `recent` tiers; 13 votes < 15 (`top10`) |
| Nayyi Navelli (1654581, hi) | Prime Video India #1 | hi #2 | hi #1 | recent #3 | `recent` tiers; 10 votes < 15 |
| Jailer 2 (1234139, ta) | Prime Video India #3 | top10 #11, ta #4 | top10 #9 | n/a | not missing |
| Bhogi (1450342, te) | Prime Video India #2 | recent #6 | recent #6 | n/a | not missing |
| Aakasamlo Oka Tara (1322273, te) | Netflix 12-18 | absent | absent | n/a | TMDB has no IN digital date and no IN provider; 3 votes |

TMDB facts (`node scratchpad/home/probe2.mjs`, 5 requests): Ramayana 102 votes, popularity 105, IN `3@2026-11-05, 4@2026-12-17`, JioHotstar `ads`. CNKB2 9 votes, popularity 42, IN `4@2026-12-17`, Netflix flatrate.

## 2. Industry standard and allowed signals

How Indian OTT apps and aggregators build home rails:
- Netflix, Prime Video, JioHotstar, ZEE5 show "Top 10 in India today" from their own viewing. FlixPatrol republishes those per platform. Ormax StreamView ranks the top 50 OTT titles in India each week by viewers (30+ minutes watched).
- "New on <app>" and "New releases" rails list arrivals of the last 1 to 2 weeks, by app.
- Language rails ("Popular in Telugu") follow the viewer's chosen languages in order.
- "Because you watched" comes from the viewer's own history. Chitram has it (`rec-personal`).
- JustWatch India "New" and "Popular" lists rank by its own clicks per country.

Signals we may use:

| signal | use | stable? | terms |
|---|---|---|---|
| TMDB discover `region=IN`, `with_release_type=4\|5`, `release_date` window, `with_original_language`, `sort_by=popularity.desc` | `recent`, `top10` fresh page, language rail head | Yes. Returns the IN digital date | Free non-commercial. Show the TMDB logo and notice |
| TMDB `trending/movie/day\|week` | Not used | Global; `region` ignored. Page 1 today: 2 of 20 Indian (Ramayana #9, CNKB2 #11), both already head the Hindi pool by popularity | Same as TMDB |
| TMDB watch providers (JustWatch data), `watch_region=IN` | `series` rows (already) | Yes | Must credit JustWatch, or TMDB may revoke access |
| Our play counts (`/api/rows-signal`) | `top10` re-rank (already) | Ours | n/a |
| FlixPatrol, Ormax, JustWatch site, IMDb | Not used | No API | Their terms forbid scraping. Used here only to name titles to check, via news search |

Attribution gap (known, not fixed here): no "This product uses the TMDB API" notice and no JustWatch credit in `web/app`, `web/components` or the APK.

## 3. Row plan

| row (kind) | content | window | floor | cap | change |
|---|---|---|---|---|---|
| Continue watching | local | n/a | n/a | 10 | none |
| `recent` "Recent movies streaming in India" | IN digital arrivals, all chosen languages asked at once, take turns in viewer order, each by popularity. Then other Indian languages, then any, while short | 60 days | popularity >= 3 to take a turn; lower titles go after all notable ones | 30 | **changed** |
| `series` | OTT series, now take turns by viewer language | since 2022 | 3 votes, soap filter | 30 | **changed** (interleave) |
| `top10` "Popular picks in your languages" | 400-day pool (15 votes; first language 10) plus fresh IN arrivals of 30 days with popularity >= 10 and no vote floor. Popularity, turns by language, then the play signal | 400 d / 30 d | see left | 30 | **changed** (fresh page) |
| `{code}` "Popular X movies" | head: that language's IN arrivals of 60 days, popularity >= 3; then the 2-year pool | 60 d / 2 y | 3 popularity / 10 votes | 30 | **changed** (head) |
| genres, `series-{code}`, `upcoming`, My list | as before | | | | none |

Dedupe: a title shows once, in the first row in plan order that has it. A fresh trending title now lands in `recent` (row 2), its strongest visible place, instead of `top10` (row 4) or nowhere. The hero still reads raw `top10`, so it still leads with the top popular titles.

Contract: not changed. A "Trending in India" or "New on <app>" kind, or a new order, would need an APK release. Old kinds keep working because none was removed.

## 4. Code

- `web/lib/catalog.js`: `indiaDigitalUrl` (one URL shared by `recent` and the language rail head, so the 6 h cache serves both), `notableFirst`, `recentlyAdded` (parallel chosen languages), `trendingIndiaPool` (fresh page), `languageRow` (head), `ottSeries` (interleave). New constants `RECENT_NOTABLE_POPULARITY=3`, `TOP10_FRESH_DAYS=30`, `TOP10_FRESH_POPULARITY=10`.
- TMDB cost per build: `recent` 5 first pages in parallel for 5 languages (was 1 to 2 in series); `top10` 4 (was 3); each language rail 3 (was 2; the extra one is `recent`'s cached page).
- Outage (review M1): TMDB down now costs one parallel round, 5 requests, status `error`. The 8 s deadline still holds.

## 5. Tests

- New `web/test/homeRevamp.test.js` (10). Written first: 7 failed, 3 passed, before the code change.
  Fixture: Ramayana (hi, IN digital 2 days ago, popularity 105, 101 votes), CNKB2 (9 votes), 34 Telugu arrivals.
  Proves: Ramayana in `recent` first 5 for te,ta,hi,ml,kn and #1 for `hi`; after the real `dedupeRows` it shows once, in `recent`, for both.
- `web/test/homeRowsContent.test.js`: 3 tests moved to the new rule (parallel languages; outage = 5 requests, not 1).
- `cd web && npx vitest run`: 164 files, 1522 pass, 0 fail.
- Gradle not run: no Android file changed.

## 6. After (local `next dev -p 3517`, same langs, live TMDB)

| title | te,ta,hi,ml,kn shown before → after | hi shown before → after |
|---|---|---|
| Ramayana | top10 #1 → **recent #3** | recent #1 → recent #1 |
| Chor Nikal Ke Bhaga 2 | absent → recent #8 | recent #2 → recent #2 |
| Prahaar | absent → recent #24 | recent #6 → recent #6 |
| O.M: Operation Mole | ta #1 → recent #7 | n/a |
| Nayyi Navelli | hi #1 → recent #12 | recent #3 → recent #3 |
| Jailer 2 | top10 #9 → recent #11 | n/a |
| ENE Repeat | recent #2 → recent #6 | n/a |
| Bhogi | recent #6 → recent #22 | n/a |
| Aakasamlo Oka Tara | absent → absent | n/a |

Row heads, te,ta,hi,ml,kn, after dedupe:
- `recent` before: DNK, ENE Repeat, Itllu Arjuna, Aadarsha Kutumbam, Ranabaali (all te).
  After: DNK (te), Scene (ta), Ramayana (hi), Bouma (ml), Premada Oorali (kn), ENE Repeat, O.M: Operation Mole, Chor Nikal Ke Bhaga 2, Aaram, Itllu Arjuna.
- `series` before: Call Me Bae, Chumbak, Gram Chikitsalay, The Trial, Bads of Bollywood (all hi). After: Mansion 24 (te), Suzhal (ta), Call Me Bae (hi), Poacher (ml), Akka (ta).
- `top10` shown: 27 → 13 titles (thin is 4). Its fresh titles now show in `recent` above it. Head after: Toxic, Bethlehem Kudumba Unit, Blast, Khalifa, Balan, Peddi.

Browser: Playwright (global MCP, Chrome), `http://localhost:3517/`, default languages. Row 1 "Recent movies streaming in India" shows DNK, Scene, Ramayana, Bouma, Premada Oorali, ENE Repeat, O.M.
Screenshots: `scratchpad/home/home-local-viewport.png`, `home-local-rows.png`, `home-local-full.png`.

## Not verified

- Prod: not deployed. The before numbers are prod; the after numbers are local dev with live TMDB.
- The viewer's own client, languages and cache age. If they chose only Telugu, Ramayana stays absent by design.
- APK: not run on a device. No APK change; it reads the same route.
- `series`: the combined pool is 2 pages by popularity, so it held only 1 Telugu show today. Interleave cannot add shows the pool lacks. `series-te` covers Telugu.
- `top10` after dedupe holds older titles (review M5). Making `top10` keep its titles needs `ranked` in the contract and an APK release.
- Popularity floors (3 and 10) are set from one day of data.
- Aakasamlo Oka Tara: no TMDB signal reaches it. Only TMDB data or our play counts can fix that.
- TMDB/JustWatch attribution is still missing.

Sources: [TMDB API terms](https://www.themoviedb.org/api-terms-of-use), [TMDB discover-movie](https://developer.themoviedb.org/reference/discover-movie), [FlixPatrol Netflix India](https://flixpatrol.com/top10/netflix/india/), [FlixPatrol Prime India](https://flixpatrol.com/top10/amazon-prime/india/), [Ormax StreamView](https://www.ormaxmedia.com/tags/ott.html), [Sacnilk OTT releases Dec 14-20](https://www.sacnilk.com/news/new-ott-releases-this-week-december-14-to-20-2026-ramayana-chor-nikal-ke-bhaga-2-aakasamlo-oka-tara-and-more), [IWMBuzz OTT releases Dec 16-20](https://www.iwmbuzz.com/digital/news-digital/ott-releases-this-week-december-16-20-2026-hindi-south-english-titles-to-watch-across-netflix-jiohotstar-more/2026/12/16).
