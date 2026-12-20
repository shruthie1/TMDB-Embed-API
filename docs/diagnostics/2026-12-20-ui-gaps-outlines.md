# UI gaps and focus outlines, web and APK (2026-12-20)

Ask: check spacing and focus/selected styles on web and APK (phone, TV), then redesign the tokens so buttons, selection and focus motion match.

## Result

Superseded in part by "Buttons: one style" below: no rings anywhere, and new scale values. The table here is the first pass.

One focus spec now drives web phone/desktop, web TV, APK phone and APK TV. Web `web/app/tokens.css` is the source. APK `Focus.Phone` / `Focus.Tv` (`ui/common/Common.kt`) copy it, and `FocusSpecTest` reads tokens.css to keep them equal.

| Token | Phone / desktop | TV (web CSS px at 1920; APK dp = px x 0.5) |
|---|---|---|
| Ring | 2px white .92, 2px out | 3px white, 3px out (APK 1.5dp / 1.5dp) |
| Control lift (`--focus-scale`) | 1.04, 180ms ease-out | 1.09, 180ms |
| Picture lift (`--focus-scale-picture`) | 1.06, 200ms | 1.07, 200ms |
| Focused control | ring | white fill, dark ink, glow |
| Selected chip | white .9 fill (ring marks focus) | white .18 fill, white .55 edge (was white .9) |
| Spacing | `--space-*` 2-96px | same tokens |

## Gaps

Screenshots: `/tmp/ui-gaps/before/` and `/tmp/ui-gaps/after/` (`<viewport>-<page>-<step>.png`). Focus logs: `/tmp/ui-gaps/before.txt` and `after.txt`.

| # | Finding | Platform | File:line | Status |
|---|---|---|---|---|
| 1 | TV selected chip (white .9) looked like the focused chip (white 1.0). Only the 1.09 scale told them apart. APK TvChip already used a quiet .18 fill. | Web TV | `web/app/tokens.css` TV block, `globals.css` `.chip.on` | Fixed. `tv-browse-03.png` before/after |
| 2 | A mouse click left a control scaled 1.04 and 2px up. The lift rule used plain `:focus`. Live: `matrix(1.04,…,-2.08)`. Local after: `none`. | Web desktop | `globals.css` `.focusable:focus-visible,:where(html[data-tv]) .focusable:focus` | Fixed |
| 3 | Focus scale hard-coded: 1.06 (3 legacy rules), 1.09 (TV rule), and `--lift-scale` literals in cards.css | Web | `globals.css` top `.focusable` rules and `[data-tv] .focusable:focus`; `cards.css:10` | Fixed. Values now come from tokens |
| 4 | Loading source list ring: 2px cyan accent, not the shared white ring. It also showed on a mouse click. | Web | `globals.css` `.ov-load-row:focus-visible` | Fixed. `--focus-ring`, inset |
| 5 | Loading overlay used raw px spacing (32/20/6/12/24/8/28/4) and hex colours | Web | `globals.css` `.ov-resolving`, `.ov-pill` | Fixed. Same values, now tokens |
| 6 | Two APK focus sets: `Focus` (3dp ring, 1.04 lift) and `TvWeb` (1.5dp, 1.07/1.09). The TV player used the phone 3dp ring, twice the TV pages' ring. | APK TV | `ui/common/Common.kt` `Focus`, `PlayerScreen.kt` `PillButton` | Fixed. `LocalFocusSpec` gets `Focus.spec(isTv)` |
| 7 | Player controls snapped to their focus scale. TV pages and web animate it over 180ms. | APK | `Common.kt` `controlFocus` | Fixed. Animated with `controlMs` |
| 8 | APK phone ring 3dp/3dp, web phone 2px/2px | APK phone | `Common.kt` `Focus.Phone` | Fixed. 2dp/2dp |
| 9 | Web TV right gutter is 31px. APK TV keeps `SAFE_X` 96px for overscan. A TV that overscans can cut the right edge of web rows and the search field. | Web TV | `nav.css` / `globals.css` main padding under `[data-tv]` | Open. Layout decision |
| 10 | APK has no spacing tokens. Raw dp literals (off the web scale): PhoneApp 223 (34), TvApp 93 (24), PlayerScreen 179 (19). Example: PillButton padding 9dp. | APK | `ui/phone/PhoneApp.kt`, `ui/tv/TvApp.kt`, `ui/common/PlayerScreen.kt` | Open. Needs a `Space` object and a migration |
| 11 | `.tvbar-btn:focus-visible` paints its own double box-shadow ring. The global outline may add a third ring off TV. | Web player | `globals.css` `.tvbar-btn:focus,.tvbar-btn:focus-visible` | Open, unverified. Player not captured |
| 12 | `.sub-chip` and `.pmenu-chip` rules have no users in `web/components`. Older `.chip` and `.chip.on` rules are overridden later in the file. | Web | `globals.css` `.chip` at about 459 and 603 | Open. Dead CSS |
| 13 | Rings clipped by a parent: none at the top or bottom on 11 pages. Side cuts happen only on cards that are partly scrolled out of view. | Web | n/a | No gap |
| 14 | Card gaps are even: rail 16px desktop and TV, 10px phone. Row gap is 32px desktop, 24px phone, 28px TV. Chip gap is 8px. | Web | n/a | No gap |

## Checks

