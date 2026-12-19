# APK visual QA, phone and TV (2026-12-19)

Rung: emulator screenshots plus `uiautomator dump` bounds. Debug APK from the current working tree (`:app:assembleDebug`, includes other agents' uncommitted changes). No physical device was connected (`adb devices -l` empty).

Devices: AVD `chitram_phone` (1080x2400, 420 dpi, has a 128 px top cutout) and AVD `chitram_tv` (android-tv API 34, 1920x1080, 320 dpi). Other sizes via `wm size` / `wm density` / `wm user-rotation`, all reset afterwards. Both emulators shut down.

Screenshots: `/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/visual-apk/` (39 PNG, plus `.xml` dumps).

## Broken

1. TV search crashes when a Recent chip is pressed. Reproduced 2 of 2.
   Steps: Search, field empty, Recent chips shown, D-pad to a chip ("RRR"), OK. App dies to the launcher.
   `FATAL EXCEPTION ... IllegalArgumentException: offset(2) is out of bounds [0, 0)` at `CoreTextFieldKt.bringSelectionEndIntoView`.
   Cause (hypothesis, unverified by a fix build): uncommitted `syncSearchField` (`ui/tv/TvNav.kt:203`) sets the cursor to the end of the new query ("RRR", cursor 3) during composition, while the field's text layout is still for "". The field gains focus in the same frame, and Compose asks the stale layout for offset 2. Before this change the String overload kept cursor 0, which skips that lookup.
   `TvSearchKeyboardTest.queryChangedFromOutsidePutsCursorAtEnd` asserts the crashing behaviour. Not changed here: it is another agent's open work. Owner of `docs/diagnostics/2026-12-19-tv-search-keyboard.md` should take it.

## Fixed

2. TV detail overview ran over bright art. RRR overview spanned x 306 to 1414 of 1920. The horizontal scrim is transparent from 0.62 of the width (x about 1190), so "home before they began" sat on cream smoke. Web caps `.detail-overview` at 60ch; the APK used `fillMaxWidth(0.7f)`.
   Change: `TvWeb.DETAIL_OVERVIEW_MAX_W = 808f` (60ch at 24 px, Roboto "0" 0.5615 em) in `ui/tv/TvNav.kt`, `widthIn(max = ...)` on the overview in `ui/tv/TvApp.kt` (TvDetail).
   Test: `TvWebLayoutTest.detailOverviewStaysOnTheLeftScrim`.
   Verified on emulator: overview bounds now `[306,602][1114,702]` (`tv1080-21-detail-rrr-fixed.png`).
   Full unit suite: 1060 tests, 9 skipped, 0 failures, 0 errors (`./gradlew :app:testDebugUnitTest`).

## Checked and fine

- Posters are 2:3 everywhere measured: TV 219x328 px (1.498), focused 235x351 (1.07 lift), phone 294x441 (1.500), phone grid 315x473 and 314x471 (1 px rounding in the 3rd column), detail posters 168x252.
- Gutters line up. Phone: wordmark, hero logo, row labels and first card all at x = 16 dp. TV: all at x = 108 px.
- TV focus ring: white, 3 px, not clipped on cards, chips, Clear, Play, rail pill, player controls.
- TV search: re-opening the field keeps "ramayana" with the cursor at the end and shows the IME (`mInputShown=true`). Clear chip shows with text, takes focus on Right, empties the field and reopens the IME.
- Player controls (TV and phone landscape) and the Audio and Subtitles menus lay out without clipping. RRR played on attempt 1 on both.
- TV 1280x720 at 213 dpi is the 1080p layout scaled by 2/3 (960x540 dp both).

## Sizes per form factor (measured)

| Config | Screen dp | Wordmark | Card | Cards visible | First row on screen |
| --- | --- | --- | --- | --- | --- |
| Phone 360 portrait | 360x800 | 26 dp at x 16 | 112x168 dp | 2.8 | yes, y 504 dp |
| Phone 430 portrait | 430x955 | 26 dp at x 16 | 112x168 dp | 3.4 | yes, y 591 dp |
| Phone 360 landscape | 800x360 | 26 dp | 112 dp | | no, hero fills the screen |
| Phone 430 landscape | 955x430 | 26 dp | 112 dp | | no, hero fills the screen |
| Tablet 800 portrait | 800x1280 | 26 dp at x 16 | 112x168 dp | 6.4 | label at y 1022 dp, cards cut by nav |
| Tablet 1280 landscape | 1280x800 | 26 dp | 112 dp | | no, hero fills the screen |
| TV 1080p xhdpi | 960x540 | 21 px tall, y 18 | 219x328 px | 7.7 | yes |
| TV 720p tvdpi | 960x540 | same, x 2/3 | 146 px | 7.7 | yes |
| TV 720p mdpi | 1280x720 | 21 px | 109x164 px | 10.5 | yes |

Cards visible = (width - gutter) / (card + gap). Tablet landscape includes the phone AVD's 64 dp cutout inset on the left, an emulator artefact.

## Design questions (not changed)

1. Phone card width is fixed: `CARD_W = 112.dp` (`ui/phone/PhoneApp.kt:165`). It does not scale: 2.8 cards at 360 dp, 6.4 on an 800 dp tablet. A width rule is a product choice, for example a target of about 3.3 visible cards on phones with a cap on tablets.
2. Wide hero takes the full height (`PhoneApp.kt:260`, `wideHeroH = maxHeight`). In phone and tablet landscape no row is visible without scrolling. Portrait tablet hero is `aspectRatio(0.8f)`, 1000 of 1280 dp.
3. Hero logo box is fixed (`maxW 260.dp`, `maxH 88.dp` / `64.dp` wide): 167 dp on a 360 phone, 212 dp on an 800 tablet, 154 dp in landscape. Wordmark is 26 dp on every phone and tablet.
4. TV sizes scale only through density (`TvWeb.CSS_PX_DP = 0.5`). A 720p box at mdpi (1280x720 dp) gets cards 25% smaller than 1080p and card titles 14 px tall, small at 10 feet. Jio STB density is unknown: run `adb shell wm density` on the real box. Option: derive the factor from `screenWidthDp / 1920`.
5. TV overscan. 5% safe area at 1080p is x 96 to 1824, y 54 to 1026. Outside it: rail icons x 30 to 58, home wordmark top y 18, detail wordmark right edge 1889, "See all" right edge 1877, search field top about 50, rightmost grid column to 1873, focused Subtitles control to 1861. This follows the web TV tokens (`--tv-safe-x` 15.36 px). Fine on panels without overscan; clipped on TVs that overscan.
6. TV text at 10 feet (1080p): card titles 27 px, rail labels 25 px, "21 results" about 24 px, "Read more" 15 css px.
7. Smaller items: series detail shows the raw code "cn" in the language chip; phone placeholder "Search films and series" vs TV "Search movies and shows"; phone Languages page gutter 24 dp vs 16 dp elsewhere; phone detail meta order (year, runtime, rating) vs TV (year, rating, runtime); "ramayana" result order differs (TV puts Telugu "Ramayanam" 3rd, phone 4th); Back from detail returns focus to the first search card, not the card opened; Down from Play on series detail lands on E2, not E1; detail skeleton bars are wider than the capped overview, so the copy narrows when the title lands.
