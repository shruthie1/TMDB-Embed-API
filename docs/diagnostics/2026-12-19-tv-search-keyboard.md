# TV search keyboard opens without the old query (2026-12-19)

Report: on TV, selecting the search bar again after it has text opens the keyboard with no old text. The user cannot clear it.

Status: code fix and unit tests pass. On-device behaviour is unverified: no device or emulator was used (task rule: no install).

## Root cause

The cursor sits at 0 when the keyboard opens on a kept query.

- `TvSearch` used `BasicTextField(value = vm.query)` (String overload), `android/app/src/main/java/com/chitram/app/ui/tv/TvApp.kt` (before the fix, the field at about line 1382).
- Compose foundation 1.7.6 (BOM 2024.12.01) remembers `TextFieldValue(text = value)` for that overload. The default selection is `TextRange.Zero`. On a text change from outside it does `copy(text = value)`, which keeps the old selection. Evidence: `javap -c BasicTextFieldKt.class` shows `TextFieldValue.<init>(String, long, TextRange, int mask=6, ...)` and `TextFieldValue.copy-3r_uNRQ$default`.
- `SearchVm` is activity scoped (no per-screen `ViewModelStoreOwner` in `ui/tv`). Back from Detail recreates `TvSearch` but keeps `vm.query`. The field then holds "animal" with the cursor at 0. A recent chip sets the query from outside and keeps cursor 0 too.
- When the keyboard opens, Compose sends the text and the selection to the IME (`LegacyTextInputMethodRequest.createInputConnection` calls `EditorInfo.update(text, selection, ...)`). With the cursor at 0, there is no text before the cursor and Backspace deletes nothing. A TV keyboard that previews the text before the cursor shows an empty box.

Ruled out by bytecode reading (static, not device):
- Empty text at session start: the read-only to writable switch starts the session with `manager.value`, the current text (`CoreTextFieldKt$CoreTextField$2$1$2`).
- `kb?.show()` on D-pad centre runs while the field is still read-only. It is a no-op (`TextInputService.showSoftwareKeyboard` checks `currentInputSession`). The keyboard comes from the session start (`AndroidPlatformTextInputSession.startInputMethod` calls `TextInputService.startInput()`). Harmless, left as is.

## Fix

- `TvNav.kt:203` `syncSearchField(prev, query)`: text from outside gets the cursor at the end. The field's own edits (cursor, composition) stay.
- `TvNav.kt:208` `openSearchField(v)`: opening the keyboard puts the cursor at the end.
- `TvApp.kt:1348` the field owns a `TextFieldValue`. `TvApp.kt:1352` D-pad centre calls `openKeyboard()`. `onValueChange` sets `editing` only when the text changes, so focus loss does not open the keyboard.
- `TvApp.kt:1470` a "Clear" chip with an X icon (`TvChip`, the existing TV focus style) shows when there is text. D-pad Right from the field reaches it (`TvApp.kt:1444`). Clear empties the query, focuses the field and opens the keyboard. The phone search already has the same X.

## Verification

| Check | Command | Result |
| --- | --- | --- |
| New test, before helpers existed | `./gradlew :app:testDebugUnitTest --tests com.chitram.app.TvSearchKeyboardTest` | compile failure (unresolved `syncSearchField`, `openSearchField`) |
| New and existing TV search tests | same, plus `TvSearchJourneyTest` | 5/5 and 6/6 pass |
| Full unit suite | `./gradlew :app:testDebugUnitTest` | 1056 tests, 9 skipped, 0 failures, 0 errors |
| Debug build | `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL, `app-debug.apk` 22,366,288 bytes |

Unverified: the Fire TV and Android TV keyboards with the fix. Check on device: search "animal", open a result, Back, select the field. The keyboard should show "animal" and Backspace should delete it. Then D-pad Right to Clear.

Files: `android/app/src/main/java/com/chitram/app/ui/tv/TvApp.kt`, `android/app/src/main/java/com/chitram/app/ui/tv/TvNav.kt`, `android/app/src/test/java/com/chitram/app/TvSearchKeyboardTest.kt`.
