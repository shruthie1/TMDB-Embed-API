# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Security

- **Routes that fetch a caller's URL refuse non-public addresses** (server). `/m3u8-proxy`,
  `/ts-proxy`, `/sub-proxy`, `/pts-rebase`, `/api/capabilities`, `/hybrid/pair` and `/cast`
  answered with the VM's own `http://127.0.0.1:8787/api/health`. Loopback, private, link-local,
  carrier-grade NAT, multicast and IPv4-mapped forms now answer 403 `{"error":"address not
  allowed"}`. The check runs on the first request, after every redirect and on every new
  connection, so a public name that resolves or rebinds to a private address is refused too.
  One log line per refused host, without the query. A refusal never counts as a provider or
  dead-host failure. Our own media routes on our own port (`/mm/hls/`, `/showsst/m/`) still play.
  Keep-alive, pool size and the DNS fallback are unchanged for public hosts.

### Removed

- **Nexus and InsertUnit are deleted** (owner approval 2026-12-26; server, web, APK). Nexus was down
  daily; InsertUnit served Russian and English only. `/api/resolve-config` (version 10) serves
  `{"enabled":false}` for both, so installed APKs turn their own InsertUnit resolver off.
- **The `disableUrlValidation` setting is deleted** (owner decision 2026-12-26). Nothing read it or
  `DISABLE_URL_VALIDATION`; the "Disable URL Validation" box on `/config.html` changed nothing. An
  old key left in `utils/user-config.json` is ignored.
- **`GET /api/metrics` and `GET /api/debug/env` are deleted** (owner decision 2026-12-26). Both
  were admin only and nothing called them: one curl test in 14 days of VM logs, and none for
  `/api/debug/env`. `/api/admin/status` carries the same counters.
- **`GET` and `POST /api/capabilities` are deleted** (owner decision 2026-12-26). No web or APK
  code called them; the VM logs from 2026-12-12 to 2026-12-25 show two curl tests only. The web
  rewrite and the service-worker entry go with them. `?capabilities=1` on `/api/streams` still
  resolves each row's ladder and audio through `lib/media/capabilities.js`.
- **Eight dead or blocked providers are deleted** (owner decision 2026-12-25): 4khdhub, hdghartv,
  vidlink, streamflix, zxcstreams, vixsrc, videasy and dahmermovies. Each was off on the VM and
  unchanged since the 2026-12-23 check (Cloudflare block or challenge, closed service, gone CDN,
  or no Telugu). Their modules, tests, fixtures, example-config flags, legacy `/config.html`
  toggles and the "Reset" defaults that turned 4khdhub and vixsrc back on are gone. So are the
  unused `findBestMatchWithRetry` helper, the `cfClearance` config key and the stale
  `uhdmovies`, `lordflix`, `notorrent`, `VIDZEE_PROXY_URL`, `VIDSRC_PROXY_URL` and
  `MOVIESMOD_PROXY_URL` keys. Old keys left in `utils/user-config.json` are ignored.
- **Showbox is deleted** (owner decision 2026-12-25). It needed a personal FebBox token and its
  PStream host no longer resolves. Gone with it: the FebBox cookie rotation and
  `global.currentRequestConfig` in the registry, `getCookieStats`, the `febboxCookies`,
  `enablePStreamApi`, `showboxCacheDir` and `FEBBOX_REGION` config, `FEBBOX_COOKIES` in
  docker-compose, the FebBox panel and boot warning in `/config.html`, and the startup
  "No FEBBOX_COOKIES" warning. `/api/status` and `/api/admin/status` provider rows lose
  `cookieRequired` and `cookieOk`; `/api/debug/env` loses the cookie fields.

### Changed

- **Server provider lists come from the records.** Names, entry functions, labels, groups, routes,
  device-only surfaces, language, canary and heal flags are read from `lib/providers/records.json`
  in place of about 15 hand-kept lists. No behaviour changes: tests compare each list with its
  frozen value, and the fixture replay of 33 provider answers loses no row. One accepted change:
  the MultiMovies canary name is `VidBolt` (was `Vidbolt`).
- **A record that is not `on` stops its provider on the server**: out of the all-providers route,
  503 on its own route, and `enabled: false` in `/api/providers`.
- **The picture always fills the screen width** (web and APK 1.2.107, versionCode 120, every
  screen). The phone app showed black side bars because the default fell back to the whole picture
  when filling the width cut more than 10% of its height. That limit (`MAX_CROP`) is gone. The
  default is now "Fit width" on the real picture (baked bars removed): a 16:9 film on a 20:9 phone
  loses about 20% of its height, top and bottom. It re-applies on rotation and resize; an upright
  phone is unchanged. The Picture menu has one "Fit width" row as the default and no "Auto" row;
  Fit whole, Fill screen and Stretch stay. An old saved or passed "auto" value means Fit width. A
  16:9 TV still reads no frames. Known cost: a 4:3 film boxed inside a 16:9 frame keeps its side
  bars on a 16:9 TV, and a portrait clip on a TV is cut to a strip.
- **HubCloud is its own provider** (server, web and APK). It is asked directly on HDPlay4u by the
  title's own id, not through MultiMovies, so a MultiMovies gap or outage no longer hides its rows.
  Films use the IMDb id, or the TMDB id when there is none; series use the TMDB id. A film the site
  lacks is "not listed". So is a missing episode, which the site redirects to another episode of
  the series. Network and server faults stay errors. The Server menu shows HubCloud as its own
  group. The provider key is unchanged, so play history and health carry over. Config version is 8:
  the server then replaces the older Supabase record (old host, no seal secret) by itself.

- **Default picture fit is Auto** (web and APK, every screen): the picture fills the width unless
  that cuts more than 10% of the real picture height (after baked black bars), then the whole
  picture shows. It re-checks on resize and rotation. The menu shows "Auto (full width)" or
  "Auto (whole picture)", or "Auto" before the picture size is known. TV without the native bar
  gets Settings > Picture. Fit width by hand always fills the width. One shared limit,
  `MAX_CROP` 0.1, and one shared fixture for both clients. A crop found in Fill no longer stays
  after going back to Auto.
- **Seek previews show pictures for more films** (web and APK): own thumbnails first, then those of
  another row of the same title and episode when the lengths are within 90 s, then frames made on
  the device, then the time only. Frame making stays off on low-memory devices and small TVs.
- **TV: the film keeps playing while a seek key is held** (web and APK). Only the marker, time and
  preview move. One seek runs 700 ms after the key is released. OK seeks at once, Back cancels.
- **Title logos show at once on a title opened before** (web and APK): the logo address is now kept
  on the device, so the text name no longer shows first.

### Fixed

- **The Server menu no longer offers the previous episode's rows after Next episode** (web and
  APK): a list belongs to the title and episode it was loaded for.
- **TV details page**: focus goes to Play only when nothing else holds it (page, rail or update
  bar), once per title and attempt. A fast load no longer pulls focus back to Play (APK). Each
  title has its own page, so Back never leaves focus on a card that is off screen.
- **TV details page opens on Play again** (APK, broke in 1.2.104): it opened on the first actor.
  The shell no longer focuses the first control on a details page, and only an arrow key press
  counts as the viewer moving away from Play. An arrow pressed while the page is still loading no
  longer moves focus to the side menu (APK and web TV). On desktop, Play is not focused when the
  viewer scrolled while the page loaded, so Space never starts the film by surprise.
- **CastleTV finds titles whose words are joined or split differently** (server): "Aakasamlo Oka
  Tara" now matches Castle's "Aakasam Lo Oka Tara". A film TMDB lists under an English title is
  also searched by its romanised other names, with the year checked.
