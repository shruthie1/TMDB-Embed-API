# MultiMovies on O.M (1384528): first link fails, no quick move-on (2026-12-19)

Device: OnePlus CPH2447, adb over Wi-Fi, Chitram 1.2.80 (versionCode 93). Title on screen: "O.M: Operation Mole", Tamil, 2h 58m.

## Answer

1. The VidBolt links are dead upstream. The master and variant playlists on `proxy.vidbolt.xyz` answer 200, but every segment (`/s/...`) answers 403. This happens from the VM and from the laptop, so it is not an IP block.
2. The server already knows this. It marks the row `byteCheck {ok:false, reason:"segment http 403"}` and sinks it. The APK ignores `byteCheck`. The on-device VidBolt resolver has no segment check at all.
3. On a 403 the APK does not move on. It retries the same dead master:
   - a VM VidBolt row: DEVICE (device re-resolve), or REFRESH (all links re-fetched, then the same provider pinned again)
   - GD mirror / VidBolt: REFRESH
   - a device VidBolt row: RERESOLVE (a 5 s VidBolt run that gives the same master)

   Only the second failure fails over.

The catalogue-search bug from `2026-12-19-gdmirror-zero-rows.md` does not apply here. The APK's VidBolt path is keyed by TMDB id. GD mirror now returns 3 rows for this title.

## Evidence

| Check | Result |
|---|---|
| `curl .../api/streams/movie/1384528`, 14:09:49Z, one request | HTTP 200, 2.77 s, 14 rows. Row 7 `gdmirror` "GD mirror / VidBolt", Telugu+4, `byteCheck {ok:false, reason:"segment http 403"}`, host proxy.vidbolt.xyz. HubCloud row 0 `byteCheck ok:true` |
| VM log, `[multimovies]` 14:09:50 | `vega=4 dracula=1 stray=error(HTTP 429)`. 4 masters "has no variants". `first segment refused ... http 403 (proxy.vidbolt.xyz), row sinks`. `Got 1 stream(s)` |
| VM ts-proxy, 13:50 to 14:12 | 43 `ts-proxy-403 host=proxy.vidbolt.xyz` lines, 17 distinct segment paths. 28 of them in 14:07, the same paths repeated up to 4 times (ExoPlayer retries) |
| VM, 14:08:01 | The 403 burst ends and every provider is invoked again for 1384528 in the same second (req 69993361). This matches the APK REFRESH path |
| VM `[learn]` | `fail ... provider=multimovies startupMs=10006` at 04:17, 9015 at 06:19, 10021 at 08:59. Each one is followed about 2 s later by `ok provider=vidrock`. So about 10 s are lost per pick |
| Laptop, 14:11:37Z, 3 requests (VidBolt master, variant, first segment of the GD mirror/VidBolt row) | 200 (6863 B), 200, **403** |
| Phone logcat, 19:44:58 IST (Resume) | The last-played HubCloud Telugu row plays: `first-frame total=3114ms provider=hubcloud`. On-device VidBolt: `1 of 6 master(s) ... partial for 1384528: dropped=5` |
| Phone, Server menu | MultiMovies group: HubCloud (playing), then **VidBolt** and **GD mirror / VidBolt** (both dead), then VIDOUT, Cineverse / Vidrift, Cineverse |

The earlier failing play (14:07 to 14:09Z) had already left the phone's logcat buffer. I pressed Play once, and Resume played HubCloud. I did not pick VidBolt by hand, so the failure is not reproduced on the phone.

## Fix (local, not committed, not built into an APK)

- `data/Models.kt`: `RawStream.byteCheck` (`RawByteCheck {ok, reason}`).
- `data/Ranking.kt`:
  - `Source.bytesRefused`, set from `byteCheck.ok == false`.
  - `rank` and `menuOrder` sink a refused row inside its tier or Telugu group.
- `resolve/StreamHttp.kt`, `resolve/OnDevice.kt`: `Resolved.segmentRefused` maps to `Source.bytesRefused`.
- `resolve/MultiMoviesResolver.kt`: `segmentRefused()` is the server twin of `segmentStatus`:
  - It reads the first variant up to its first URI, then requests that segment with `Range: bytes=0-15`.
  - Cap: 1500 ms (`segmentCheckMs`). It runs beside the language-plan wait.
  - A refused row is kept and logged `first segment refused ... row sinks`. No language is dropped.
- `player/FailPolicy.kt`: a `bytesRefused` row fails over at once. It gets no REFRESH, DEVICE or RERESOLVE. The offline wait still comes first.
- `player/PlayPolicy.kt`: `nextAlive` sinks refused rows inside the language, never below another language. Telugu stays first.

Server code is unchanged. It already does the check and the sink.

