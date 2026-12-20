---
name: chitram-ui-change
description: Use before any Chitram UI, style, layout, navigation, search, home row, card, button or player change in web/ or android/. Enforces web + APK (phone + TV) parity, the design rules, tokens, D-pad rules, guard tests and screenshot proof.
---

# Chitram UI change

One change ships on every surface: web desktop, web phone, web TV
(`html[data-tv="true"]`), APK phone, APK TV (Fire TV). A change on one surface
only is unfinished work. If a surface truly cannot get it, say why in the report.

## Before you edit

1. Read `AGENTS.md` section "UI rules and parity".
2. Find the web file and its APK twin. Shared data comes from one contract:
   `web/lib/contracts/*.json` (the APK bakes it in via `android/app/build.gradle.kts`).
   New shared data goes in a contract, never hand-copied into Kotlin.
3. Take "before" screenshots: desktop 1440, phone 390, TV 1920x1080
   (local web on :3200). Save them to `/tmp/<task>/before/`.

## Design rules (user-set, strict)

- No outlines anywhere: buttons, cards, avatars, inputs. Focus = fill, scale, glow.
- One button style app-wide. Exceptions: the primary Play (accent gradient,
  `.btn-play` / `BtnPrimary`) and the player (its own `--player-*` / `PlayerUi`).
- Nav rail icons are plain, with no background. The expanded rail shows a row pill plus an accent bar.
- TV typography matches desktop: no bold, oversized text.
- No wasted empty space in panels: they hug their content.
- No em or en dashes in user-facing copy.
- Telugu is the default language when none is selected. Never hide a language label.

## Tokens

- `web/app/tokens.css` is the source of truth. Mirror every new token in
  `android/.../ui/common/Common.kt` (or `PlayerUi.kt` for player tokens).
- Add or extend a guard test that fails when web and APK values drift:
  `web/test/focusTokens.test.js`, `web/test/buttonStyle.test.js`,
  `web/test/playerStyle.test.js`, android `FocusSpecTest.kt`.

## D-pad (TV), real-world remote use

- Every visible control is reachable with arrows, in visual order. No dead
  keys, no wrap surprises, no focus trap, focus never lost to `body`.
- The first focus lands on the main action (Play, the first result, the first card).
- Back closes the innermost layer first (panel, then controls, then screen).
- A key that only reveals the UI must not also fire an action.
- Prove it with key-sequence tests: web vitest firing real keydown events, and android
  JVM tests on focus order/state.

## Done means

1. Web `cd web && npx vitest run` is green, and android
   `./gradlew :app:testDebugUnitTest` is green (JAVA_HOME openjdk@17).
2. "After" screenshots exist for all 5 surfaces (APK via a device or Compose
   preview test). Without them, label the surface `unverified`.
3. The report lists the files changed per surface, so the user sees web and APK both moved.
4. No commit, push, deploy or install without the user's go-ahead.
