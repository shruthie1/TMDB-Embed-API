# APK: TV search crash and screen-size scaling (2026-12-19)

Rung: emulator (AVD `chitram_tv` API 34 1920x1080, AVD `chitram_phone` 1080x2400) with logcat, `uiautomator dump` bounds and screenshots. Other sizes via `wm size` / `wm density` / `user_rotation`, all reset afterwards. Both emulators shut down. No physical device.

Screenshots and dumps: `/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/visual-apk/after/` (`before-*` from the pre-change APK `before.apk`, `after-*` from this build).

## 1. TV search crash (fixed, verified on emulator)

Repro on the pre-fix build, 1 of 1: Search, empty field, focus on Recent chip "RRR", OK. App died (`logcat-before-crash.txt`):

```
FATAL EXCEPTION: main
java.lang.IllegalArgumentException: offset(2) is out of bounds [0, 0)
  at androidx.compose.ui.text.MultiParagraph.getBoundingBox(MultiParagraph.kt:567)
  at androidx.compose.foundation.text.CoreTextFieldKt.bringSelectionEndIntoView(CoreTextField.kt:1131)
  at androidx.compose.foundation.text.CoreTextFieldKt$CoreTextField$focusModifier$1$1$1$1.invokeSuspend(CoreTextField.kt:340)
```

Cause: the chip set "RRR" with the cursor at 3 (`syncSearchField`). The chip then left composition and focus fell to the field in the same frame. The field's focus handler read its old layout (of "") at offset 2.

Fix (`ui/tv/TvNav.kt` `syncSearchField`): text set from outside (chip, Back from Detail, Clear) gets the cursor at 0. Offset 0 never reads the layout. The keyboard opens only through `openSearchField`, which puts the cursor at the end of the laid-out text.

Emulator check, fixed build, one session: chip press, Clear, Back, three times. `pidof` the same (4419) after each press, each press showed "24 results for RRR", `logcat -b crash` FATAL count 0. Re-open the field on "RRR": `initialSelStart=3 initialSelEnd=3 mInputShown=true`; one Backspace leaves "RR". Clear empties the field and opens the keyboard (`mInputShown=true`).

Tests: `TvSearchKeyboardTest` 6/6. New `recentChipTextNeverCarriesAnOffsetPastTheOldLayout` asserts cursor 0 for chip text (the old code gave 3, the crash), and cursor at the end after `openSearchField`.

## 2. Sizes scale with the screen

Pure functions in `ui/common/ScreenSizing.kt`, tested in `ScreenSizingTest` (9 tests).

- Phone and tablet (`PhoneSizing`): card width = 3 to 7 whole cards by width plus a 40% peek, 92 to 180 dp, poster never taller than 45% of the height. Hero = height minus one row, at most 4:5 of the width (portrait) or 72% of the height (landscape), at least 236 dp in landscape so the copy does not hit the wordmark. Logo box 60% of width (200 to 360 dp), 30% in landscape. Wordmark 0.061 x the shorter side, 20 to 30 sp.
- The hero logo now fills its box by aspect ratio (`HeroTitle`, `ui/common/Common.kt`). At its own size a w500 PNG is 500 px / density (167 dp at 360 dp, 250 dp on a tablet), so a larger box changed nothing.
- TV (`TvScale`, `TvScaled` in `ui/tv/TvApp.kt`): density = screen px / 960 dp (or / 540 dp if tighter). Every TV draws the 960x540 dp page; `LocalConfiguration` follows.
- TV overscan (`TvWeb.SAFE_X` 96 px, `SAFE_Y` 54 px): rail starts at x 96, pages end at x 1824 on the right, wordmark and page tops at y 54. Backdrops still run to the edges. Detail overview cap 808 to 800 px so it still ends before the scrim (1186 of 1920).

### Phone and tablet, home (dp)

| Config | Hero before | Hero after | Card before | Card after | Cards visible before / after | First row label before / after | Logo before / after | Wordmark before / after (line h) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 360x800 portrait | 450 | 450 | 112 | 92.3 | 2.90 / 3.46 | y 472 / 472 | 167x56 / 216x73 | 26 / 26 |
| 411x914 portrait | 514 | 514 | 112 | 107.4 | 3.32 / 3.45 | y 536 / 536 | 190x64 / 247x83 | 26 / 29 |
| 430x955 portrait | 537 | 537 | 112 | 113.0 | 3.48 / 3.44 | y 559 / 559 | 199x67 / 258x87 | 26 / 31 |
| 800x360 landscape | 256 | 236 | 112 | 92 | | off screen / behind tab bar | 167x56 / 140x47 | 26 / 24 |
| 914x411 landscape | 307 | 236 | 112 | 92 | | off screen / y 258 | 189x64 / 140x47 | 26 / 24 |
| 955x430 landscape | 326 | 236 | 112 | 94.5 | | off screen / y 258 | 189x64 / 140x47 | 26 / 24 |
| 800x1280 tablet | 1000 | 839 | 112 | 136 | 6.4 / 5.44 | y 1022, cards cut / y 861, row whole (card y 893, 204 tall) | 250x84 / 360x122 | 26 / 36 |
| 1280x800 tablet | 660 | 335 | 112 | 152 | / 7.86 | off screen / y 357, card y 389, 228 tall | 190x64 / 198x67 | 26 / 36 |

