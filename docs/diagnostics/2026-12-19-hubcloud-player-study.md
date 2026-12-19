# HubCloud (HDPlay4u) player study, 2026-12-19

Research only. No code changed. Titles: O.M: Operation Mole (TMDB 1384528, tt34515768)
and the user's page, Ramayana: Rise of a Legend (tt27988879, TMDB 656908, 208 min,
hi/ta/te/ml/kn, IMAX flag, from the payload the user pasted).

Screenshots and fetched files: `/private/tmp/claude-503/-Users-SaiKumar-Shetty-Documents-Projects-TMDB-Embed-API/eaf4599f-68ff-48c9-a608-482a10717b5d/scratchpad/hubcloud_player/`

| File | What |
|---|---|
| `01_home.png`, `01b_home_full.png` | Live hdplay4u.tv home, headless Chrome |
| `sprite_sheet_OM.jpg`, `sprite_crop_2x2.jpg` | The real O.M thumbnail sprite |
| `06_recon_seek_thumbnail.png` | Reconstruction: our own page, real sprite + VTT geometry |
| `07_recon_captions_720p.png` | Reconstruction: their measured caption CSS at 720 px, real cue text |

No live playback screenshots. The watch page redirects to `/` when it detects devtools or
automation (the user confirmed the same with Inspect open). Headless Chrome landed on `/`,
headful Chrome closed the page. I did not stub the guard. Shots 06 and 07 are labelled
reconstructions, not the live player.

## Summary

- Player: custom in-house player ("PA", `window.PAPlugins`), on hls.js 1.7.4. Not JW, Plyr, Video.js, Vidstack, ArtPlayer or Clappr.
- Seek thumbnails: WebVTT thumbnail track with one JPEG sprite. URLs are in the sealed v2 payload we already decode. They are not in the HLS master.
- Captions: custom DOM overlay, native `::cue` hidden. Text size is 2.66% of player height. The look comes from a 4-layer tight shadow and no box.
- Copy first: the caption style (hours, both clients). Then sprite thumbnails (server passthrough, web proxy, APK).

## 1. Player identity

Evidence (`page.html`, 139791 bytes, `GET https://hdplay4u.tv/watch/tt34515768?embed=1` = 200 via `providers/hubcloud.js`):

- `<script src="https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js">`
- `/assets/min/js/player.js?v=04bc27047a` (96338 B) plus a plugin host `player-plugins.js` (493 B, `PAPlugins.register/mountAll`)
- Plugins: `subs-style`, `resume`, `loudness-norm`, `nerds-stats`, `context-menu`, `share`, `player-api`, plus `tv-nav.js`, `embed-guard.js`, `watch-ui.js`.
- Library keyword counts in the page: jwplayer 0, plyr 0, videojs 0, vidstack 0, artplayer 0, clappr 0, shaka 0.

Asset hashes on tt34515768 match the user's tt27988879 list exactly, so it is the same player build.

## 2. Seek thumbnails

How they are made: a WebVTT thumbnail track with `#xywh=` cues into one sprite.

| Item | Value (O.M, 2h58m) |
|---|---|
| Source of URLs | v2 sealed patch list: `["p","streams",0,"thumbs_vtt_url"]`, `["p","streams",0,"thumbs_sprite_url"]`, also `item.thumbs_url` / `item.thumbs_sprite_url`. Same for tt27988879 (decoded offline from the pasted `k`). |
| URL shape | `https://<master host>/range/<token>.<fake ext>`: same host and scheme as the master. VTT came as `.js`, sprite as `.png`. |
| In HLS master | No. No `EXT-X-IMAGE-STREAM-INF`, no I-frame playlist. |
| VTT | 34313 B, 178 cues, 60 s each, last cue `02:57:00.000 --> 02:57:02.443` |
| Sprite | 1 file for the whole film. JPEG (served `image/jpeg`, named `.png`), 2400x2412, 1570180 B |
| Grid | 10 cols x 18 rows. Tile 238x132, stride 240x134, 1 px gutter (`xywh=1,1,238,132`, `241,1,...`, last `1681,2279,...`) |
| Headers | `access-control-allow-origin: *`, `cache-control: public, max-age=31536000, immutable`, `cf-cache-status: HIT` |
| Gate | Without `Referer`: **302 to google.com** (both files). With `Referer: https://hdplay4u.tv/` + `Origin`: **200**. |
| Time | VTT 0.64 s, sprite 17.26 s from this laptop (one sample each, curl) |