## Tests

- `BytesRefusedTest` (new, 6 tests): 5 failed before the fix. The 6th is the negative case.
- After the fix: 6 of 6 pass, 3 reruns with `--rerun`.
- The first post-fix run had 1 failure: the device 403 case, on a cold JVM with the 1.5 s cap. The cap is now a constructor parameter, and the test uses 10 s.
- Full suite `./gradlew :app:testDebugUnitTest`: 1076 tests, 0 failures, 0 errors, 9 skipped (exit 0).

## Not verified

- The fix has not run on the phone. That needs an APK build and install (`android/build-release.sh`, `install-apk.py`), which I was not allowed to do.
- Whether the phone's own VidBolt row 403s from the phone's IP. The VM and the laptop both get 403. The phone's earlier failure is in VM `[learn]` and events only.
- The late-heal path (`healLate`) builds rows without the segment check.
- The 14:09:21 `api.vidbolt.cymru/.../movies/08/656908/` master fetch is for a different TMDB id (656908, Ramayana). I did not tie it to the O.M play.

## Release needs

Bump the version, run `bash android/build-release.sh`, then `python3 android/install-apk.py --serial <serial>`. No server deploy is needed.

## 1.2.81 on the phone, and the 1.2.82 fix (2026-12-19, evening)

On 1.2.81, picking VidBolt took 32.1 s to reach HubCloud. The fix did not work.

### Why `bytesRefused` was false

The phone played a VM answer that 1.2.80 had kept. 1.2.80 had no `byteCheck` field, so its kept copy had none.

| Check | Result |
|---|---|
| `dumpsys package com.chitram.app` | 1.2.81 (94), `lastUpdateTime=2026-12-19 20:01:39` |
| 1.2.80 play of O.M | 19:44:58. `StreamCache` keeps a VM answer 30 min (`streamCache.v1`, no app version). It was still live at the 20:04 pick |
| `Api.streams` | A kept answer is returned with no request |
| VM, one request, 14:37:26Z, `/api/streams/movie/1384528?full=1` | HTTP 200, 1.09 s, 13 rows. Row 5 `multimovies` VidBolt (`route.apk=direct`, host proxy.vidbolt.xyz) and row 6 `gdmirror` VidBolt both carry `byteCheck {ok:false, reason:"segment http 403"}`. The server is correct |
| APK parse | `Ranking.toSource` maps `byteCheck.ok == false` to `bytesRefused`. Correct for a fresh answer |
| Log "VM row delivered bytes" | Printed for any FAILOVER of a multimovies row. It does not show the flag |

The kept answer could not be read on the phone: `run-as` fails on a release build. The cause rests on the timestamps and the code.

Two more paths sent the dead row back:

- `Ranking.applyPin`: the REFRESH pinned multimovies by hand, so the refused row led Telugu again.
- `mergeMoreLanguages`: a `?full=1` verdict never reached a row already shown.

The 10 s wait came from ExoPlayer. A segment 403 is a load error, not a fatal one. Only the 10 s no-frame timer acted, then the proxy retry, then REFRESH.

### Fix (1.2.82, versionCode 95)

- `resolve/StreamCache.kt`: the kept rows carry the app `VERSION_CODE` (`streamCache.app`). Another build's rows are dropped on load.
- `data/Ranking.kt`: `applyPin` never lifts a refused row over a live one. `mergeMoreLanguages` copies the full answer's refusal onto the shown row (same id, kept).
- `player/PlayPolicy.segmentRefused`, `FailPolicy.onSegmentRefused`, `PlayerVm.onSegmentRefused`: a 403/404/410 on a media segment before the first frame fails over at once. No 10 s wait, no proxy retry, no refresh, no device twin. A manual pick goes back to the row that was playing.
  - Kept: the proxy retry for a direct play that got no answer (connect, TLS, timeout). The VM's route to the origin may work when the phone's does not.
  - Kept: one re-resolve for an on-device row with a segment token (VaPlayer). The token is bound to the phone's IP.
  - A playlist 403 still gets REFRESH. A caption 403 is ignored.
- `player/PreCheck.kt`, `resolve/FirstSegment.kt`: on Play and on each failover, the first segment of up to 3 rows is checked at once (`Range: bytes=0-15`, 1.5 s cap each). Only rows in the first row's language are checked. The best row not refused plays. A timeout counts as live. A refused row is kept and sinks inside its language. If all are refused, the serial order plays. NetMirror, progressive and DASH rows are not probed. The probe uses the player's client, so its playlists are memory hits for the player.
- `FirstSegment.bounded`: each probe call carries an OkHttp deadline. A coroutine timeout alone did not stop a blocking read (a 400 ms cap took 5.1 s in a test). The MultiMovies resolver check had the same flaw and now shares this code.

