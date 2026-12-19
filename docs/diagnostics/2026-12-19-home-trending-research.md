# Home page: latest and trending for Telugu-first viewers (research, 2026-12-19)

Read-only research. No code changed. Measured with 8 TMDB requests (script below).

## Answer first

The APK plans its rows from the bundled contract only. The server decides what each row contains.
So row contents, ranking and filters change without a release. Row kinds, labels, order and `thin` need a release.

Top 3 changes that need no APK release:

1. `recent`: query digital releases in India (`region=IN`, `with_release_type=4|5`, `release_date` last 60 days) and put Telugu first. Today it leads with Hindi and has 4/20 Telugu.
2. `top10` and `te`: rank titles that our users asked for and played in Telugu in the last 7 days above TMDB popularity. Read our own tables, no provider resolve.
3. `te`: put titles that are on an Indian OTT app (`flatrate`, `watch_region=IN`) at the head. Today the row has no OTT filter.

## 1. Current state

Row plan, both clients: `web/lib/contracts/discovery.v1.json` (74 lines).
Order: `continue`, `recent`, `series`, `top10`, then per chosen language `{code}` and `series-{code}`, then 5 genre rows (28, 53, 35, 10749, 10751), then `list`, `upcoming`. A recommendation rail goes after `series` (`personalizedAfter`).

- Web: `web/lib/homeRows.js:12-35` builds the plan from the JSON, `web/app/page.jsx` renders it.
- APK: `android/app/build.gradle.kts:27-30` copies the JSON into `BuildConfig.DISCOVERY_CONTRACT` at build time. `data/DiscoveryContract.kt:20-23` parses it and requires `version == 1`. `ui/common/Vms.kt:65-79` (`HomeRows.plan`) builds rows from it. No remote contract fetch exists (grep for a contract endpoint: 0 hits).
- Contents: `web/app/api/rows/[kind]/route.js` calls `buildHomeRow` (`web/lib/catalogRows.js:8-26`). APK calls `/api/rows/$kind?langs=...` (`data/Api.kt:370`, `Vms.kt:216-219`).

Cache: route cache fresh 6 h (`TTL_SEC.DISCOVERY`, `web/lib/ttl.js`), last-good kept 48 h on failure (`catalogResult.js:78`). Each TMDB URL cached 6 h (`catalogResult.js:24`). `Cache-Control: s-maxage<=21600, stale-while-revalidate=3600`.

TMDB queries (no `language` param anywhere, so titles come back in English; `LANGS` default order te, ta, hi, ml, kn):

| kind | function | query | order |
|---|---|---|---|
| `recent` | `recentlyAdded` catalog.js:162 | `/discover/movie`, `watch_region=IN`, `with_watch_providers=8\|119\|2336\|232\|237\|309\|532\|350\|482\|515`, `flatrate`, `with_original_language=<langs>`, `primary_release_date` last 180 d (540 d if <8), `vote_count.gte=3` | `primary_release_date.desc`, no language interleave |
| `top10`, `trending` | `trendingIndia` catalog.js:87 | `/discover/movie` pages 1-2, langs, `primary_release_date` last 400 d, `vote_count.gte=15`; fallback `/trending/movie/week` if <6 | popularity, then round-robin by language |
| `series` | `ottSeries(langs)` catalog.js:253 | `/discover/tv` same OTT filter, `first_air_date` 2022-01-01..today, `vote_count.gte=3`, `without_genres=10766\|10767\|10764\|10763`, up to 2 pages, then `/tv/{id}` per candidate to drop >80 episodes | popularity |
| `te` | `languageRow` catalog.js:186 | `/discover/movie` pages 1-2, `te`, `primary_release_date` last 730 d, `vote_count.gte=10`, no OTT filter; fill with all-time popular | popularity |
| `series-te` | `ottSeries('te')` | as `series`, one language | popularity |
| `genre-N` | `genreRow` catalog.js:212 | langs, genre, last 5 years, `vote_count.gte=10`, 2 pages | popularity, language interleave |
| `upcoming` | `comingSoon` catalog.js:230 | langs, `region=IN`, `primary_release_date` tomorrow..+180 d | date asc |

