# TV search and sidebar — 28 November 2026

## Reproduction
On Fire TV AFTMM (API 25), typing animal and pressing Back dismissed the Amazon keyboard but moved focus to the expanded Search rail instead of the results. Before screenshot: /private/tmp/chitram-tv-ime-back-before.png.

## Root causes and branch audit
- Amazon IME consumes Back before ordinary Compose preview key dispatch. Search/Done/Go and D-pad Down already have explicit handoff paths; Next was missing. All now share the same handoff intent, with pre-IME Back interception.
- The previous result effect dropped pending intent even when the first card did not receive focus. Handoff now waits for current-query results, a focused window, and first-card placement; only actual card/Retry focus or query editing clears intent. Scroll-to-first runs before placement gating so a previously scrolled grid cannot deadlock.
- Loading/stale results wait; an empty result keeps the field; errors offer Retry. The next Back after keyboard dismissal navigates back. New query input cancels the old intent. Recent searches retain their existing handoff producer.
- Detail/Person are not rail destinations. Coercing their missing index to zero selected Search. Entry now follows the nearest ancestor tab, defaulting Home, while actual current index remains -1 so every destination remains clickable. Collapsed spatial entry allows only that target; expanded Up/Down still allow every destination, Right restores prior content.
- Detail artwork started after the reserved rail width. Claude implemented the same negative-offset widened backdrop geometry as Home; text/card padding and scrim tokens remain unchanged. Person/Search have no backdrop to extend.
- Shared focusWhenAttached was inspected: Compose 1.7.6 FocusRequester.requestFocus returns void, so its existing nonthrowing fallback is API-compatible. This handoff passes an actual focus predicate rather than relying on that fallback. Other callers remain unchanged.

## Styles ownership
Installed Claude Code implemented styles only: TV Detail backdrop geometry and 200 ms width/color transitions on mobile portrait hero indicators. Codex implemented focus/navigation and tests. Player seeker and below-player controls unchanged.

## Verification
Pending final release build and device checks; see task result for measured outcome.

## Follow-up findings from direct TV feedback
- Scaled first-card focus rings overlapped Search result counts. Claude changed vertical grid padding from FOCUS_PAD/2 to FOCUS_PAD, including the sibling generic title grid. A geometry assertion checks ring plus scale overflow.
- Play/Resume Left previously selected the geometrically nearer Back pill. Primary action Left now explicitly requests the parent rail; Up keeps normal Back traversal. Direct 1.2.72 screenshots prove Resume→Home rail and artwork beneath the collapsed rail.
- The facts block was focusable without a visual state. An experimental frame was rejected by the user on TV. Final design deliberately retains plain facts, increases labels 10.5→20px and values 14→26px, and uses four columns across available width. Claude implemented the styles. Facts retain return-target tracking and Left-to-rail behavior.
- Compose root Back exit could focus the rail before BackHandler ran. Content intercepts Back before root exit; Search distinguishes the editing field from other content; rail closes on key-up so one Back cannot also pop the page. Home delegates its final Back to the activity dispatcher.
- Search previously focused an editable field on entry and consumed Left/Right unconditionally. It now enters current results, recents, suggestions or Retry; the field stays read-only until selected. Editing explicitly opens IME; Back/actions hand off results. Navigation mode allows Left/Right/Down. Clearing recents transfers focus to suggestions. Per-screen last-focus state prevents stale requesters crossing pages; a content-entry fallback handles removed nodes.
- Title movie/279449 failed with NetworkOnMainThreadException at Api.hedged fresh connection-pool eviction (Fire OS socket close). Hedged lifecycle now runs on Dispatchers.IO; both HTTP cancellation handlers dispatch socket cancellation to IO. Other pool eviction is called by ConnectivityManager network callback, a background callback. Non-GET remains a single asynchronous request. Regression uses sockets that throw if closed on the calling thread: fails with old eviction, passes with fix, and verifies the next request succeeds.
- Website public aliases both returned homepage/API status 200 and config version 6. Served dynamic player chunk 135.c5e9d10807686b4f.js returned 200 and contains prioritizeFirst.

## Latest verification state
1.2.73 targeted native tests: 38 passed, 0 failures. Earlier full debug and release suites: 845 total each, 0 failures, 6 skips. Final full release suite: 849 total, zero failures, six skips. Final focused suite after cancellation/finally hardening: 35 passed, zero failures. Signed universal 1.2.74/versionCode 87 rebuilt successfully; Python installer/artwork checks passed (16). Fire TV disconnected after 1.2.73 installation; final facts/Search journey screenshots require reconnection.

Final artifact: /Users/SaiKumar.Shetty/Documents/Projects/local/chitram-android/Chitram-1.2.74.apk. The fresh hedge connection pool is evicted in finally on IO, covering success, both-error and page-cancellation paths. Cancellation regression confirms both calls cancel off the caller thread and the next request succeeds. Fire TV last installed version is 1.2.73/code86; it disconnected before the larger plain facts could be installed/visually checked. Final Search recents/suggestions and Back journey remain unverified on-device until reconnection. No commit/push or VM deployment performed.