### Tests

- `SegmentRefusedFastTest` (new, 18 tests). Against stubs with the old behaviour: 12 failed, 6 passed (guards). After the fix: 18 of 18.
- Full suite `./gradlew :app:testDebugUnitTest`: 1094 tests, 0 failures, 0 errors, 9 skipped.

### Release and phone

- APK 1.2.82 (95), sha256 `b0c79e313d451e1243df7d81d1de69926630e5b749874b9d947beaed303acb93`. Signing cert SHA-256 `54d3b357…0ee3` matches. Installed as an update at 20:35:35 IST.
- The first `build-release.sh` run failed one unchanged test: `FastSecondPlayTest.warmFetches…`, a 5 s wait under load. It passed 3 of 3 alone, and the second build passed.
- Plain Play from the detail page (Resume tap 20:40:42.199): first frame 20:40:50.417, 8.2 s. `[precheck] play hubcloud probed=3 in 1374ms`. The pre-check adds about 1.4 s when the head row is healthy.
- Server > MultiMovies > VidBolt, picked by hand at 20:45:04.464. HubCloud landed at 20:45:33.813: 29.3 s. Baseline on 1.2.81: 32.1 s.
  - 0 to 7.6 s: the VidBolt master came back in 1.05 s. Its media playlist hung (prefetch gave nothing in 1.5 s, the direct fetch failed after 6.4 s). DirectRoute fired `no-first-segment-6s` and moved to the proxy. That retry is correct: there was no answer yet.
  - 7.6 to 12.8 s: on the proxy, the first segment started at 20:45:17.017 and got 403 at 17.264. FAILOVER followed in 3 ms, with no proxy retry and no refresh. This is the 1.2.82 fix working.
  - 12.8 to 29.3 s: HubCloud took 16.5 s to land. Audio segments arrived in 1 to 2 s. The video segment through the VM ts-proxy took the rest. This is not the refusal path.
- Open: the hand pick played a row that the 20:40:51 pre-check had already marked refused. A hand pick of a known-refused row could fail over at once, which saves up to 12.8 s here.
- Open: the server sets byteCheck ok:false with reason `timeout` on cineverse, gdmirror and vidrift. The APK reads that as refused and sinks those rows. A timeout does not prove a dead row.
- Screenshots: `e11_mm.png` (MultiMovies list), `e12_after_vidbolt.png` ("multimovies refused to play. Back to hubcloud.") in the session scratchpad.

## Hand switches on 1.2.82, and the 1.2.83 fix (2026-12-19, night)

The user said switching to another server failed most of the time.

### Evidence on 1.2.82

The phone's main logcat ring keeps about 10 s, so the user's own switches were gone. Sources: events-buffer surface resets on the phone, and one read-only VM query of `source_stats` for 1384528.

| Time IST | Pick | Outcome | Cause |
|---|---|---|---|
| 20:47:59 | gdmirror VidBolt | 403 after 4.4 s, back to HubCloud (frame 20:48:07) | The row was already marked refused (server byteCheck, 20:40 pre-check). The pick played it anyway |
| 20:48:15 | vidrock | played, 4.1 s | |
| ~20:50:15 | VaPlayer | `ERROR_CODE_PARSING_CONTAINER_MALFORMED`, then HubCloud (frame 20:50:25) | Generic error path: re-resolve, then failover down the list, not back to the row that was playing |
| ~20:50:27 | VaPlayer | same error, HubCloud (frame 20:50:33) | `play_fails=2`. The network had just moved from Wi-Fi to cellular |

Code paths: only a segment 403 and bad segments sent a failed hand pick back. A generic error or a no-frame verdict went into REFRESH, the device twin or the list.

### Fix (1.2.83, versionCode 96)

- `PlayPolicy.manualPick`: a hand pick of a refused row keeps the current picture with a notice. With nothing on screen, the best live row plays. If every other row is refused, the pick plays.
- `FailPolicy.backToPrevious`, `PlayerVm.backFromPick`: a hand pick that fails before its frame goes back to the previous row at its position, from `handleError` and `judgeDead`. The on-device re-resolve and the offline wait are kept.
- `Ranking.refusedBy`: only a byteCheck reason with HTTP 403, 404 or 410 sinks a row. `timeout`, network errors and other codes do not.
- `PreCheck.candidates`, `PreCheck.scout`, `PlayerVm.playChecked`: the head row plays at once. Up to 3 rows after it, in its language, are checked in the background, once per title.

Tests: `ManualSwitchTest`, 16 tests. 8 failed against stubs with the old behaviour, 16 of 16 passed after the fix. Full suite: 1110 tests, 0 failures, 9 skipped.

