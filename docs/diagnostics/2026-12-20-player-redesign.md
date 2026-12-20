# Player redesign (v2), 2026-12-20

Status (2026-12-21): v2 is the only player on web and on the APK (phone and Fire TV).
Gone: `web/lib/player/playerUi.js`, `PLAYER_UI`, `data-player-ui`, `PlayerUi.ENABLED`, the v1
branches and 139 dead v1 player rules in `globals.css` and `tv-compact.css`. `player-v2.css` is now
`player.css`; its selectors start at `:root .player`, one class above the legacy player rules that
v2 still builds on. TV bar hides after 5 s. Loading rows use server names ("VidBolt 7", not
"multimovies 7"); a provider with no server label (vidrock, CastleTV) still shows its id.
The Fire TV native-controls bar (`TvBar`, `useNative`) is a separate mode, kept, styled by `player.css`.

## 0. v1 to v2 parity

| Feature | v1 | v2 | Test |
|---|---|---|---|
| Play, pause, back/forward 10 s, mute | bar | bar (phone: centre cluster) | `tvBarDpad.test.jsx` |
| Audio language | bar picker | bar picker, every language, no cap | `pickControls.test.jsx` "all five demux languages are listed" |
| Subtitles | inside Settings | bar button opens Settings at Subtitles, plus Settings entry | `settingsSheet.test.jsx`, `sheetRows.test.jsx` |
| Quality | bar (desktop), sheet (phone) | Settings > Quality | `pickControls.test.jsx`, `controlRow.test.jsx` |
| Server | bar picker | Settings > Server, drill into a provider | `serverPick.test.jsx`, `sheetPopover.test.jsx` |
| Refresh sources, check more streams | Server menu | Server menu | `sheetRows.test.jsx` "offers explicit continuation" |
| Speed | Settings | Settings > Speed | `settingsSheet.test.jsx` |
| Picture fit | desktop bar icon, phone sheet | same | `sheetRows.test.jsx` "picture fit" |
| Fullscreen, cast | bar | bar | `controlRow.test.jsx` |
| Telugu-first ordering | server and audio menus | same; panels open on the checked row | `teluguMenuOrder.test.jsx` |
| D-pad order through the bar (TV) | bar order | same, ends on Settings | `tvBarDpad.test.jsx` |
| Back closes the innermost layer | menu, controls, exit | sub-list, Settings, controls, exit | `PlayerRemoteTest.backWalkFromADrilledServerSheetTakesOneLayerPerPress`, `useControlVisibility.test.jsx` "Back never wakes them" |
| Hold to seek | yes | yes | `tvScrub.test.jsx`, `PlayerRemoteTest.heldKeyAccelerates...` |
| Loading card rows | provider id | server name | `loadingModel.test.js`, `LoadingModelTest.labelsUseServerNamesNotProviderIds` |
| Next up, error, toast, buffering, embed | yes | yes | preview states, `vaEmbed.test.jsx` |

Live check, real player on :3200, O.M (1384528), 2026-12-21. Screenshots `/tmp/player-v2-default/live-*.png`.
Desktop 1440, phone 390 and TV 1920x1080 (`?tv=1`): play, Settings by key and click, Server and
Quality sub-lists, Back up one level, audio change, subtitle change, hold seek (+260 to +315 s in 2 s),
server switch to CastleTV 1 (0.8 to 2.0 s to play). TV D-pad walk: Pause, Back 10, Forward 10, Mute,
Audio, Subtitles, Settings. TV Back: Server list > Settings > closed > controls hidden > player closed.

## 1. Data analysis (prod API, 4 read-only requests)

Source: `https://tmdb-187-127-137-163.sslip.io/api/streams/{type}/{id}?full=1`, 2026-12-20.
A 5th request (`/api/streams/tv/...`) got an immediate `400 INVALID_TYPE` with no resolve.
Fixtures with every URL replaced: `web/test/fixtures/player-preview/*.json`.

| Title | HTTP, time | Rows | Providers | Telugu rows | Multi / single audio | No language tag | Max subs | Thumbnails |
|---|---|---|---|---|---|---|---|---|
| O.M (1384528) | 200, 20.3 s | 51 | 8 | 15 | 14 / 37 | 0 | 1 | 1 row |
| RRR (579974) | 200, 3.0 s | 55 | 10 | 12 | 8 / 26 | 21 | 103 | 1 row |
| Inception (27205) | 200, 18.5 s | 66 | 8 | 5 | 8 / 33 | 25 | 113 | 0 |
| Dhootha S1E1 (200946) | 200, 21.9 s | 44 | 7 | 10 | 2 / 39 | 3 | 0 | 0 |