### What reaches the APK without a release

| change | release? | why |
|---|---|---|
| Titles, filters, sort, sources of an existing kind | No | server builds them per request |
| Hide a row | No, if it returns 0 titles with status `empty` | `Row.shown` hides when titles < `thin` (Vms.kt:51-56) |
| New kind, new label, new order, `thin`, `personalizedAfter` | Yes | compiled into BuildConfig |
| Remove a kind (404) | Do not | APK marks it `error` and `shown` stays true: an error row with retry (Vms.kt:53, 232-238) |

The APK does not ignore unknown kinds. It never sees one, because it only asks for kinds in its bundled plan. A server-sent contract would need a release first.
Hero pool on APK uses `top10`, `recent`, `series` (Vms.kt:293), so changing those three also changes the hero.

## 2. Quality today (8 TMDB requests, 2026-12-19, HTTP 200 each)

Command: `node scratchpad/probe.mjs` (reads `TMDB_V3_KEY` from `web/.env.local` at runtime, never printed). Langs = default te,ta,hi,ml,kn.

| query | results | Telugu | future dates | dates | notes |
|---|---|---|---|---|---|
| `recent` | 20 (total 77) | 4 | 0 | 2026-10-02..12-16 | First title Hindi (Chor Nikal Ke Bhaga 2). First Telugu at position 5 (DNK). |
| `top10` p1+p2 | 40 (total 82) | 5 | 0 | 2025-12-05..2026-11-05 | Interleave puts Peddi first, then Telugu runs out after 5 rounds. Ranabaali (te, 2026-10-15) missing: 10 votes < 15. |
| `te` p1 | 20 (total 47) | 20 | 0 | 2025-01-09..2026-10-22 | Good, but MAD 2 (2025) and HIT 3 sit in the top 10. No OTT check. |
| `series-te` | 18 (total 18) | 18 | 0 | 2022-06-02..2026-07-02 | Pool is tiny. Top 3 are 2023 shows. Only 1 title from 2026. |
| `/trending/all/day` | 20 | 0 | 0 | | 14 English, 2 Hindi. Useless for Telugu, as `catalog.js:88-91` says. |
| `te` digital, `region=IN`, `with_release_type=4\|5`, last 60 d | 20 (total 34) | 20 | 0 | 2026-10-22..12-17 | DNK 12-10, ENE Repeat 12-17, Itllu Arjuna 12-11, Ranabaali 11-13. Returned date is the OTT date. |
| `te` flatrate IN, last 90 d, popularity | 19 (total 19) | 19 | 0 | 2026-09-23..12-11 | Same titles, ordered by popularity. |

No row returned a future title. "Available to play" cannot be judged from TMDB: flatrate only says a licensed app has it, not that our providers resolve it.

## 3. Online sources

| source | cost and auth | limit | terms | India / Telugu |
|---|---|---|---|---|
| TMDB discover, now_playing, trending | Free key (have one) | No daily cap. CDN limit about 50 req/s and 20 connections per IP, 429 over it (staff forum) | Non-commercial free. Commercial needs written agreement. Must show TMDB logo and notice. Cache no longer than 6 months | Best fit. `with_original_language=te`, `region=IN`, `with_release_type=4\|5` give dated OTT arrivals (measured). `/trending` is global, region ignored |
| TMDB watch/providers (JustWatch data) | Same key | Same | Must credit JustWatch or TMDB may revoke access | `watch_region=IN`, `flatrate`, 10 provider ids already in `prefs.js:21` |
| Trakt trending, anticipated | Free app Client ID (`trakt-api-key`) | GET 1000 per 5 min | API terms; commercial use needs approval | `?countries=in&languages=te` filters are documented. Telugu volume on Trakt is unmeasured and probably thin. Not called |
| OMDb | Free key | 1000/day free; Patreon from $1/mo raises it | Non-commercial only | Ratings only. No trending, no India release data. Low value |
| Watchmode | Free key | 2500 credits/month | Non-commercial free, credit required | Daily "new on service" feeds. India coverage not confirmed. Not called |

Not used: JustWatch site and IMDb charts. They have no public API and their terms forbid scraping.