Their render technique (described, not copied):

1. Fetch the VTT once, parse `start --> end` plus `url#xywh=x,y,w,h`. Record the sprite's full size as the max of `x+w` and `y+h` over all cues.
2. Download each sprite once and keep it as a blob URL, so hover never waits on the network.
3. On pointer move over the bar: time = fraction x duration, find the cue, show a 160x90 box (140 on a phone). The sprite is the box background, scaled by `160 / tileWidth`. Background position is minus the scaled tile `x,y`.
4. Clamp the box centre so it never leaves the bar. With no cue, show the time label only (`time-only` class).
5. Fallback: a `master.m3u8` URL gets a sibling `thumbnails.vtt`. Not used for `/range/` URLs.

Can we use it without the VM proxy:

- APK: yes. OkHttp can send `Referer: https://hdplay4u.tv/`. CORS does not apply.
- Web browser: no, not directly. The browser sends our own Referer, and a missing Referer also got the 302. The web needs a small pass-through route on our API that adds the Referer. The 1-year immutable cache means one fetch per title.

## 3. Captions

Source: English WebVTT in the HLS master (`EXT-X-MEDIA:TYPE=SUBTITLES,LANGUAGE="en",DEFAULT=YES`). The subtitle playlist is one segment of 10611 s, so the whole file loads at once (215423 B, 3284 cues). Lines per cue: 1 line 1831, 2 lines 1453, never 3. Markup: only `<i>` (617 pairs). No cue settings, no STYLE block, no X-TIMESTAMP-MAP. Same Referer gate and CORS `*` as the master.

Rendering: hls.js parses into a `textTrack` in `hidden` mode. A `cuechange`/`timeupdate` handler copies the active cues into one `<span>`. `video::cue` is forced transparent. Note: they take `getCueAsHTML().textContent`, so **italics are dropped**. Our web overlay keeps them.

Exact default style (`subs-style.css` v0d397f155d, `subs-style.js` vb7d21427c9):

| Property | Value |
|---|---|
| Font | `"Netflix Sans", "Helvetica Neue", Helvetica, Arial, sans-serif`. On a machine without Netflix Sans this is Helvetica Neue. |
| Weight | 500, `letter-spacing: .005em` |
| Size | desktop: `0.0266 x player height`, clamp 11 to 96 px. Phone (coarse pointer, short side <= 600): `0.042 x player height`, clamp 13 to 96. Then x user size 50 to 200% (default 100). 720 px player = 19.2 px. 1080 px = 28.7 px. |
| Colour | `#f2f2f2` |
| Edge | No outline (stroke 0). Four shadows: `0 0 .05em` black 90%, `.03em .03em .04em` black 85%, `-.03em .03em .04em` black 60%, `0 1px 4px` black 50%. The first three are em-relative, so the edge scales with text size. |
| Box | Background alpha 0 by default (user 0 to 100%). Box has `padding .12em .42em`, radius `.2em`, `box-decoration-break: clone`. |
| Line height | 1.25 |
| Width | `max-width: 80%` inside `padding: 0 6%`, `text-wrap: balance`, centred |
| Position | `bottom: 8%` of the player (user 0 to 75%). When controls show, it lifts to `max(8%, controls height + 12 px)`, with a `.25s` transition. |
| Max lines | No cap. All active cues join with `\n`. The source never exceeds 2. |
| User panel | Font chips (Default, Sans, Serif, Mono, Rounded), sliders for size, background, shadow 0 to 16 px, outline 0 to 4 px, position. Saved in `localStorage` `pa_subs_style_v4`. Shows "Subtitle preview" while the panel is open. |

Why it reads well: the near-white plus a tight em-scaled dark halo give a crisp edge on bright frames, with no box over the picture. Size tracks player height, so it stays in proportion in a window and in fullscreen.

## 4. Other UX