- **NetMirror and MultiMovies find films by their other names too** (server): when the TMDB
  title finds nothing, they search by the romanised name (TMDB 1322273 "A STAR IN THE SKY" is
  "Aakasam Lo Oka Tara"). Each hit must prove it is the film. MultiMovies needs the TMDB id on
  the page. NetMirror needs a runtime that fits or the original language. NetMirror sends at most
  one extra search per lookup. CastleTV hits need runtime or language evidence too, even for one
  row. Other names use exact forms only, and home-country names come first. OneTouchTV gets no
  other names, because it has no runtime or language to check. NetMirror and OneTouchTV now match
  joined or split words.
- **Home rows on the device** (APK): a row is no longer kept for 1 hour when the server says 10 minutes.
- **The Home banner is no longer late after a browser-cached answer** (web): the browser and the
  service worker no longer serve stored Home rows; the CDN still does.

### Added

- **Atlantic and Silverline providers** (server, played direct on web and APK). Atlantic lists one
  MP4 per audio language (RRR: Telugu 1080p and 480p); the untagged "Original" track waits for ffprobe
  and is never called Telugu. Silverline gives one HLS master with tagged audio (RRR: Telugu and
  Hindi). Both check the runtime against TMDB. Atlantic links are dropped before their 3 h end.
  Both are records with no code: a new site whose answer is JSON is added from the admin page.
- **The Home banner shows what is trending now** (web and APK): TMDB's trending-today list, in
  the user's languages, Telugu first. Top 10 titles only fill empty slides. It refreshes about
  every 10 minutes while Home is open, whatever the device clock says, and keeps the last good
  list when TMDB fails. Continue watching titles no longer lead it.
- **Continue watching is the first Home row**, Top 10 is second (web and APK).
- **Player fit works from the real picture** (web and APK): black bars baked into a file are
  found and left out, so each fit mode does what its name says. The default is the largest
  picture with nothing cut, for the current screen, and follows resize and rotation. A fit
  chosen by hand lasts for the film being watched only.
- **Focused cards have a slimmer silver ring** (web and APK). Buttons and the player keep white.
- **Details page**: Play, My List and refresh are skeleton shapes until the page is ready, no
  blank tagline line under the logo, and phones reserve the logo's height while loading.
- **Every page ends one row gap under its content** (web and APK).
- Trending lists drop titles that TMDB marks adult.
- **English is a sixth content language** (web and APK), last in Settings > Languages.
  No choice, or a saved list of exactly the old five, now means all six. Home rows ask
  English on its own and give it at most one slot in six, never a Telugu slot. A short row
  gets English only in proportion to its real length, and a row under six titles gets none.
  English counts in the audio order only when it is the only language chosen, so an Indian
  film never starts in English. Search adds 599 popular English films and series. On an equal
  or weaker match an Indian title comes first ("hit", "stree"); "heat" still gives Heat.
- **Search is one simple page** (web and APK): the field, one line of recent searches and
  trending posters; results are one poster grid, best match first, with matching people on one
  line above it. `/search?q=` opens with results.
- **Search understands more than exact titles**: spelling variants, film plus actor
  ("leo vijay"), language, year and type words ("telugu movies 2022"), and people.
- **Browse is removed** (web and APK) with its filters and the "See all" links that opened it.
  `/browse` redirects to `/search`; `/api/discover` stays for installed older APKs.
- **The live web app blocks developer tools** (`disable-devtool`): shortcuts, right-click menu,
  and an open panel sends the page to Home. Off on localhost and on TVs. Web only.
- **The player shows the film's title logo** (web and APK) on the loading screen and in the top bar, with the text when there is no logo; the loading and buffering ring gains a fading tail and a soft fade-in.
- **CastleTV films with an empty audio track at the start now play.** Vikram's Telugu track
  has no sound data for about the first 80 s, so the split failed with a 502. The server
  now sends the intro audio the other tracks share, or silence, under the same language.
  Web leaves a source whose audio segment fails three times in a row.
- **Focused player control is a solid white fill with dark ink** (web and APK): bar
  buttons, server, audio, settings and overlay buttons. It was 12% white, not visible
  over a film. Rest and mouse hover are unchanged.
- **Repeated frame times repaired on web** (`web/lib/player/tsFrameTimes.js`), the twin of
  the APK's `FrameTimes.kt`. CastleTV Vikram on a test page in Chrome: 12.96 to 24.00 fps,
  350 to 0 dropped frames. Clean files are unchanged byte for byte.
- Skill `chitram-provider-check`: checks streams as the VM, web and APK ask for them.
- **Admin design foundation (web only).** New shell, tokens, charts, table, filters,
  dialogs and toast, a redone sign-in page and a dev-only `/admin/gallery`.
  Audit and page specs: `docs/admin-redesign.md`.
  Overview, Analytics, Plays and Provider pages now share one set of words, tones,
  tile grid, problem rows, stale notes and percent format. 44 px touch targets on a
  phone, no header jump on load, all-zero charts show an empty state, and a provider
  never checked reads "Not checked", not "Healthy". The old `admin.css` is removed.
- **Self-heal keeps a history and one copy.** Each repair is stored in SQLite and
  synced to Supabase (`migrations/20261223_chitram_selfheal_history.sql`, applied by
  hand). The admin page lists repairs, what needs attention, and an undo. An undone
  value is refused for 30 days.
- **Learned variants and header rules are copied to Supabase daily,** for a new VM.
- **Nexus heals its host** from `nexus.candidates`, after a title and byte check.
- **Hedged start** (web). The first row plays at once. No media bytes after 800 ms:
  up to two other rows of the same language are checked beside it. Still none at
  2500 ms: the player moves once, to a row that has proven it sends video. A row that
  sends data but no picture is left after 6 segments or 10 s and not repeated. Headless
  Chrome, list to first frame: Naa Wife Missing 13.8 to 1.0 s, a first row that never
  answers 15.7 to 3.2 s (one cold run 5.1 s), Leo and RRR unchanged. Checking rows
  before play was tried and dropped: it cost healthy films 1.2 to 2.0 s.
- **Settings tab** (web). Four tabs; Languages now sits inside Settings.
- **Film length rule in two steps** (web). Under 0.6 of the runtime is rejected; 0.6 to
  0.82 plays with a note and gives way to a full copy. Same-name films stay strict.
- **Hedged start** (APK, phone and TV; `RowRace.Hedge`). The first row plays at once
  and is never probed. No media bytes at 1500 ms: up to two other rows of its language
  are probed. Still none at 4000 ms: the player moves once, to a proven row. A proven
  row with no frame in 10 s is left. Same contract as the web; the 1500/4000 ms
  timings are PROVISIONAL. Basis: the APK route from a Mac, 48% of healthy rows had no
  bytes at 2000 ms, 16% at 4000 ms. Unverified: no phone or TV timing yet.
- **Update bar at the top** (APK, phone and TV; `UpdateBar`). Checks on a cold start
  and on return to the app: 6 h after a check that reached the server, 30 min after
  one that failed. Dismiss hides that version for 24 h; a required update has no
  Dismiss. Never shown while the player is open. A clock set in the past counts as due.
  Settings > App updates still checks at once. Unverified on a device.
- **Failed subtitle notice** (APK). A file that does not load shows "That subtitle
  could not be loaded." (the web wording) and goes off screen. Unverified on a device.
- **Settings tab** (APK, phone and TV; `Settings.kt`). Four tabs: Home, Search, My list,
  Settings (TV rail: Search first). Languages and App updates sit inside Settings.
  Browse opens from Search. A dot on the Settings tab marks a waiting update and is
  read out. Unverified on a device.