| Check | Result |
|---|---|
| `cd web && npx vitest run` | 175 files, 1589 pass (baseline 174 / 1583; added `test/focusTokens.test.js`, 6 tests: 5 failed before the fix, then pass) |
| `cd android && ./gradlew :app:testDebugUnitTest` | 1214 tests, 0 failures, 9 skipped (baseline 1210; added `FocusSpecTest`, 4 tests) |
| Focus walk, 12 page/viewport runs, before vs after | Keyboard focus ring, scale and fill unchanged everywhere except findings 1 and 2 |
| `npx next build` | Not run. `next dev` was running |
| APK on device | Not looked at. A Fire TV was connected, but Chitram was playing video (media_session state=3), so no screencap was taken. The Compose changes are checked by JVM tests only. |

## Buttons: one style (2026-12-20, second pass)

User decisions: one button style; no outlines anywhere; lighter TV type; a plain rail; even hero spacing; cards focus with scale, shadow and a white title. Web source: `web/app/tokens.css` and `web/app/buttons.css` (loaded last). APK mirror: `Btn` and `Focus` in `ui/common/Common.kt`.

| State | Web token | APK | Value |
|---|---|---|---|
| Rest | `--btn-bg`, `--btn-fg` | `Btn.bg`, `Btn.fg` | white .14, light text, no outline |
| Hover (mouse only) | `--btn-bg-hover` | `Btn.bgHover` | white .24 |
| Focus (keyboard or D-pad) | `--btn-bg-focus`, `--btn-fg-focus`, `--btn-scale-focus` | `Btn.bgFocus`, `Btn.fgFocus`, `Focus.*.controlScale` | white fill, dark ink, 1.04 desktop, 1.08 TV |
| Selected | `--sel-bg`, `--sel-mark` | `Btn.selBg`, `Modifier.selectedMark` | accent .22 tint plus a 40% underline bar; dark bar on the white focus fill |
| Pressed / disabled | `--btn-bg-pressed`, `--btn-disabled-opacity` | `Btn.bgPressed`, `Btn.disabledAlpha` | white .08 / 40% |
| Card focus | `--card-scale-focus`, `--card-shadow-focus` | `Focus.*.pictureScale`, card glow | 1.05 desktop, 1.08 TV, soft drop shadow, white title |
| Open TV rail | `--nav-focus-bg`, `--nav-active-bar`, `--nav-dim` | `Btn.navFocusBg`, `Btn.navActiveBar`, `Btn.navDim` | row pill white .14, 3px accent bar, others white .6 |
| Hero gaps | `--hero-overview-gap`, `--hero-actions-gap` | `TvWeb.HERO_OVERVIEW_TOP`, `HERO_ACTIONS_GAP` | 18px, then 20px (one step up) |

- Play and Resume use the same style as every other button. There is no permanent white primary.
- The collapsed rail, the phone tab bar and the desktop top links are not buttons. They stay plain icons with no fill.
- TV type: weights equal desktop. Body text is 20px at 1920 wide, headings about 1.1x desktop (row label 22px, hero title up to 52px).
- Hero gap: the old 51px synopsis-to-buttons gap came from a 28px row gap, a hidden "Read more" line and a reserved 3-line min-height. It is now 20px on desktop and TV.
- Details Back: the hero art painted over it once the backdrop loaded, and on phone the topbar box covered it. So it showed while loading, then vanished. It is now sticky, above the art, with its flow space kept. TV hides it before the first paint, because the remote's Back key does the job. The APK TV drops its Back pill to match. Phone and desktop go back, or Home when opened on a deep link (`lib/backOrHome.js`).

Accessibility: focus stays visible without a ring. Buttons invert to a white fill. Cards scale, gain a shadow and turn their title white. The generic `:focus-visible` outline is removed for every element, including admin inputs, so a keyboard user on a plain input sees only the field's own styles. That is a WCAG 2.4.7 risk on admin pages, unverified.

Checks for this pass:

| Check | Result |
|---|---|
| `cd web && npx vitest run` | 177 files, 1605 pass. New: `test/buttonStyle.test.js` (10), `test/components/detailBack.test.jsx` (5). Updated: `focusTokens`, `tvBarLayout`, `detailsActionRow` |
| `cd android && ./gradlew :app:testDebugUnitTest` | 1218 tests, 0 failures, 9 skipped. `FocusSpecTest` now checks `Btn` against tokens.css, nav tokens, no focus borders in `ui/`, TV weights |
| Playwright, localhost:3200 | Screenshots in `/tmp/ui-buttons/{before,after}*/`. Back timing samples: `before-back/`, `after-back2/` |
| APK on device | Not looked at. JVM tests only |

## References

- WCAG 2.2, SC 2.4.7 Focus Visible (AA): https://www.w3.org/WAI/WCAG22/Understanding/focus-visible
- WCAG 2.2, SC 2.4.11 Focus Not Obscured (Minimum) (AA): a sticky header or scrim must not fully hide the focused item. The 2px, 3:1 rule is SC 2.4.13 Focus Appearance (AAA): https://www.w3.org/WAI/WCAG22/Understanding/focus-appearance
- Android TV focus: https://developer.android.com/design/ui/tv/guides/styles/focus-system. Compose for TV `ClickableSurfaceDefaults` focuses at 1.1 scale by default.
- These links were not re-fetched for this audit.