- Audio picker: language plus channel layout (Hindi 5.1, Hindi 2.0 and so on). Remembers `pa_audio_lang`, `pa_audio_channels`. Quality picker with a matching level for the chosen audio group (`pa_q`, `pa_quality_lock`), HEVC and IMAX levels marked.
- Resume (`resume.js`): `localStorage pa_resume_v1`, last 12 titles. Saves on `timeupdate` at most every 5 s, on pause, every 15 s, on `visibilitychange` hidden, and on `pagehide`. Keeps a point only if it is >= 8 s and < 95% of duration. At >= 95% it clears a movie, and a series moves to the next episode. On load it shows "Resume from 1:23:45? From start / Resume". The prompt closes itself 14 s after playback starts. `?t=` skips the prompt.
- Home "Continue watching" (`continue.js`): reads the same store, max 10 cards, progress bar, and a finished episode shows the next one.
- Gestures: double-tap left or right half seeks 10 s with a ripple (320 ms window). In fullscreen, a vertical swipe on the right 45% sets volume. Pinch toggles fill/fit. Fullscreen on a phone locks landscape.
- Keys: Space/K play, F fullscreen, M mute, arrows seek, `,` and `.` frame step, `MediaRewind`/key 412 = -10 s.
- Display menu: fit, aspect, crop. Speed. PiP. "Nerds stats". Loudness normalisation plugin.
- Not present: skip intro, chapters (0 hits for `skip`, `chapter`, `intro` in player.js).
- Host failover: on a manifest error it swaps to a relay host (`rv`, max 3) and marks the bad host for 12 h. We already copied this (`providers/hubcloud.js`).

## 5. Home page and TV navigation (hdplay4u.tv)

One fetch of `/` (92978 B, 200) plus `home.js` (13033 B) and `continue.js` (4428 B). See `01_home.png`.

- Layout: left icon rail (Home, Latest, Movies, Series, Watchlist, FAQ, tags, languages). Top bar has the logo and one wide search field.
- No hero. Under the search: filter pills: Latest, OTT logos (Netflix 280, Prime Video 207, JioHotstar 231 and others), industry (Hollywood, Bollywood, South, Korean), language (English, Hindi, Tamil, Telugu).
- Rows: "Continue watching" (local), "New Releases HDCam". Then "Now playing", a paged grid, 30 per page, "1 to 30 of 785", 27 pages.
- Cards: portrait poster, language chips on the poster (`HI TA TE ML KN`), age badge (U, UA 13+, A), `IMAX`, season or episode badge (`S01-S05`, `S20 EP104`). Under it: title and `year · runtime` or season.
- Search: live, 280 ms debounce to `/api/search.php`. The `/` key focuses it. Placeholder: "Title, year, IMDb, TMDB, genre, lang".
- TV nav (`tv-nav.js`, 6676 B): turns on for TV user agents (Tizen, webOS, Android TV, Fire TV and others) or `?tv=1`. It does geometric spatial navigation: the nearest focusable in the arrow direction wins, scored as `gap + 3 x side offset + 0.15 x centre offset`. Back keys: 10009 (Tizen), 461 (webOS), `GoBack`. Back closes the open sheet, then the modal, then the rail, then fullscreen. Focus stays inside an open sheet. The page scrolls so focus stays 72 px under the top.

Compared with ours:

| | HDPlay4u | Our web (`web/app/page.jsx`) | Our APK (`ui/tv/TvApp.kt`, `ui/phone/PhoneApp.kt`) |
|---|---|---|---|
| Hero | none | `Hero` carousel | `TvHero` |
| Rows | 2 rows then a paged grid | many rows by language, deduped | rows (`TvRow`) |
| Language on card | chips on every poster | no | no |
| Filters | pills under search | row labels | chips |
| Search | live, 280 ms | skeleton (commit 23f829c) | TV search (1.2.80) |

The idea worth taking is the language chips on each poster. With Telugu first, a visible `TE` chip on the card tells the viewer before they click. That needs per-title audio data we only have after a resolve, so it is a later item.

## 6. Mapping to our players

Web: our own controls on hls.js 1.7.1 (`web/package.json`), `web/components/Player.jsx`, `PlayerControls.jsx`, `web/lib/player/useCueOverlay.js`, captions CSS in `web/app/globals.css` (`.cue-layer`, `.cue-text`). Subtitles come from `web/lib/player/useSubtitles.js` (by IMDb id), not from the HLS subtitle rendition.

APK: media3 1.5.1 without `media3-ui`. Compose `PlayerScreen.kt` draws its own seek bar (around line 745) and captions (`PlayerScreen.kt:347`, text from `PlayerVm.onCues` at `PlayerVm.kt:389`, flattened to a plain String).