Menu shape, from the real `orderMenuChoices` / `videoChoices` code:

| Title | Server choices | Groups | First Telugu row | Biggest group |
|---|---|---|---|---|
| O.M | 51 | 3 | index 0 | MultiMovies, 43 rows, 6 languages |
| RRR | 55 | 4 | index 0 | MultiMovies, 50 |
| Inception | 66 | 4 | index 0 | MultiMovies, 51 |
| Dhootha | 44 | 3 | index 0 | MultiMovies, 22 |

What the data decided:
- Rule 1 bug: 8 of 14 server groups carry more than 3 languages, and the old 3-language
  summary cut them silently. Fixed on web (`VideoMenu.describe`) and APK (`PlayerVm.serverItems`,
  and the row detail line now wraps).
- Longest server label is 22 characters ("GD mirror / Insertunit"); the longest language line
  is 49. Rows are 2 lines: the name, then every language and the quality, wrapping.
- MultiMovies holds 78 to 91% of rows, so the provider level adds a press for little gain.
  Recommendation (needs approval, not built): one list grouped by language, Telugu first,
  with focus on the playing row.
- Quality lists are short: the playing O.M row has one level (Auto + 1080p). Quality sits in
  Settings, not on the bar.
- Subtitles range from 0 to 113. An empty list shows one muted line inside Subtitles.
- The web player has no resume prompt. Resume is automatic; Start over is on the title page.

## 2. Information architecture

- Bar: Play, -10, +10, volume, time, then Audio, Subtitles, Settings (fullscreen off TV).
  On a phone, Play and the +/-10 buttons sit centred on the picture.
- Settings is a compact menu: "Quality · 1080p ›", "Server · VidBolt ›", "Speed · Normal ›",
  "Subtitles · Off ›". Each opens a sub-list in the same panel with a back arrow. The server
  label is the primary text; a provider id ("vidout") is never shown.

## 3. Style (tokens: `--player-*`, TV: `--player-tv-*`, APK: `PlayerUi`)

| | Desktop | Phone | TV 1920 |
|---|---|---|---|
| Icon / hit | 24 / 44 | 24 / 44 | 36 / 64 |
| Row height / text | 44 / 15 | 48 / 15 | 56 / 20 |
| Panel width | 320 | min(480, 100vw), bottom sheet | 420 |
| Title / line 2 | 18 / 14 | 18 / 14 | 28 / 18 |
| Back arrow glyph / hit | 20 / 40 | 20 / 44 | 24 / 48 |
| Auto-hide while playing | 4 s | 4 s | 5 s (v2), 7 s now |

- Controls: no background, border, outline or shadow at rest. Focus is white at .12 plus a 1.1 scale.
- Panels: `rgb(12 12 16 / .88)` with blur (none on TV), no border. They hug their content, anchored
  bottom-right above the bar (TV bottom 200 px clears the timeline at y 899), and scroll inside past the cap.
- Rows: the active row has a check and white text, with no fill. Other rows are 70% white. Focus is
  white at .12 with no scale.
- TV panels have no close X, because Back is the remote key.
- Guards: `web/test/playerStyle.test.js`, `web/test/buttonStyle.test.js` (player excluded from the
  generic button style), android `PlayerUiTest.kt` (APK values read against `tokens.css`).

## 4. TV remote model

| State | Key | Result |
|---|---|---|
| Controls hidden | OK | Play or pause, show controls, focus Play |
| | Left / Right | Seek 10 s, show controls, focus the timeline |
| | Up / Down | Show controls, focus Play |
| Controls visible | Left / Right | Walk the row in visual order, stop at the ends |
| | Up / Down | Button row to timeline; timeline Down to Play; Down on the row does nothing |
| Timeline | Left / Right | Seek; holding speeds up (10 s, then 30, 60, 120); OK commits or toggles |
| Panel | Up / Down, OK, Right on ›, Left | Move, select, open the sub-list, go up a level |
| Any | Back | Close the panel, then hide the controls, then leave. No confirm |

- Hold-to-seek depends on hold time, not repeat count: under 1 s 10 s a step, then 30 s,
  60 s from 2 s, 120 s from 4 s. At most one step per 200 ms. Shared code: web `seekStepSecs`
  (`lib/tvKeys.js`), APK `PlayerRemote.seekStepMs` and `HoldSeek`.