Screenshots: `after-ph360.png`, `after-ph411.png`, `after-ph430.png`, `after-ph360-land.png`, `after-ph411-land.png`, `after-ph430-land.png`, `after-tab800.png`, `after-tab1280-land.png`, `after-ph411-detail-similar.png` (detail "More like this", 3 cards and a peek), same names with `before-`.

### TV, home (px)

| Config | Wordmark before | Wordmark after | Rail icon x before / after | Card before / after | Row right edge before / after |
| --- | --- | --- | --- | --- | --- |
| 1920x1080 d320 | x 108, y 18, 42 tall | x 189, y 54, 42 tall | 30 / 111 | 219x328 / 219x328 | 1889 / 1824 |
| 1920x1080 d160 | x 53, y 9, 21 tall | x 189, y 54, 42 tall | 15 / 111 | 109x164 / 219x328 | 1899 / 1824 |
| 1280x720 d213 | 2/3 of 1080p | x 125, y 36, 28 tall | 20 / 74 | 146 / 146 | / 1216 |
| 1280x720 d160 | x 108 (doc), 21 tall | x 125, y 36, 28 tall | / 74 | 109x164 / 146 | / 1216 |

1080p is identical at d320 and d160; 720p is identical at d213 and d160 and is exactly 2/3 of 1080p (189 to 125, 54 to 36, 1824 to 1216: the 720p safe area is x 64 to 1216, y 36 to 684). Card titles at 1080p d160: 14 px before, 27 px after.

Other TV bounds at 1080p (after): search grid 6 columns, rightmost card ends at 1779 (was 1873); field pill top about y 56 (screenshot; the EditText node reports 35); detail Back pill x 189, detail wordmark right edge 1824 (was 1889); row "See all" 1744 to 1812 text, 1730 to 1826 node. Screenshots: `after-tv1080-d320.png`, `after-tv1080-d160.png`, `after-tv720-d213.png`, `after-tv720-d160.png`, `after-tv1080-search.png`, `after-tv1080-detail.png`, `after-tv1080-series-detail.png`, `after-tv1080-series-down.png`, `before-tv1080-d160.png`.

## 3. Small items (verified on TV emulator)

- Series language: "Family Man" (TMDB `cn`) now shows "Cantonese" (`langName`, TMDB-only codes `cn`, `sh`, `mo`; `xx` shows nothing).
- Back from Detail returns focus to the opened search card: opened card `[734,433][968,784]`, focus after Back `[734,433][968,784]`.
- Down from Play on a 1-season series lands on E1 (`[181,816][417,948]`, E2 starts at 441). With more than one season it goes to the selected season chip (not exercised: no multi-season title opened).

## Build and tests

| Check | Command | Result |
| --- | --- | --- |
| Full unit suite | `./gradlew :app:testDebugUnitTest` | 1070 tests, 9 skipped, 0 failures, 0 errors |
| Debug build | `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL, `app-debug.apk` 23,371,113 bytes |

`HomeStableTest` scans `PhoneApp.kt` source: its expected string moved from `CARD_W` to `cardW`. One earlier full run had `OnDeviceResolveTest.mappleTeluguFrontStaysInFirstWaveAfterPerTitleFailures` fail (NPE after 5.1 s). It passed 3 of 3 alone with `--rerun` and in the final full run: timing flake in resolver code, not touched here.

## Not done or not verified

- 800x360 landscape phone: hero copy needs 236 dp and the tab bar takes 80, so the first row label sits behind the tab bar. 411 and 430 tall landscapes show the label and the poster tops.
- Focus lift still crosses the safe edge by a few px: focused "See all" 1726 to 1830, a focused last card scales 1.07 past 1824. Player controls not re-measured (were 1861 focused).
- TV density 160 measured on the emulator with `wm density`, not on a Jio box.
- Multi-season Down path and the TV keyboard on Fire TV: unverified.