| Feature | Web today | APK today | Work |
|---|---|---|---|
| Caption look | Custom overlay already (same design as theirs). Size `clamp(10px, 4.8cqw x scale, 32px x scale)`, default scale 0.82. Soft blur shadow `0 1px 3px, 0 2px 10px`, line-height 1.18. | 14 sp phone, 20 sp TV, white on a **55% black box**, fixed bottom padding | Web: swap the shadow for the 4-layer em-scaled halo, colour `#f2f2f2`, line-height 1.25. About 1 h, `globals.css` only. APK: drop the box, draw an outline-like shadow, size from player height (0.042 phone, 0.0266 to 0.035 TV), keep italics. About half a day. |
| Seek thumbnails | none; TV scrub preview marker exists (`PlayerControls.jsx:546`) | drag state exists, no preview | Server: let `hubcloudV2.patchesFrom` keep `thumbs_vtt_url` and `thumbs_sprite_url`, put `thumbs:{vtt,sprite}` on the row. Web: Referer pass-through route plus a hover box. APK: same fields in `HubcloudResolver.kt`, parser, sprite fetch with Referer, draw the tile during drag and TV scrub. About 2 to 3 days in total. |
| Resume prompt | progress store exists (`web/lib/progress.js`) | episode progress exists | Small: a "Resume from X?" chip with an auto-close, and the 8 s / 95% thresholds. |
| Volume swipe, pinch fill | unknown, not checked | not checked | skip for now |

media3 and VTT thumbnails: media3 1.5.1 has no WebVTT thumbnail track support, and `media3-ui` `DefaultTimeBar` shows no previews. Media3 has some image track support, but I did not check it for HLS image streams in 1.5.1. Either way, HubCloud has no image stream in the master, so it would not apply. The APK way: parse the VTT ourselves and load the one sprite with OkHttp plus `BitmapFactory`, or with Coil (already a dependency, 2.7.0). In the seek bar `Box`, draw it with `drawImage(image, srcOffset = IntOffset(x, y), srcSize = IntSize(w, h), dstSize = ...)` above the knob. Memory: a 2400x2412 bitmap at ARGB_8888 is about 23 MB. Decode with `inSampleSize = 2` (1200x1206, about 5.8 MB) or as RGB_565. Tiles stay 119x66 px at half size, enough for a 160 dp box on a phone.

For captions, `CaptionStyleCompat` and `SubtitleView` belong to `media3-ui`, which we do not use. In our Compose overlay the same effect is a `TextStyle(shadow = Shadow(Color.Black.copy(.9f), Offset(0f, 0f), blurRadius = fontPx * .05f))`, plus a second pass of the text with `drawStyle = Stroke(width = fontPx * .06f)` under the fill. That matches their halo. To keep italics, map `Cue.text` (a `Spanned`) to an `AnnotatedString`.

## 7. Recommendation

1. **Captions first (both clients).** Highest visible gain for the least work, and no upstream dependency. It works for every provider, not only HubCloud.
   - `web/app/globals.css`: `.cue-text > span` shadow, colour, line-height.
   - `android/.../ui/common/PlayerScreen.kt` caption block: no box, halo plus stroke, size from player height. `android/.../player/PlayerVm.kt:389`: keep spans.
   - Check on a real frame: a bright scene at 720p window, phone and TV.
2. **Seek thumbnails for HubCloud.** Sprite is 1 file per title, 60 s per tile.
   - `lib/mmhub/hubcloudV2.js` (`patchesFrom`, `STREAM_FIELDS`), `lib/mmhub/hubcloudPage.js` (`parse`), `providers/hubcloud.js` (row field), plus a Referer pass-through route for the web.
   - `web/components/PlayerControls.jsx` (hover box on `.pctl-track`) and a new `web/lib/player/useThumbs.js`.
   - `android/.../resolve/HubcloudResolver.kt`, a new `android/.../player/SeekThumbs.kt`, and the seek bar in `PlayerScreen.kt`. TV: show the tile during scrub instead of seeking at once.
   - Risk: the sprite took 17.3 s to download here (1 sample). Load it in the background after playback starts. Never block start on it.
3. **Resume prompt** with 8 s / 95% thresholds, then language chips on home cards later.

Do not copy their code. All of the above is technique.

## Requests made (all from the laptop, never the VM)

