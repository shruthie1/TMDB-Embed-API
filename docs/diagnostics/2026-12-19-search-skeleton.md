# Search skeleton stuck to the search box (2026-12-19)

## Which client

The web (chtrm2.vercel.app). The header "Chitram చిత్రం" is the web brand
(`web/app/layout.jsx:74`). The APK header is "Chitram" only
(`ui/phone/PhoneApp.kt:280`), and the APK search has no text-pill skeleton.

## Prod search (one GET, 2026-12-19T11:55:30Z)

`curl -s -o s.json -w '%{http_code} %{time_total}' 'https://chtrm2.vercel.app/api/search?q=ramayana&langs=te'`

- 200 in 0.206 s, status `success`, stale false, 21 titles.
- "Ramayana: Rise of a Legend" (656908) is at index 3.

The backend answers fast. A normal search shows the skeleton for about
260 ms debounce plus the fetch.

## Cause 1: layout (confirmed in code)

The results section had an inline `marginTop: 26`. The skeleton section had
no top margin. The focus ring on the search box is 2px with a 2px offset
(`tokens.css:152-153`), so it drew onto the skeleton pill.

Fix: one class `.search-results{margin-top:var(--space-7)}` (28px) on both the
skeleton and the results section. The inline 26px style is gone.

## Cause 2: a skeleton that never clears (code path, not reproduced live)

`getJson` returns `aborted: true` for any AbortError, not only for the
page's own cancel. The search page returned early on `res.aborted`, so a
browser-level abort left `loading=true` and the skeleton up with no retry.

Fix: return early only when this page's controller aborted or a newer query
exists. Any other abort now shows "Search unavailable" with Try again.

## APK

`SearchVm` (`ui/common/Vms.kt:741`) clears `loading` in `finally` for the
current generation, and errors show a retry. The field has 8dp bottom
padding before the card skeleton. No change.

## Tests

Added to `web/test/components/searchReliability.test.jsx`. Both failed before
the fix and pass after. Full web suite: 157 files, 1481 tests passed.

## Not verified

- No screenshot of the new spacing in a browser.
- The stuck path was not seen in prod. It is a code path that fits the
  screenshot. The fetch itself was fast.