APK 1.2.83 (96), sha256 `c4c2bc8390c5770266b78f9b52c93cb8ffac363b3708b47d8863f18c8d945a7b`. The cert matches. Installed as an update at 21:13:33 IST.

### 1.2.83 on the phone (the user's own taps, from a live logcat)

| Time IST | Pick | Outcome | Tap to first frame |
|---|---|---|---|
| 21:14:17 | Play (HubCloud) | `[precheck] hubcloud played at once; background checked=3 in 1907ms` | 7.9 s |
| 21:14:32 | MultiMovies VidBolt (refused) | stayed on HubCloud | no stop |
| 21:14:36 | gdmirror VidBolt (refused) | stayed on HubCloud | no stop |
| 21:14:40.5 | cineverse | played | 7.3 s |
| 21:14:48.8 | vidrock | played | 1.4 s |
| 21:14:54.4 | mapple | landed on a 0-minute bumper, runtime check moved to HubCloud | 2.4 s, HubCloud 2.0 s later |

Not verified: VaPlayer was not picked on 1.2.83, so the back-to-previous path for a generic error is checked only by tests. Its CONTAINER_MALFORMED cause is open. The TV install is blocked: no TV is reachable on 192.168.0.0/24.

## TV "playing very delayed" on 1.2.84 (2026-12-19, night)

Fire TV Stick 4K (AFTMM, API 25), Chitram 1.2.84 (97), Ramayana (movie/656908), resume at 4:23. The TV clock reads 12-07; times below are the TV's log clock, used only as relative times. Sources: the saved snapshot `tv_delay.txt` and a live `adb logcat -v time` capture.

Answer: "delayed" is a slow start plus a stall, not AV drift or remote lag. HubCloud played through the VM `ts-proxy`, and the proxy delivered segments far below the stream bitrate. No 1.2.81 to 1.2.84 code is on the slow path. No app fix was made.

| Phase (HubCloud, VM row, `[last] hit`) | Time |
|---|---|
| Play to HubCloud prepare (VM `/api/streams` 2871 ms) | 3.9 s |
| `[precheck]` background, 2 rows | 1526 ms, done before the first segment |
| Master, `m3u8-proxy` | 668 ms (+733 ms) |
| Variant playlist (585 KB) | 1372 ms (+2163 ms) |
| Seg0 muxed, 646 KB | 2119 ms (+4225 ms), 2.4 Mbit/s |
| 5 languages x 2 audio playlists (744 to 751 KB each) plus one audio segment each, all via the proxy | to +9639 ms |
| Decoders init (AAC 6 ch, HEVC 1920x1016 HW) | +10.3 s, +11.8 s |
| First frame ready | +13.1 s |
| First frame rendered (`first-frame total=38450ms sincePlay=34515ms`) | +34.5 s |

- Stream: HEVC 1920x1016, about 780 to 970 kbit/s measured by the decoder. The cap picked the low (730 kbit/s) rendition, so this is not a too-high-rendition pick.
- The 21 s from frame ready to render: the decoder skipped 70 pre-roll frames (`Dropping 70 frames`) while the 1080p muxed segment arrived slowly.
- Stall: `recover: rebuffer at 265336ms for 15515ms still loading (buffered 267072ms)`, then `frozen 12012ms ... re-prepare hubcloud`, then `failover: hubcloud: frozen -> multimovies` about 60 s after the stall began. The cancelled load: `media/muxed 65352ms 1485527B ts-proxy`, 182 kbit/s.
- MultiMovies after failover: `proxy.vidbolt.xyz` segment `http=403`. The user then picked NetMirror by hand: `[switch] netmirror landed in 2691ms`, AVC 720p then 1080p, 3.7 to 4.9 Mbit/s, no rebuffer or drops in the live capture. The TV network is fine.
- Jank: Choreographer skipped 83, 50, 70, 85 and 30 frames during the start. Dalvik heap 89 MB of a 192 MB growth limit. `top`: app 15% CPU, 79 of 126 idle.
- Not causes: `PreCheck` (finished at +1.5 s), `FirstSegment` (no lines), `DirectRoute` (no fallback for HubCloud: the VM row has no `directUrl`). The on-device HubCloud row arrived at 7847 ms, after the VM row was already playing.

Contributors in app code, not fixed: media3 prepares every audio rendition, so a 5-language HubCloud row pulls about 7.4 MB of audio playlists through the proxy before the first frame. The frozen watchdog needs about 60 s to fail over.

Not verified: the VM side of the slow `ts-proxy` (no VM request was made). Whether 1.2.77 behaves differently on the TV was not measured; the code paths above are unchanged since then.