| # | Request | Result |
|---|---|---|
| 1 | catalog lookup inside `page.read` (local code) | servers list incl. `HubCloud` = `hdplay4u.tv/watch/tt34515768?embed=1` |
| 2 | watch page | 200, 139791 B |
| 3 | master (`vesperlyn.vip`) | 200, 4359 B |
| 4 | variant (runtime check) | 200, 2357 segments |
| 5 to 6 | thumbs VTT, sprite, no Referer | 302 to google.com |
| 7 to 8 | same with Referer | 200, 34313 B / 1570180 B |
| 9 to 15 | player.js, player-plugins.js, subs-style.js/.css, resume.js, tv-nav.js, player.css | all 200 |
| 16 to 18 | `/`, home.js, continue.js | 200 |
| 19 to 21 | subtitle playlist, 1 wrong segment pick (404), the real segment | 200, 404, 200 |
| + | 2 browser sessions: home with its assets, watch page (redirected or closed) | see top |

Commands: `node scratchpad/scripts/resolve.js` (wraps `providers/hubcloud.js getHubcloudStreams('1384528','movie')`, row count 1), `node scratchpad/scripts/patches.js` (offline v2 decode), curl for the rest, `scratchpad/scripts/shots.js` and `recon_shot.js` (Playwright, local file only, 0 external requests).

## Not verified

- Live player look and behaviour: blocked by the devtools redirect. Caption values are from CSS/JS source, not measured on a running page.
- Whether the master works without a Referer (only the thumbs were tested both ways).
- Whether every HubCloud title has thumbs. Seen on 2 of 2 (O.M, Ramayana).
- media3 HLS image track support in versions after 1.5.1.
- Web gestures in our player (volume swipe, pinch) were not checked.

## Seek thumbnails: built (2026-12-19)

Contract: `docs/api/thumbnails.md`.

Design:
- The v2 decode and the plain page keep `thumbs_vtt_url` and `thumbs_sprite_url` (stream first, then item). Thumbnail URLs never count as a master, so thumbnails alone are still `REJECTED`.
- Rows carry an optional `thumbnails: { vtt, sprite?, headers }`. The provider never fetches them. Playback does not wait on them.
- Web: `GET /api/thumbs/vtt?u=` and `/api/thumbs/sprite?u=` (`lib/media/seekThumbs.js`). Only exact URLs from served rows pass (12 h registry). Sprites inside a VTT must be on the row's hosts. The route sends the row Referer, refuses redirects, caps size (VTT 1 MiB / 10 s, sprite 8 MiB / 30 s), checks image magic bytes, and caches for 1 year (`immutable`). Errors are `no-store`. The VTT comes back rewritten to point at the sprite route.
- Web player: hover or drag shows the tile and time. Fetch starts after playback starts. No thumbnails: time only. Reduced motion: no animation.
- APK: `ThumbnailTrack.kt` loads the VTT and up to 24 sprites direct with OkHttp and the row headers, after the first frame. Tiles come from `BitmapRegionDecoder` in RGB_565, `inSampleSize` 2 on low-RAM devices. Memory cache 1 MB (low RAM) or 4 MB. Disk cache 8 MB or 32 MB in `cacheDir/seek-thumbs`. Phone shows the tile while dragging. TV keeps the 10 s D-pad seek and shows the tile at the target for 1.5 s.

Live check, O.M (1384528), laptop, port 8823, 4 HubCloud-host requests:

| Step | Result |
|---|---|
| resolve | 1 row, 11919 ms, thumbnails on `vesperlyn.vip` with Referer, Origin, User-Agent |
| unnamed URL | 403 `THUMBS_NOT_ALLOWED` |
| VTT via route | 200, 541 ms, `text/vtt`, 43569 B, 178 cues, 60 s step |
| sprite via route | 200, 4749 ms, `image/jpeg`, 1570180 B, 2400x2412 |
| sprite again | 200, 7 ms (memory cache) |

Harness screenshot (real `seekThumbs.js`, real route, real sprite, copied CSS): tile 160x89 at 55% (1:37:22), box stays inside the bar at the end (2:56:51). Files: scratchpad `thumbs/web_hover_55pct.png`, `thumbs/web_hover_end.png`.

Tests: node `test/*.test.js` 1487 / 1455 pass / 32 fail (all in self-heal, ShowsSt, MultiMovies upstream files owned by other work; none touch thumbnails). Web vitest 1532 / 1532. APK unit 1158 tests, 0 failures, 9 skipped.

Not verified: the APK seek UI on a device or emulator (the only running emulator was in use), the hover inside the real web player (harness only), and behaviour after a server restart (registry empty, so 403 and time only until rows are fetched again).
