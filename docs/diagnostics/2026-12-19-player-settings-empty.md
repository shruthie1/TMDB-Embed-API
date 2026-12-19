# Web player: Settings sheet opens empty (2026-12-19)

## Cause

On desktop the Settings sheet had one possible section: Subtitles.

- `web/components/PlayerControls.jsx` passes `picks={compact ? qualityPick : null}` and
  `onSetFit={compact ? onSetFit : null}`. Desktop (not compact) gets neither.
- The Subtitles group rendered only when `subs.length > 0`.
- So any title with no English subtitles, a failed or pending subtitle list, or no
  IMDb id opened a sheet with a heading, a close button and an empty body.

The screenshot matches desktop: the aspect (fit) button shows, which renders only
when `!compact`. Vidout and the single HLS variant are not the cause: quality and
audio live in their own row controls, not in this sheet.

Not a regression from fdde276. The gap dates from the 2026-09-22 move of the source
list out of the sheet (comment in `SettingsSheet`).

## Evidence

- vitest repro, before the fix: `npx vitest run test/components/settingsSheet.test.jsx`
  gave `expected '' not to be ''` on `.pmenu-sheet-body` text. 5 failed, 2 passed (7).
- Local dev, RRR (`/title/movie/579974`), one load: `window.__chitramSubs.stage` was
  `no-imdb-id` with `imdbId: null`, `runtimeMin: 187`. That alone empties the old sheet.
  Playback failed locally ("Couldn't play any source"), so the bar never showed and
  the sheet was not opened in a browser.

## Fix

- `PlayerControls.jsx`: new Playback speed group (0.5x to 2x, Normal ticked), always
  shown. It sets `video.playbackRate` and follows `ratechange`.
- `PlayerControls.jsx`: the Subtitles group always shows. With nothing to pick it says
  why: "Looking for subtitles…", "No English subtitles found for this title.",
  "Subtitles could not be loaded." or "No subtitles for this title."
- `useSubtitles.js`: returns `listStatus` (loading, ok, empty, error, none).
  `Player.jsx` passes it as `subStatus`.
- Audio chip and audio labels are untouched.

## Verification

- `npx vitest run test/components/settingsSheet.test.jsx`: 7 passed.
- `cd web && npx vitest run`: 158 files, 1488 tests passed.
- Browser check of the opened sheet: unverified. The local player did not reach playback.

## Open

- `listSubtitles` turns HTTP and network failures into `[]`, so those show as
  "No English subtitles found". Only a thrown error shows "could not be loaded".
- RRR had `imdbId: null` in local dev. If prod titles also lack it, no subtitles ever
  load. The id comes from `web/lib/catalog.js` (out of scope here). Check on prod.
- TV uses `TvBar`, not this sheet. Not changed.