- Root cause of the dead TV bar arrows: `lib/dpad.js` gave Left/Right back to an open dialog
  whenever `isTv()` was false. `isTv()` reads the device sniff or the 24 h `?tv=` override,
  never `<html data-tv>`. It now uses `tvMode()` = `isTv()` or `data-tv="true"`.
- Measured focus order (preview, tv), Play then Right x10. Current: Play, Back 10, Forward 10,
  Unmute, Quality, Server, Audio, Settings, then stops. v2: Play, Back 10, Forward 10, Unmute,
  Audio, Subtitles, Settings, then stops.

Sources:
- [TV app quality](https://developer.android.com/docs/quality-guidelines/tv-app-quality): D-pad centre pauses and resumes; left and right rewind and fast-forward.
- [Leanback to Compose for TV migration](https://developer.android.com/agents/skills/tv/leanback-to-compose-tv-migration/skill): sample with a 5000 ms auto-hide, any key restarting it, and 10 s D-pad seeks.
- [Leanback transport controls](https://developer.android.com/training/tv/playback/leanback/transport-controls): controls overlay that hides and shows.
- [Media3 on Android TV](https://developer.android.com/media/media3/ui/androidtv): explicit focus on the player for D-pad navigation.
- [TV focus system](https://developer.android.com/design/ui/tv/guides/styles/focus-system): one focused element, one uniform focus style.
- Netflix, YouTube TV, Prime Video, Disney+ Hotstar and Apple TV: the Back order and hold-to-seek
  come from observed app behaviour. They publish no spec for these, so these are not citations.

## 5. Verification

- Web: `cd web && npx vitest run` passes, 184 files and 1671 tests. New tests: `tvBarDpad.test.jsx`
  (real keydown through the real bar, both players; 4 of 8 fail on the old dpad code),
  `tvRemoteModel.test.js`, `tvScrub.test.jsx` (hold acceleration), `playerStyle.test.js`.
- Android: `./gradlew :app:testDebugUnitTest` passes, 1238 tests, 0 failures, 9 skipped.
  New tests: `PlayerUiTest.kt` and 4 tests in `PlayerRemoteTest.kt`.
- Screenshots: `/tmp/player-redesign/before/` (40), `/tmp/player-redesign/after/` (60).
- Unverified: APK on a device, for both the gated v2 look and the ungated TV Back and hold-to-seek.
  APK D-pad order through the bar relies on Compose focus and has no JVM test.

## 6. Addendum 2026-12-21: audio label and early TV Back

Audio label read "Default" after a Hindi pick (O.M, HubCloud first row; desktop, phone, TV web).
- Cause: the HubCloud master has 10 audio renditions, each language twice (5.1, stereo). The
  language menu (`PlayerControls` and `TvBar`) keyed rows by language and kept the LAST track id;
  `pickLanguage` plays the FIRST. The playing id matched no row. Pre-existing since 327c87a
  (2026-11-21); the v2 commits did not touch it (checked with `git diff 334e1fc 7bb5155`).
- Fix: `lib/player/audioSelection.js`. One row per language keeps the playing track's id. The
  label falls back to the track language, then the viewer's pick on a row that lists it, then the
  row's one language. "Default" only when nothing is known. APK: a selected duplicate track checks
  the kept row; the top chip uses the pick (`PlayerVm.audioLabel`), not only the saved language.
- Tests: `audioLabel.test.jsx` (5 of 11 failed before), `AudioLabelTest.kt` (2 of 3 failed
  before). Fixture: `web/test/fixtures/player-audio/om-hubcloud-tracks.json`.
- Live (:3200): label after the Hindi pick went from "Default" to "Hindi" on desktop, TV and phone,
  with the Hindi row checked. Screenshots in `/tmp/player-fixes/`.

Early TV Back did nothing (web TV mode, first second).
- Cause: before the first frame `useControlVisibility` holds the bar "visible" (`!playing`), but the
  loading screen covers it. The first Back hid an invisible bar. A start-up stall or the video
  surface arriving then showed the bar again. The APK had the first half: `controls` starts true
  while the loading screen shows.
- Fix: `tvPlayerBack` and `PlayerRemote.back` take `framed`: before the first frame Back leaves
  (the server chooser and Details close first). `hide()` now holds until real intent (a key or a
  mouse move); a stall no longer shows the bar again.
- Tests: `tvBackEarly.test.jsx` (4 of 6 failed before), 3 new `PlayerRemoteTest` cases.
- Live, TV mode: Back on the loading screen left on press 1 (before: press 1 did nothing).
  Back at the first frame: hide, then exit. After 3 s: panel, controls, exit. Desktop unchanged.
- Unverified: APK on a device (no install in scope).
