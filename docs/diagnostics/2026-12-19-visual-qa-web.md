# Web visual QA (2026-12-19)

Prod: https://chtrm2.vercel.app (fdde276). Local: `next build` + `next start -p 3277`
with today's uncommitted changes. The local build reached live data (`/api/search` 200,
`/api/rows/trending` returned titles).

Method: headless Chrome through Playwright. All numbers come from `getBoundingClientRect`
and computed styles. Viewports: phone 390x844, tablet 820x1180, desktop 1440x900,
TV 1920x1080 (`?tv=1`, the web has a TV layout).

- Script: `scratchpad/visual-web/qa.mjs <base> <label> [pages]`
- Report: `node scratchpad/visual-web/summarize.mjs <label>`
- Screenshots: `scratchpad/visual-web/{prod,local-before,local-after}/<page>-<viewport>.png`

The scratchpad is session storage. The full path is
`/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/visual-web/`.

## Issues, most visible first

| # | Issue | Where | Measured | Status |
|---|-------|-------|----------|--------|
| 1 | Search skeleton never clears | prod, search, desktop | 19 skeleton blocks still visible 17.5 s after typing "ramayana" (`prod/search-desktop.png`) | Fixed locally (search-skeleton work). Local: 0 at all 4 viewports |
| 2 | Skeleton touches the search box focus ring | prod, search, all 4 | gap between search field and skeleton = 0 px | Fixed locally: 28 px at all 4 |
| 3 | Phone wordmark off the page gutter | phone, every page | brand x=20, row titles and cards x=16. Title pages: brand right 370, content right 374 | Fixed today: brand x=16, title-page brand right 374 |
| 4 | Tablet rails show a 14% sliver of the last card | tablet, every rail | last visible card 0.14 of its width (phone 0.65, desktop 0.39, TV 0.70) | Design question, not changed |
| 5 | 2 search results show the text fallback, no poster | search, all viewports, prod and local | fallbacks=2 of 21 | Data (no poster from TMDB). Not CSS |
| 6 | 1 poster per grid has a source ratio off 2:3 | search and See all | e.g. 132x189 (1.43) in a 114x171 box | `object-fit: cover`, so it crops about 5%. No stretch. Not changed |

## Checks per page and viewport

P = phone, T = tablet, D = desktop, TV. Values are prod unless marked.

| Page | Overflow | Brand | Gutter | Cards and posters | Images | Hero | Other |
|------|----------|-------|--------|-------------------|--------|------|-------|
| Home | PASS all | PASS. Telugu baseline delta 0 px (T, D, TV). Hidden under 520 px by design | FAIL P (20 vs 16), fixed. PASS T, D, TV | PASS. 17 rows, one card width per row (P 132, T/D 176, TV 218.9). Poster ratio 1.500 | PASS. 0 broken | PASS. No text overlap. Height 0.39 vh (P, T), 0.78 (D), 0.70 (TV) | Rails all have arrows |
| Search | PASS all | PASS | FAIL P, fixed | PASS | Issue 5, 6 | n/a | Issue 1, 2. Focus ring 2 px + 2 px offset (TV 3 + 3) |
| Movie 579974 | PASS all | PASS. Top right on P, T, TV by design | FAIL P (right edge 370 vs 374), fixed | PASS | PASS | PASS. 0.61 vh (P), 0.88 (D) | |
| Series 238108 | PASS all | PASS | same as movie | PASS | PASS | PASS | |
| See all | PASS all | PASS | FAIL P, fixed | PASS | Issue 6 | n/a | TV: focused first card scales to 257.7 vs 240.8 px. Focus effect, not a bug |
| Admin login | PASS all | PASS | PASS | n/a | n/a | n/a | Not logged in |
| Player | PASS P, D | n/a | n/a | n/a | n/a | n/a | P: 6 buttons, smallest 38 px, all inside 390 px. D: 11 buttons, smallest 44 px. No overlaps |

Player notes. Prod phone played (0:04 of 3:05:12) and the bar fit. The `pctl-row`
scrollWidth is 353 vs 350, from the 3 px `::after` hit area on the last button. Nothing
draws outside. Local: both loads were still "Starting OneTouchTV" after about 24 s, so
the bar was not on screen. Its laid-out geometry still fits: last button right edge 370
of 390. Tablet and TV player were not loaded (limit of 2 loads per environment).

## Change made

- `web/app/globals.css`, phone block (`max-width:559px`): `.topbar` padding
  `var(--space-3) var(--space-5)` to `var(--space-3) var(--space-4)`, the same as `main`.
- `web/test/brandGutter.test.js`: fails when the phone top bar and `main` side padding
  differ. It failed before the change ('var(--space-5)' vs 'var(--space-4)') and passes after.
- `npx vitest run`: 160 files, 1493 tests passed.
- Local re-run after rebuild: phone brand x=16 on home, search, See all, admin.
  Title pages: brand x=306.4, w=67.6, right edge 374.

## Design questions (not changed)

1. Tablet rails: a 14% sliver of the 5th card reads as clipped, not as "more". Show 4.5
   cards, or use a peek of about 40% like desktop?
2. The Telugu wordmark is 15 px next to a 24 px Latin wordmark, and 15 px next to 36 px on TV.
   On TV it is hard to read from a sofa. Scale it with the Latin size?
3. The phone hides the Telugu wordmark under 520 px. With Telugu as the main language,
   should the phone keep it?

## Not verified

- Tablet and TV player bar (not loaded).
- Local player bar on screen (playback still starting at capture time).
- Fix 3 is not on prod. It needs a deploy, and the chtrm2 alias must be moved by hand
  (see `AGENTS.md`).