Attribution gap: grep for "justwatch" and "This product uses the TMDB" in `web/app`, `web/components`, APK sources found 0 hits. The OTT rows already use JustWatch data, so a credit is owed today.

## 4. "We can play it" signal from our own data

Tables (server SQLite, `utils/store.js`):
- `request_title_day(day, title, hits)`, key `type:tmdbId:season:episode` (`lib/metrics/history.js:364`), 30 days.
- `source_stats`: per title + provider, `played_ok_at`, `play_failed_at`, `play_fails`, `audio_lang` (store.js:45-63).

Proposal, no provider resolve at home-page time:
1. API server keeps a small in-memory map, rebuilt every 10 min from SQLite: `tmdbId -> { teOkAt: latest played_ok_at where audio_lang='te', asks7d: sum(hits) last 7 days }`. One indexed query each, cheap.
2. Expose it read-only, e.g. `GET /api/playable?type=movie` returning ids only (no user data).
3. `/api/rows/:kind` fetches it once per 10 min (own cache), then re-ranks: titles with `teOkAt` in last 14 days first, then by `asks7d`, then TMDB order. Never drops a title, so a cold map changes nothing.
4. The daily play counts another agent is building can replace `asks7d` when ready.

Unverified: whether the Next.js `/api/rows` runs on the same host as the API server. `catalog.js:8` says the web deploys to Vercel. If so, step 2 is a network call; keep it cached and time-boxed so a slow API leaves TMDB order.

## 5. Proposed home page (Telugu-first)

| # | row (kind) | source | TTL | APK release? |
|---|---|---|---|---|
| 1 | Continue watching (`continue`) | local | n/a | No |
| 2 | New on OTT (`recent`, repurposed) | `/discover/movie` `region=IN`, `with_release_type=4\|5`, `release_date` last 60 d, `with_original_language=<langs>`, sort `release_date.desc`, interleave te first; widen to 120 d if <8 | 6 h | **No** |
| 3 | Popular now (`top10`) | `trendingIndia` pool, re-ranked by our 7-day Telugu plays and asks; lower vote floor to 5 for te | 6 h, play map 10 min | **No** |
| 4 | Telugu movies (`te`) | head: flatrate IN last 120 d by popularity; tail: current 2-year pool | 6 h | **No** |
| 5 | Series to start (`series`) / Telugu shows (`series-te`) | add shows with an episode aired in last 90 d (`air_date.gte`) first; then current pool | 6 h | No |
| 6 | Other language rows, genres, My list | unchanged | 6 h | No |
| 7 | Coming soon (`upcoming`) | add Telugu digital dates next 30 d (`with_release_type=4`, `region=IN`) | 6 h | No |
| new | "Watched by others this week" (kind `ours`) | our play map only | 10 min | Yes |
| new | "In theatres" (`now_playing`, `region=IN`, te) | TMDB | 6 h | Yes. Low value: not playable yet |

Note: `recent` label is "Recent movies streaming in India". The new query still fits that label, so no release is needed for row 2.
Old APKs keep working because kinds and response shape do not change.

## Not verified

- Trakt, Watchmode India/Telugu coverage: docs only, no calls.
- The `series` (all langs) and `/tv/{id}` soap filter were not re-measured (budget of 8 requests).
- Real play success for any title above: no provider calls by scope.
- Current `source_stats` and `request_title_day` row counts: no VM access.

Sources: [TMDB API terms](https://www.themoviedb.org/api-terms-of-use), [TMDB discover-movie](https://developer.themoviedb.org/reference/discover-movie), [TMDB region support](https://developer.themoviedb.org/docs/region-support), [TMDB watch providers](https://developer.themoviedb.org/reference/tv-series-watch-providers), [TMDB rate limits forum](https://www.themoviedb.org/talk/654330c83e01ea00c6900d74), [Trakt filters](https://developer.trakt.tv/docs/filters), [Trakt rate limit issue](https://github.com/trakt/trakt-api/issues/220), [Watchmode key](https://api.watchmode.com/requestApiKey), [OMDb free tier](https://freeapi.watch/omdb/).