### Changed

- **Server cards take one line** (web): at most three languages, the playing one, then
  Telugu, Hindi, English. The Audio menu and screen readers keep the full list.
- **Server cards take one line** (APK, phone and TV; `LanguageSummary`). Same rule
  as the web, no "+N". A MultiMovies row for Leo listed 27 languages over six lines on
  a phone; it now reads "Telugu, Hindi, English". Unverified on a device.
- **Video quality follows real segment size** (APK; `SegmentRates`). Phone trace
  2026-12-24 (Vikram, vidrift): the master declared 1080p at 1,128,000 bps, the
  segments ran 2.7 to 3.6 Mbps. media3 trusted the declared rate, chose 1080p on a 0.9
  to 1.7 Mbps link and stalled 4 times in 65 s. Each rendition is now judged by the
  bytes it loads, never below its declared rate. After a stall the next pick is lower.
  A level last measured 60 s ago is measured again. Unverified: not played on a phone
  since the change.

### Fixed

- **Slimmer player bar** (web and APK; `--player-*`, `CtlMetrics`). The owner found the buttons
  and their focus highlight bulky. Fire TV: buttons 60 to 40 dp, play disc 64 to 40 dp, list
  rows 56 to 44 dp, a shorter dark strip behind the bar. Web: buttons 44 to 36 px with a mouse;
  touch keeps 44 px. Web TV at 1920 wide: buttons 84 to
  52 px, icons 38 to 28 px, time text 31 to 22 px, thinner seek line.
- **Freeze just after the picture starts** (APK; `Ranking`, `AudioMenuMemo`). Joining the full
  server list built 41 MB of short-lived objects per run, and the top chip rebuilt the Audio
  sheet twice a second, so the main thread waited for memory cleanup. One run now makes 1.7 MB,
  same rows, order and languages. Fire TV, Leo: 1372 ms, then 1246 and 736 ms before; none in
  two plays after.
- **TV cut the left and right of wide films** (APK, TV). A saved "Fill" drew KGF 2 at
  2529x1080 on the 1920 wide Fire TV, 304 px off each side. The picture options sat below
  the quality rows, off screen, so the setting could not be seen. The TV bar now has a
  Picture button, as web TV does. A saved choice still wins; the default stays Fit width.
- **Home left the film playing** (APK, phone and TV; `BackHold`). Nothing paused the player
  when its screen went to the back. It now pauses and saves the place; a film still loading
  waits for the return. Web TV view does the same when the page is hidden.
  Fire TV, 1.2.99: Home paused Leo at 515.0 s, same place 12 s later, audio off. Return
  stays paused, OK plays. Home before the first frame: silent, plays on return.
- **Jerky picture on files with repeated frame times** (APK; `FrameTimes`). CastleTV's Vikram
  stamps every third frame with the time before it, and media3 skipped those frames. Fire TV:
  16.0 frames a second and 276 gaps over 60 ms in 34 s before; 24.0 and none in 64 s after.
- **Wide films name their real quality** (web and APK; `qualityName`). A 1920x820 copy
  read "820p" in the Quality list; it now reads "1080p". Standard heights are unchanged.
- **Home reads and writes its saved catalog off the main thread** (APK, phone and TV;
  `HomeVm.snapshotIo`). Fire TV 1.2.98 cold start: Main blocked 1088 ms and 1609 ms.
  `HomeVm.load` decoded the saved catalog (up to 1.5 MB) on Main, and each row answer
  encoded the whole map on Main. Both now run on one background thread, in answer order.
  Rows wait for the cache, so a cached Home shows no loading rows first. JVM, 64 pools
  (998 KB): decode 1.7 ms, encode 1.6 ms; interpreted (`-Xint`) 300 ms and 92 ms. The
  stack sampled on the TV was Compose layout, so this is one part of the block, not all
  of it. Unverified on a device.
- **Failover froze the TV** (APK; `PlayPolicy.ordered`). Fire TV 1.2.98, Leo: Main
  blocked 1237 ms and 1314 ms, one per failover. The sort parsed each row's url
  (`fileKey`) on every comparison, and a failover sorts 5 to 8 times. Each key is now
  worked out once per row. Real lists of 60 to 85 rows: `fileKey` calls 379 to 541 down
  to one per row, JVM 4.99 to 0.74 ms per sort, order the same in 624 cases. Unverified
  on the TV.
- **Server length facts reach the device row of the same file** (APK; `FileTags.mergeLength`).
  Leo: the `?full=1` answer marked a VidBolt file 6407 s and `lengthSuspect`; the merge
  onto the device row kept only its languages. Both same-file merges now carry
  `durationSec` and `lengthSuspect`, onto every device row of that file. A device row that
  measured full length does not take a mark for a short server length. The row stays
  listed and pickable. Unverified on a device.
- **Old loading text on a new play** (APK; `PlayerVm.clearLoading`). The TV showed "VidBolt 1
  didn't start. Trying CastleTV. 3 of 3 tried" from the play before. The card draws once
  before `start()`, and `leave()` kept the attempts, labels, clock and health probe.
  `leave()` and every start now clear them. Fire TV, 1.2.99, Leo: the text was clean.
- **Subtitle files no longer hold up the first frame** (APK; `ExternalSubs`). media3
  1.5.1 waits for every attached subtitle file before it plays. Phone trace 2026-12-24:
  one host answered in 8.4 s and the first frame came 4.7 s after video and audio were
  ready, with subtitles off. Files from outside the stream are now drawn by the app's
  caption overlay. Off fetches nothing; on fetches in the background. Subtitles inside
  an HLS stream stay media3 text tracks. Unverified on a device.
- **TV loading freeze** (APK; `SourceJoin`). Fire TV Stick 4K, 1.2.97: the main thread
  blocked 2964 ms and 5317 ms. The 5317 ms block ended 3 ms after the 64-row `?full=1`
  follow-up merge; the same work takes 89 ms on a Mac JVM. Late rows are now ranked and
  labelled off the main thread, in arrival order, and no row or language is dropped.
  The 2964 ms block has no proven cause. Unverified on the TV.

- **Repeat opens hit the streams memo again** (server). Prod 2026-12-23 19:56
  to 12-24 04:56 UTC: 23 lookups, 15 of them repeats, 0 hits. insertunit
  (HTTP 422 on every title, breaker open) blocked 14, a cached partial 2 more.
  An answer whose only unknown providers are breaker-skipped, or served from
  their own cached partial, is now memoised until that breaker reopens or that
  partial ends, at most 5 min. It stays marked (`providerErrors`, `no-store`)
  and is dropped as soon as such a provider is back. New log lines:
  `memo-store`, `memo-skip why=`, `memo-hit`, `memo-drop`. VM copy, 1417487:
  first open 2050 ms plus follow-up 11765 ms, second open 55 ms (16 Telugu rows).
- **Nexus results after the probation cut are kept and counted** (server).
  Prod 2026-12-24 03:18: Nexus was cut at 8000 ms and finished at 10331 ms
  with 7 rows (1 Telugu), all thrown away; 171 attempts, 0 successes kept it on
  probation. The late end is now its one counted outcome, and its rows are
  cached for the next open. VM copy: cut at 2000 ms, done at 3565 ms,
  successes 0 to 1, next open 150 ms with the Nexus Telugu row.
- **Nexus checks its HLS servers beside its files** (server), not after them,
  and logs `[nexus] steps` per run. The HLS servers stay one after the other,
  so a quota answer still stops the rest.
- **VidBolt relay rows are judged by their own bytes** (server). One relay host
  (proxy.vidbolt.xyz) fronts many sources. On RRR 579974 the 6-audio master
  answers 403 "upstream refused" on every segment, while the Tamil and Hindi
  masters on the same host serve real MPEG-TS. A passing first-segment check
  left no mark, so the host's 403 record sank the Tamil and Hindi rows too.
  A passing check now marks the row `byteCheck {ok: true}`, and an image at
  byte 0 marks that row `disguised`, in place of the 6 h per-host guess.
  Checked on the VM: Tamil and Hindi rows now `ok: true` and decode 4 s.
- **Web plays of a title with no TMDB runtime are counted again** (web). The
  web sent its success report only after the runtime check passed, so a
  series with no runtime on TMDB (India's Got Latent, tv/262838) never
  reported a play. The player now reports such a play after 10 s of real
  play, once the full record confirms the runtime is absent. The APK already
  did this (PlayerVm.checkRuntime).

- **A series episode is checked against its own runtime** (web). The web
  compared every episode with the series runtime, so an episode under 82% of
  it was rejected as the wrong title, and subtitle files cut for the real
  length were dropped. The player now uses the episode runtime, then the
  series runtime, then unknown, as the APK does. It follows next-episode and
  auto-advance.

- **A title where every row fails no longer loops** (web). On 2026-12-23 a TV
  browser on movie/1793054 re-resolved 261 times in 18 minutes and sent 367
  failure reports: every row was 99 min against a 138 min runtime, and each
  round re-resolved and got the same files back. Failover now re-resolves
  once per play, then shows the "Couldn't play any source" card with Try
  again and Pick a source. One row's failure is reported once per play.

- **A film plays when independent sources agree on a shorter length** (web).
  movie/1793054 is 138 min on TMDB, but every file is the same 99.4 min cut
  (CastleTV 5965.8 s, MultiMovies 5965.76 s), so every row was rejected.
  When every row has failed and two sources with known, different origin
  hosts and providers agree within 60 s, at 0.6 of the runtime or more and
  40 min or more, that length plays, Telugu first, before a re-resolve. A row
  on our own server (castle-demux) never counts as a source. A pending full
  list is waited for first (20 s cap). A full-length row always wins. The
  NetMirror 600 s clip and trailers never pass. Those rows' failure reports
  are held and dropped, so the play reports ok. Also: an hour-long
  play gets its re-resolve back, and the episode runtime lookup gives up
  after 10 s. Headless play, 2026-12-24: CastleTV Telugu, 0 failure reports.
- **The APK plays an agreed shorter length too** (phone and TV). Same rule as
  the web (`PlayPolicy.Agreement`): when no row is left, the agreed rows come
  back and the best Telugu row plays, reported ok. While the full list is
  pending the player waits for it first (paused, 20 s cap). A row with no known
  origin never counts as a source. The row is chosen before the length is
  accepted. With no agreement the last row keeps playing, as before. The APK
  never looped: the automatic refresh runs once per play. It now comes back
  after 10 s of confirmed play, so a late link expiry refreshes again. A row's
  failure is reported once per play; before, a refresh replayed every row and
  could report it twice. Played on the phone and TV emulators, 2026-12-24:
  CastleTV Telugu 720p, no runtime failure sent. Not played on a real device.

- **HubCloud, GD mirror and Cineverse work again after two sites moved**
  (server, web, APK). On 2026-12-23 `m1.multimovies.bar` moved with a 301 to
  `m1.multimovies.living`, and `hdplay4u.tv` moved to `hdplay4u.net`. The
  defaults now name the new hosts. The old hosts stay in the allow-lists, so
  cached rows with a `.tv` Referer keep playing.
- **A moved upstream heals itself, after the title proof** (server, APK).
  A 301/302/307/308 from the configured base is now a candidate only: https,
  a public host, the same path, one hop, and the same brand with another TLD
  or subdomain. The provider's own title-ID proof must pass before the host is
  used. The move is stored only after a source plays there, for the normal
  7-day heal TTL, renewed while in use, with one history row. Admin can undo
  it, and an undone host is not used again for 30 days. A provider whose
  upstream moved is not quarantined for it. A different brand is never followed: admin shows
  "moved to <host>, needs approval". Shared helper:
  `lib/selfheal/redirectMove.js`, Kotlin twin `RedirectMove.kt`.
- **A reset on the HubCloud player page is tried again** (server, APK). The host
  resets some connections before it answers, which hid the move.

- **A cached VidRock Atlas or Astra link no longer outlives its master**
  (server). Their `ngcloud.app` masters state no expiry but answer 404 about
  50 min after the link appears, and the api repeats the dead link for 4 to
  12 min (VM watch, RRR 579974, 2026-12-23). `lib/urlExpiry` remembers when
  each such link was first seen and ends every cache entry holding it 45 min
  later; the row itself is never dropped on that guess.

- **A failed Telugu guess no longer stays above a working untagged row** (web,
  APK, server). A row labelled Telugu only by a page or name, which failed 2 or
  more times on that title with no success since, now ranks below an untagged
  row that played or passed its byte check, and above every other language.
  Tagged and Castle-listed Telugu rows never move; nothing is dropped
  (`lib/media/guessDemotion.js`, `langRank`; Srimathi 1737773).
  The guess gets another chance 7 days after its last failure; one more failure
  demotes it again. A file of the wrong length stays demoted.
- **Web subtitles list Telugu first** (up to 3), then English (up to 6), as the
  APK does. Song, trailer and wrong-cut files are dropped by the listing and by
  cue count and span, so RRR's Telugu song file is never picked.
- **A reset MultiMovies connection is tried again** (up to 3 times). One reset
  used to fail HubCloud, Cineverse and GDMirror together for that title.
- **Plays from a device with a wrong clock are counted.** `/api/events` rejected
  them as `stale`. It now corrects the time (`sentAt` from the APK, else the
  arrival time) and logs the offset as `clock=`.
- **Title 404s from OneTouchTV and HubCloud count as empty, not error,** in the
  provider metrics.
- **Repeat opens use the streams cache again.** With a Telugu row in hand, a
  breaker-skipped provider that never returns Telugu no longer makes the answer
  `no-store`. It is named in `providersSkipped`, and the answer is kept 5 min.
- **A title a slow provider does not have is not waited for twice.** A "not in
  my catalogue" that lands after the provider deadline is kept for 3 min.
- **Failover does not pick the same dead file again** (web and APK). A row with
  the same file as a failed row goes last. It is never dropped.
- **Nexus plays again.** It now lists one MP4 per audio track. Each track is a row,
  read from the file CDN with the site's Referer.
- **CastleTV keeps Telugu labels.** One tag on files listed as different languages
  is the packager's default (Adipurush `eng`), so the listed languages stay.
- **Dead VidBolt rows are marked before Play.** The first-segment check waits 5 s,
  not 1.5 s (server and APK). A `tel` tag in the MP4 header proves a Telugu row.
- **ShowsSt answers a miss in about 11 s, not 30 s.** Sources are asked together
  once the first has no answer, inside a 15 s budget.
- **DahmerMovies (off) keeps every file,** not the top 5.
- **ShowsSt plays titles whose files answered 403.** The API's inline playlist is
  served from `GET /showsst/m/...`. Deploy the server before the APK. Quality and
  subtitles come from the API too.
- **Failover tries another Telugu source before a Hindi-only one** (web and APK).
- **CastleTV matches the year.** VIDOUT adds the orion, bigbang and kisskh folders.
- **Signed Akamai links expire on time** in the cache (`hdnts`, `hdntl`).
- **Nexus asks its own site when MultiMovies has no page** (Srimathi).
- **Row subtitles list Telugu, then English, first,** so older APKs find them too.
- **The playing server's own subtitles are offered** (web and APK): Telugu, then
  English, 3 each, chosen before the cap. Vidrift, Insertunit and VidRock rows now
  carry them. The APK starts on a checked catalogue file when there is one.
- **Vidrock drops placeholder servers.** The byte check also reads a middle segment.
- **Web play reports.** A failure is reported once, buffering before the first
  frame is not counted, and a failed play keeps the last good startup time.

### Released

- **APK 1.2.86 (versionCode 99) (2026-12-20).** Ships HEAD 60afa86:
  - Audio track follows the full language order (7e2e60a). With languages
    te,ta,hi, a row with hi DEFAULT and ta now plays Tamil, not Hindi. The
    manifest DEFAULT decides only when no language in the order matches.
  - Baked route table: vidrock, vidout and gdmirror globalexportgoods.shop
    are direct (2c73d10).

- **APK 1.2.85 (versionCode 98) (2026-12-19).** Ships HEAD 82533e1:
  - Direct-first playback. The APK plays a row direct and falls back once
    to the proxy before the first frame.
  - One provider route table (`lib/routing/providerRoutes.js`). The APK
    reads it from `/api/resolve-config` `routes`, else the baked copy.
  - VidBolt MP4 rows and ShowsSt sources revived on server and APK.
  - Self-heal: no false-dead marks on 403/429, bounded canary checks,
    daily quota backoff.
  - Seek-bar thumbnails, fetched direct with the row headers.
  - Captions in the HubCloud look, 2-line folding, mojibake fix.
  - Subtitles from the wrong film are dropped (rule below).
  - TV left rail at its narrow 1.2.77 inset.

### Fixed

- **APK subtitles from the wrong film are dropped (2026-12-19).** OpenSubtitles
  lists 8 files for Baahubali 2 (tt4849438) that hold Power Rangers (2017)
  text, one of them tagged Telugu. The APK now applies the web rule before
  a file reaches the player: at least 20 cues, and the last cue at 0.88 of
  the runtime or later. A file that cannot be read in 4 s is kept.

- **TV left rail back to its narrow inset, APK 1.2.84 (2026-12-19).** APK
  (versionCode 97). 1.2.80 moved the rail to the 5% overscan inset: icons at
  x 125 and content at x 189 of 1920. The rail is back at the 1.2.77 inset:
  icons at x 30, content at x 108. The right margin and the top inset stay.

- **Picking another server works or says why, APK 1.2.83 (2026-12-19).**
  APK (versionCode 96). On 1.2.82, 3 of 4 hand picks on O.M failed. Fixes:
  - A row already known as refused is not played again. The current picture
    stays, with a notice. With nothing on screen, the best live row plays.
  - A hand pick that fails before its first frame goes back to the row that
    was playing, at its position. No refresh of every provider, no device
    twin. On-device rows keep their one re-resolve.
  - Only a server `byteCheck` of HTTP 403, 404 or 410 sinks a row. A
    `timeout` or network error no longer does.
  - Play starts the top row at once. The next rows of its language are
    checked in the background. 1.2.82 waited 1.4 s for that check.

- **A dead link is skipped in about a second, APK 1.2.82 (2026-12-19).**
  APK (versionCode 95). On 1.2.81, picking VidBolt on O.M took 32.1 s to
  reach HubCloud. Three fixes:
  - Rows kept by an older app build are dropped after an update. 1.2.81
    replayed a VM answer kept by 1.2.80, which had no `byteCheck`.
  - A media segment answering 403, 404 or 410 before the first frame moves
    to the next row at once: no 10 s wait, no proxy retry, no refresh. A
    manual pick goes back to the row that was playing.
  - On Play and on each failover, the first segment of the next 2 to 3 rows
    in the same language is checked at once (1.5 s cap). The best row not
    refused plays. Language order never changes. Refused rows are kept.

- **VidBolt rows with a refused segment no longer stall playback, APK 1.2.81
  (2026-12-19).** APK (versionCode 94): the app reads the server `byteCheck`.
  A VidBolt row whose first segment answers 403 ranks lower inside its
  language, and on a 403 the player moves straight to the next row with no
  refresh or re-resolve. Telugu stays first. No server change.

- **Web and APK polish, APK 1.2.80 (2026-12-19).** Web: search shows a
  skeleton while results load, the player Settings sheet is no longer empty,
  sizes are fluid across widths, and the wordmark scales with the brand
  tokens. Home rows: Recent and Top 10 follow the selected languages and drop
  titles already shown higher up. APK (versionCode 93): TV search no longer
  crashes and its keyboard works with the remote, screens size for phone,
  tablet and TV (`ScreenSizing.kt`), and home rows dedupe without a race.
  This release has no server code change: the 2026-12-19 provider and
  play-count work is in the earlier commits. The Supabase
  `chitram_play_daily` SQL is still not applied.

- **Telugu playback starts sooner (2026-12-19).** A Telugu row from a
  provider with a good measured startup and failure rate answers at +400 ms,
  not at the 2.5 s floor, and ranks first inside the Telugu group. The web
  prewarm also fetches the full answer when the first is partial. The APK
  details page asks the VM after the dwell and Play joins that call. The APK
  starts at the 480p rung (1 Mbps cap). Telugu 5.1 is picked when the device
  outputs 5.1. MultiMovies rows whose first segment is refused (403) sink.

- **A non-Telugu row started while Telugu existed (web and APK).** TMDB 656908,
  2026-12-19: Castle had 0 rows and NetMirror's breaker was open, so the first
  answer left at +2.5 s with Russian and Hindi rows; MultiMovies Telugu came at
  +3.35 s. With no Telugu row in hand the server now waits for one (then 400 ms)
  or for every provider that can still bring one, within the 12 s budget. The
  wait set comes from 7 days of measured Telugu hit rate and latency (store v9,
  `TELUGU_WAIT`). A Telugu row that arrives later replaces a non-Telugu row once,
  in the first 60 s, unless the viewer chose by hand. A play without Telugu no
  longer confirms its row or becomes the remembered provider.

- **HubCloud (HDPlay4u) returned no rows on every title.** The page now leaves
  `streams[].m3u8_url` empty and seals the URLs in `__PA_PLAY__.k` (v2: sha256
  proof of work, then a sha256 keystream). `lib/mmhub/hubcloudV2.js` decodes it
  without running page JS, in about 50 ms, with the secret from
  `hubcloud.sealSecrets` (first is current, the rest are fallbacks). All secrets
  failing raises `HubCloud seal secret rejected`, which the MM canary reports. A
  failed master is retried on the title's `rv` relay hosts. A failed host is
  skipped for 12 h and the last good host goes first. Live check, TMDB 1709391:
  one 1080p row on neopulse.vip, audio Hindi, Tamil, Telugu, Kannada, Gujarati,
  Malayalam. v1 pages still use the plain URL.

- **Title matching served the WRONG FILM on accented titles.** `normalizeTitle`
  stripped to `[a-z0-9]` without deaccenting first, so a macron became a SPACE:
  `"Bahubali: The Beginning"` (a-macron) normalised to `"b hubali the beginning"`.
  Neither match pass hit CastleTV's `"Baahubali: The Beginning"`, and a substring
  fallback then matched a DIFFERENT film literally titled `"Beginning"` at
  `rows[0]`. We played that film and reported Bahubali as Tamil-only. A census of
  15 real Indic titles found **11 normalising to garbage** (`"Arya"` -> `"rya"`,
  `"Kantara"` -> `"k nt r"`); after the fix, 0 of 15.

- **`utils/titleMatch.js` replaced.** The 1.3.0 entry below describes a ported
  fuzzy scorer (Dice bigrams + token Jaccard + weighted threshold). It was never
  wired up - no provider imported it - and measured against the cases above it
  scores the correct `"Baahubali: The Beginning"` row at **0.354** and returns
  nothing, rejecting both it and the two titles recovered below. It is replaced
  by a rule-based matcher shared by all five title-searching providers
  (castletv, netmirror, onetouchtv, 4khdhub, dahmermovies), which previously
  each carried their own copy of these rules - which is why every earlier fix
  landed in only one of them.

  The governing rule is **a wrong match must lose to no match**: there is no
  `rows[0]` fallback anywhere. A provider that cannot identify the title returns
  nothing and lets another provider win, because a wrong stream that plays is
  undetectable downstream.

- **False negatives found by resolving live titles** (measured 2026-09-21,
  streams before -> after):
  - `Salaar: Part 1 - Ceasefire` (770906), listed as bare `Salaar`: **1 -> 13**
  - `Ponniyin Selvan: Part I` (660046), listed as `Ponniyin Selvan`: **1 -> 7**
  - `Kalki 2898-AD` (801688), listed as `Kalki 2898 AD (Hindi)`: now matches
  - `Pushpa 2 - The Rule` (857598), listed as `... (Reloaded Version)`: now matches

  Each was fixed by a MORE PRECISE rule - part numbers, language tags, edition
  tags - never by loosening. A guard was added at the same time: different part
  numbers can never match, so `"Ponniyin Selvan: Part Two"` cannot answer a
  request for Part I. Both rows came back in ONE result set.

- **A release-group tag was read as a language.** `"...AAC5 1-[YTS MX]"` produced
  `languages: ["Yts mx"]`, which the UI offered as an audio choice;
  `canonicalLanguage` title-cases anything it does not recognise. The bracket
  parser now accepts only known languages; the structured `languages` field
  still accepts anything.

- **VaPlayer's language was discarded.** Its `name` is bare `"VaPlayer"` with the
  release string in `title`, and language parsing read only `name || title`. On
  628241 (a TELUGU original) it returned a file explicitly marked `HINDI` with
  `languages: []`, so nothing warned the viewer it was a dub.

### Added

- **One Audio control regardless of how a provider ships languages.** Providers
  express multi-language two ways: one master with muxed tracks (CastleTV demux,
  4 tracks on 811941) or ONE STREAM PER LANGUAGE (770906: 13 streams that are
  really 6 languages x 2 qualities). Only the first reached the Audio button, so
  on Salaar it showed a single dead entry while the other five languages sat
  unlabelled in the Source list. `web/lib/player/audioOptions.js` unifies both;
  the in-file switch is preferred when available because it keeps playback
  position.

- **`utils/TITLE_MATCH_BASELINE.md`** - measured baselines with the commands that
  produced them, the guards that must never regress, and which zero-result titles
  are CORRECT (preview-gated or genuine catalogue gaps) rather than bugs.

## [1.3.0] - 2026-08-19

### Added
- **7 new providers ported from the Infinite-streams v5.0.0 Stremio addon** (CommonJS ports, registered in `providers/registry.js`):
  - `streamflix` - StreamFlix direct MP4 links (30-min `data.json` cache + Firebase episode lookup).
  - `vaplayer` - VaPlayer HLS streams resolved by IMDb ID.
  - `castletv` - CastleTV streams via AES-128-CBC encrypted API (`api.hlowb.com`), per-track + shared fallback, subtitle support.
  - `hdghartv` - HDGharTV title search with fuzzy match + IMDb ID verification, quality-sorted links.
  - `netmirror` - Netflix direct (embed-tmdb) plus NewTV platform fallback (Netflix/Prime Video/Hotstar/Disney) with rotating discovery domains.
  - `onetouchtv` - OneTouchTV streams via AES-256-CBC custom-base64 API (title/season matching + IMDb verification + absolute-episode resolution).
  - `zxcstreams` - ZXCStreams multi-server backend (icarus/berkas/orion/athena) with dynamic domain discovery and shared-token flow.
- **New shared utilities**: `utils/titleMatch.js` (fuzzy title matching port; never wired up, replaced in Unreleased - see above), `utils/tmdbTitleToImdb.js` (TMDB title→IMDb resolution with cache), `utils/cinemetaEpisodes.js` (episode counts per season).
- **Configurable provider-check TMDB ID**: the title used by dashboard functional checks is now editable in the Server Status panel (default `278`, env `PROVIDER_CHECK_TMDB_ID`). Persisted via `POST /api/config`, reset via Clear All, and exposed through `/api/status` as `providerCheckTmdbId`.

### Fixed
- **Vidlink provider**: Rewritten for the new API format — parses `stream.qualities` into one stream per quality (best-first), no longer relies on the removed HLS proxy format. Requires a working CDN (some CDNs 429 server-side requests from blocked IPs; browsers play direct URLs fine).
- **`utils/tmdb.js`**: Now reads the TMDB API key via `utils/tmdbKey` (normalized `tmdbApiKeys`) instead of the deleted legacy `config.tmdbApiKey` field, so `getDetails`/`resolveImdbId` work with the current config schema.
- **castletv quality parsing**: Quality is now parsed from `resolutionDescription` (SD 480P / HD 720P / FHD 1080P); streams are deduped per URL keeping the highest resolution (eliminates the "2024p" year-match bug).
- **docker-compose.yml**: Fixed broken YAML indentation on the `BIND_HOST` environment entry that prevented `docker compose up` from parsing.

### Changed
- Version bumped to **1.3.0** across `package.json` and `package-lock.json`.
- `.env.example` refreshed to the current schema (`API_PORT` instead of legacy `PORT`, placeholder TMDB key, documented multi-key JSON array).

### Documentation
- **README fully rewritten** to match the current project state: 13-provider list, accurate authentication docs (`utils/auth-users.json`, default `admin` / `change-me`), corrected environment variable table, complete endpoint + proxy route reference, plugin example mirroring the real `providerFunctionMap`, and a new "Server Status & Functional Checks" section.

---

## [1.2.0] - 2026-08-19

### Removed
- **LordFlix provider**: Permanently removed — upstream API `snowhouse.lordflix.club` (and `lordflix.org`) no longer resolves in DNS. `enc-dec.app` is a passthrough signer and returns signed URLs for the dead host; no compatible successor API exists (`lordflix.gd` / `lordflix.app` are unrelated clones using TMDB-ID + iframe embeds, not the snowhouse API).
- **NoTorrent provider**: Permanently removed — taken down by its developer; the Stremio addon API bridge (`addon-osvh.onrender.com`) is no longer available.

---

## [1.1.1] - 2026-05-29

### Removed
- **MoviesMod provider**: Permanently removed — `moviesmod.farm` returns HTTP 403 with Cloudflare managed challenge (`cf-mitigated: challenge`). No server-side workaround exists without a browser runtime.
- **VidZee provider**: Permanently removed — hardcoded AES-256-GCM salt is no longer valid against VidZee's current API key blob, causing all decryption to fail.

### Fixed
- **LordFlix provider**: Updated upstream domain (`network.hasta-la-vista.site` → `snowhouse.lordflix.club`) and refreshed server list (10 servers).
- **Docker startup crash**: Added missing `COPY proxy ./proxy` to both build and runtime stages in `Dockerfile` — `apiServer.js` unconditionally requires `./proxy/proxyServer` at startup.

---

## [1.1.0] - 2026-05-16

### Dependency Security
- **npm vulnerabilities fixed**: Upgraded `cheerio` (1.0.0 → 1.2.0) and `axios-cookiejar-support` (6.0.2 → 7.0.0) to eliminate 14 vulnerabilities (including `undici <=6.23.0` high/critical CVEs). Result: 0 vulnerabilities.

### Added
- **Videasy provider**: 10-server parallel scraper via enc-dec.app decrypt relay.
- **Vidlink provider**: Single-stream HLS source via enc-dec.app encode relay.
- **LordFlix provider**: 9-server scraper via enc-dec.app (replaces defunct Vidsync).
- **NoTorrent provider**: Stremio addon API bridge (`addon-osvh.onrender.com`).
- **DahmerMovies provider**: Open-directory direct file link scraper with proxy rewrite.
- **GitHub Sponsors button**: Official iframe embed in admin sidebar and README badge.

### Removed
- **Vidsync provider**: All 6 servers returned HTTP 401 — API locked. Replaced by LordFlix.
- **MP4Hydra provider**: Dead upstream, removed entirely.
- **UHDMovies provider**: Dead upstream, removed entirely.
- **vidsrcextractor.js**: Unused legacy file removed.

### Fixed
- **Provider enable/disable not working at runtime**: Removed the startup-time enabled/disabled filter. All providers are now always loaded into the registry array. `listProviders()` and `getProvider()` now call `isProviderEnabled(name)` which reads the live `config` object on every call. Changes take effect immediately without a server restart.
- **Showbox/FebBox provider**: Restored with correct `responseType:'text'`, AJAX headers, and double `ui=` cookie bug fix.
- **MoviesMod provider**: Updated class-based selectors and added support for `links.modpro.blog`, `cloud.unblockedgames.world`, `tech.examdegree.site`, and `driveleech.net` domains.
- **VixSrc provider**: Corrected to proper 2-step API flow.

---

## [1.0.9] - 2025-11-19

### Removed
- **Showbox/FebBox/PStream provider**: Permanently removed due to PStream API being protected by Cloudflare bot detection, making it inaccessible without complex proxy infrastructure
  - Deleted `providers/Showbox.js` and backup files
  - Removed FebBox cookie management from configuration panel
  - Removed `FEBBOX_COOKIES`, `SHOWBOX_CACHE_DIR`, and related environment variables
  - Cleaned up all Showbox-specific logic from provider registry
  - Removed FebBox/PStream configuration UI panel and related functions
- **Unused dependencies**: Removed 121 packages including puppeteer, patchright, puppeteer-extra, puppeteer-extra-plugin-stealth, and vm2 (~200MB+ saved)
- **Unused utility files**: Removed `cloudflareBypasser.js` and `jsunpack.js`

### Fixed
- **VidZee provider**: Updated to support two-stage AES decryption with dynamic API keys. The provider now fetches an encrypted key from `https://core.vidzee.wtf/api-key`, decrypts it using AES-256-GCM with a hardcoded key, then uses the result to decrypt video URLs with AES-256-CBC. Includes 1-hour API key caching for performance.
- **4khdhub provider**: Added support for `links.modpro.blog` domain (site migrated from `modrefer.in`).
- **moviesmod provider**: Added support for `links.modpro.blog` domain alongside existing `modrefer.in`.
- **uhdmovies provider**: Fixed domain to use `uhdmovies.rip` instead of outdated `uhdmovies.mov`. Added automatic domain replacement for stale scraped URLs. Created new `utils/linkResolver.js` utility to handle driveseed/driveleech download button extraction (supports Instant Download, Resume Cloud, Resume Worker Bot, Direct Links CF Type 1).
- **Provider registry**: Fixed `listProviders()` to return all available providers with their enabled status, not just enabled ones. Config panel now shows all 6 providers correctly.

---

## [1.0.8] - 2025-10-03

### Added
- Added `processStreamsForProxy` so the aggregate and provider-specific endpoints automatically rewrite stream URLs through the internal `/m3u8-proxy`/`/ts-proxy` layer whenever `enableProxy` is turned on, stripping provider headers safely.

### Changed
- Showbox provider overhaul: filesystem-only caching (Redis removed), smarter FebBox cookie selection with region fallbacks, TMDB title/image validation that recognises romanized names, plus cached HEAD size lookups for faster listings.
- Vixsrc provider rewritten to parse the `window.masterPlaylist` payload (token + expiry), returning a single master playlist with English subtitle lookup and correct Referer headers.
- Config loader now prefers `utils/user-config.json`, dedupes TMDB keys, defaults provider enable flags to `true`, and scrubs legacy proxy env values when mirroring overrides back to `process.env`.
- 4KHDHub provider permanently drops `.zip` archive links instead of trimming extensions and improves host distribution logging.
- Provider registry dynamically enumerates available modules (removing MoviesClub/Xprime remnants) while keeping per-request cookie stats for the admin debug panel.

### Removed
- Deleted legacy `providers/moviesclub.js`, `providers/xprime.js`, and other unused proxy/auth remnants that were no longer referenced.

### Fixed
- Aggregated responses now obey the proxy flag without client changes—streams returned from `/api/streams/...` are proxy-wrapped and omit upstream header hints when `enableProxy` is active.

---

## [1.0.7] - 2025-09-21

### Added
- VidZee provider: definitive AES-256-CBC decoder (replaced heuristic token attempts). Decodes newly obfuscated `atob(token) => ivBase64:cipherBase64` structure using padded key `qrincywincyspider` and PKCS7.
- Tail segment acceleration: internal tail prefetch map (`tailPrefetchMap`) with TTL cleanup and configurable `tailPrefetchKB` (default 256 KB) now documented and instrumented.

### Changed
- Proxy range negotiation: clarified interaction between `progressiveOpen` and synthetic initial partial (auto-suppression when progressive active). Additional debug logging around tail cache hits and forced host overrides.
- VidZee streams now always return direct decrypted URLs (per-stream `originalToken` retained for debugging when `VIDZEE_DEBUG=1`).
- Updated README version badge to 1.0.7.

### Fixed
- Eliminated edge cases where encoded VidZee tokens were leaking through without decoding.
- Reduced VLC initial loop behavior via tail prefetch serving last-byte probes from cache faster (combined with earlier 1.0.6 range logic).

### Notes
- Future proxy tuning items (size meta map, dynamic progressive growth) tracked but not part of this release.

---

## [1.0.6] - 2025-09-20

### Removed
- MoviesClub provider (multi-server scraping complexities & Turnstile challenge; deprecated permanently)
- Xprime provider (upstream Xprime.tv offline due to security changes)
- 4khdhub provider: all `.zip` archive links are now omitted entirely (previous releases experimented with stripping the extension which produced non-playable pseudo-MKV links)

### Added
- Structured multi-server debug instrumentation (session summaries, per-fetch metrics, pattern counters)
- Turnstile challenge detection & bypass attempt scaffold (synthetic `/rcp_verify` token posting)
- Optional internal stream proxy (`enableProxy` flag): mounts `/m3u8-proxy`, `/ts-proxy`, `/sub-proxy` with playlist + segment + subtitle handling and segment prefetch cache.
- Proxy range management features:
  - `clampOpen` (default on) – caps ambiguous open-ended `bytes=0-` requests to a bounded initial window (`openChunkKB`, default 4096 KB)
  - `progressiveOpen` (default on) – incremental expansion of the head range on successive `bytes=0-` requests instead of a single huge span
  - `initChunkKB` (default 512 KB) – size of the synthetic initial 206 response when neither clamp/progressive produce a range and `noSynth` is not set
  - `tailPrefetch` (default on) + `tailPrefetchKB` (default 256 KB) – asynchronous fetch & in-memory cache of the file tail to satisfy rapid VLC tail probes
  - `force200` (opt-in) – normalizes upstream 206 responses to 200 for diagnostics
  - `noSynth` (opt-in) – disables synthetic initial partial response generation
- Tail prefetch TTL cleanup task (30 min window) and in-memory maps for: segment cache, open range clamp, progressive growth, and tail buffers
- Host routing overrides: `pixeldrain.*` & `video-downloads.googleusercontent.com` are forced through `/ts-proxy` (extensionless or ambiguous content)

### Changed
- Centralized multi-server request headers with realistic `sec-ch-ua*` & `Sec-Fetch-*` values
- Added retry, rotating User-Agent, and cookie jar logic to multi-server fetch pipeline
- Showbox provider priority map updated after Xprime removal
- README/Docs trimmed to reflect current active providers only
- When `enableProxy` is active, stream response objects have their original `headers` field removed (proxy handles all required headers internally)
- 4khdhub provider now filters out archive endpoints instead of attempting extension normalization (prevents feeding ZIP files to players)
- Open-ended range handling improved to reduce VLC negotiation loops by throttling first-pass read size and growing progressively
- Synthetic initial partial response is automatically suppressed when `progressiveOpen` is active (real range growth preferred)

### Fixed
- Ensured multi-server fallback attempts (direct rcp player/m3u8 extraction) operate with improved diagnostics
- Eliminated repeated VLC tail probe stalls caused by archive masquerading as video content (root cause was filtered by dropping `.zip` URLs)

### Documentation
- Updated README version badge to 1.0.6 and provider list (removed MoviesClub & Xprime, clarified active providers list)
- Added proxy tuning parameter reference (clamp/progressive/tail prefetch, synthetic partial, force200) and host override notes
- Expanded explanation that per-stream headers are stripped when proxying is enabled

---

## [1.0.5] - 2025-09-19

### Improved
- 4khdhub provider: Permanently block `r2.dev` FSL links (previous optional flag removed).
- Added Referer/Origin headers automatically for FSL Server links during validation (prior to block enforcement ensured proper behavior).
- Tightened URL validation: removed unconditional trust for `r2.dev`; validation logic now consistent across hosts.
- Host distribution instrumentation logs final hostname counts for easier diagnostics.
- Preserved HubCloud worker `.zip` links by stripping the `.zip` extension instead of discarding them (enables direct playback attempts).

### Notes
- `r2.dev` links are always removed from final output; no env flag required.

---

## [1.0.4] - 2025-09-18

### Changed
- Unified stream object schema standardized:
  ```json
  { "title": "…", "url": "…", "quality": "…", "provider": "…", "headers": { } }
  ```

---

## [1.0.3] - 2025-09-17

### Fixed
- Server now binds to `0.0.0.0` by default so Docker port publishing works correctly from the host. Added `BIND_HOST=0.0.0.0` in Dockerfile and compose.

### Notes
- If you were seeing `ERR_CONNECTION_REFUSED` on `http://localhost:8787`, pull the latest image or rebuild, then re-run with `-p 8787:8787`.

---

## [1.0.2] - 2025-09-17

### Fixed
- Standardized Docker port to `8787` everywhere (Dockerfile `EXPOSE`, compose `ports`, healthchecks, and README examples). Previous release notes mentioned 8787 but some environments weren't reset; this release ensures consistency.

### Documentation
- Updated README version badge to 1.0.2 and verified Docker commands use `-p 8787:8787`.

---

## [1.0.1] - 2025-09-17

### Added
- Admin UI: Restart Server button (below Logout) with a themed confirmation modal. The UI polls `/api/health` and auto-reloads when the server is back.
- Sidebar divider under Logout/Restart for clarity.

### Changed
- Exclude Codecs presets:
  - Introduced "None" (default) → `{ "excludeDV": false, "excludeHDR": false }`.
  - "All" → `{ "excludeDV": true, "excludeHDR": true }`.
  - Persist and render presets reliably after Save / Reload.
- Minimum Quality: Clear All now resets to `"all"` and selects the All preset in the UI.
- Clear All: Now fully resets TMDB keys, FebBox cookies, providers, and filters; added a themed confirmation modal with optional "Don't ask again" preference.
- Live Config: Hide legacy `tmdbApiKey` (only show `tmdbApiKeys`).
- Restart behavior:
  - Local dev: Nodemon watches `restart.trigger`; backend writes it before a clean exit to force a restart.
  - Docker: Compose uses `restart: unless-stopped`; Docker restarts the container after restart endpoint triggers exit.
- Dockerfile: Ensure non-root `app` user owns `/app` for writing overrides and restart marker.
- package.json scripts: Simplified to `start`, `start:dev`, and `lint`; both start scripts are nodemon-based and watch `restart.trigger`.

### Fixed
- Provider matrix re-renders immediately after Clear All (no page refresh needed).
- Handling of Exclude Codecs "ALL" previously not persisting correctly.

---

## [1.0.0] - 2025-09-16
Initial stable release.

### Added
- Comprehensive `README.md` (features, endpoints, admin UI overview, screenshots gallery, Docker usage, troubleshooting).
- `LICENSE` (MIT) file.
- Multi-TMDB key rotation support (array of keys; random selection per request).
- Config override system writing to `utils/user-config.json` with live merged view.
- Session-based authentication (login, logout, session check, password change) with brute-force mitigation.
- Rate limiting + exponential lockouts for failed login attempts.
- Provider status & metrics endpoints: `/api/health`, `/api/metrics`, `/api/status`, `/api/providers`.
- Stream aggregation endpoints (aggregate + provider-specific) with filtering pipeline.
- Diagnostics instrumentation (intercept `process.exit`, `beforeExit`, unhandled rejection / exception logging, periodic heartbeat interval).
- Docker assets: multi-stage `Dockerfile`, `.dockerignore`, `docker-compose.yml` with persistent volume for overrides.
- GitHub Actions workflow (`.github/workflows/docker-publish.yml`) for automatic multi-arch (amd64+arm64) build & push on branch and tag (`v*`).
- OCI metadata labels and build argument (`VERSION`) in Docker image.
- Version + (placeholder) Docker pulls badges in README header.
- VidSrc extractor refactor: removed direct `process.exit` calls; `main()` now returns status code (safer when required as a module).

### Changed
- Config normalization now clears legacy single `tmdbApiKey` when `tmdbApiKeys` override is explicitly emptied.
- Dockerfile slimmed: narrowed COPY set, added labels, build arg, retained only necessary runtime artifacts.
- `.dockerignore` expanded to reduce build context (`.git`, logs, markdown except README, tests, CI configs, caches, compose file, etc.).

### Removed
- Deprecated `uhdmovies` provider: code file, registry references, UI toggles, documentation mentions.

### Security
- Hardened auth flow: session cookies (HttpOnly), no-store headers for admin pages, escalating lockouts against brute force.

### CI / Automation
- Added multi-arch Docker publish workflow using Buildx & QEMU.

### Documentation
- Added Docker usage section (local build, compose, multi-key usage, env vars table, healthcheck notes).
- Added screenshots gallery of admin UI.
- Updated docs to reflect provider removal and new configuration semantics.
- Added this `CHANGELOG.md`.

### Developer Experience
- Heartbeat diagnostic interval to aid investigation of unexpected exits.
- Intercepted premature `process.exit` calls to avoid silent shutdowns during debugging.

---

## Historical Context
This 1.0.0 release consolidates modernization work: provider cleanup, configuration clarity, deployment ergonomics (Docker + CI), security hardening, and observability.

---

[1.3.0]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.9...v1.1.0
[1.0.9]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Inside4ndroid/TMDB-Embed-API/compare/v1.0.0...v1.0.1