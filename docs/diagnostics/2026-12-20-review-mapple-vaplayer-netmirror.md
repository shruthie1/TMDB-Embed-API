# Review: mapple, vaplayer, netmirror (2026-12-20)

Read-only review. VM at 7e2e60a, phone APK 1.2.86, Fire TV APK 1.2.84. No code changed. No newtv request was made. Time of the VM reads: 2026-12-20 07:36 UTC (13:06 IST).

## Verdicts

| Provider | Device (APK) | VM | Self-heal |
|---|---|---|---|
| vaplayer | broken: resolves 6 of 8, every play since 618 h fails | not used (correct) | does not catch it: the resolve check reads the segment status, not its bytes |
| mapple | degraded: resolves 5 of 8, the 1384528 answer is a 15 s bumper | not used (correct) | half: the player runtime check catches the bumper at first frame, but the resolver keeps the same front |
| netmirror | working: plays direct, newtv path on the device, Telugu | broken: both paths fail on the VM IP | VM heal works as designed but cannot fix an IP refusal |

The resolver and player code for these three providers did not change between the 1.2.84 commit (0e199e0) and HEAD, except the audio order in `PlayerVm.kt` (`git log 0e199e0..HEAD -- <resolver files>`). The verdicts apply to both devices. Unverified: that 0e199e0 is exactly the 1.2.84 build.

## vaplayer: root cause of CONTAINER_MALFORMED

Each segment is a complete JPEG image with the TS stream after it. One laptop resolve and one segment read, 1384528 (`node /tmp/rv/va.js`):

```
resolve ms 4107 rows 1
variant segs 2104 sum s 10528 endlist true      (175.5 min, 98.6% of 178)
seg status 200 ct image/jpeg len 503506 ext jpg  (Range bytes=0-4095 ignored)
head hex ffd8fffe0002ffe100dc457869660000
first JPEG EOI ffd9 at 139160
first TS sync offset 139162
stray 0x47 bytes before sync 543
longest 0x47-free run before sync 3947
```

- media3 1.5.1 `TsExtractor.sniff` looks for sync in the first 940 bytes. The sync is at 139162, so every sniff fails. The HLS factory then falls back to the TS extractor.
- In HLS mode `TsExtractor.read` throws `ParserException.createForMalformedContainer("Cannot find sync byte. Most likely not a Transport Stream.")` after more than 376 bytes without a sync. The string is in the 1.5.1 class (`grep -a` on `TsExtractor.class`). That gives `ERROR_CODE_PARSING_CONTAINER_MALFORMED`.
- The APK strips nothing. `StreamInterceptor` (`resolve/StreamHttp.kt:70`) only adds headers, the token and the DASH signature. No Kotlin code skips a JPEG prefix (`rg -i "jpeg|0xD8|0x47"`). The VM proxy does not strip it either: it fixes the Content-Type only (`proxy/proxyServer.js:338-344`). hls.js on the web scans for the sync, so the web could play it.
- The token or IP binding is not the cause here: the segment answered 200 with the token, and a 403 would fail the resolve (`SegmentForbidden`), not the play.
- `VaplayerResolver.check()` reads the first segment with `Range: bytes=0-1023` and checks the status only. The host ignores Range, so it downloads 0.5 MB and still passes a segment the player cannot parse.

Smallest fix (APK only, VM cannot resolve vaplayer):
1. In `StreamInterceptor`, for a row with a segment token (vaplayer), when a response is `image/*` and starts with `FF D8`: read up to 512 KB, find the first offset `i` where bytes `i`, `i+188` and `i+376` are `0x47`, and return the body from `i` with `Content-Length` removed. Leave every other response alone.
2. In `VaplayerResolver.check()`, run the same scan on the first segment. No sync: fail the resolve, so a new disguise fails before Play.
3. Test with a fixture: a JPEG of 139160 bytes plus three TS packets.

## mapple: the bumper

One laptop resolve, 1384528 (`node /tmp/rv/mp.js`): front s27 answered first, a media playlist with 1 segment, 15 s, `#EXT-X-ENDLIST`. The device row of 2026-12-19 failed the same way: source_stats `runtime mismatch (0m vs 178m)`, 15.9 h ago.

Does the runtime check catch it every time?
- Yes, when TMDB has a runtime: `checkRuntime()` runs at first frame (`PlayerVm.kt:1576`). A VOD with ENDLIST has its duration then. 15 s is under 82% of 178 min, so the row is evicted (`dropKept`) and the player fails over.
- No, when TMDB has no runtime: the verdict is UNKNOWN, and after `PLAYED_MS = 10_000` the row is reported good (`PlayerVm.kt:1598-1607`). A 15 s bumper passes.
- The resolver never learns. `tryFront` accepts any non-empty master (`MappleResolver.kt:313-347`), and `book.found(front)` credits s27. The next resolve picks the same bumper. The server sink for runtime mismatch (`apiServer.js:883`) ranks server rows only, and the mapple media identity is a signed path that changes per resolve.

Smallest fix (APK):
1. Pass the TMDB runtime into `MappleResolver.resolve`. In `tryFront`, sum `#EXTINF` of the media playlist (or the first variant). With ENDLIST and under 82% of the runtime: return NotHere and mark the front failed (`book.failed(front, "short", cooldown)`), so the race moves to the next front.
2. With no runtime: do not report a row good when its ENDLIST duration is under 5 minutes.

## netmirror

Device side, from VM tables fed by APK events:
- device_provider_stats: ok 4, empty 3, error 1, last 07:35:52 UTC today.
- source_stats, last 48 h: 1213243 ok 10.9 h ago (startup 2924 ms), 1389379 ok 13.3 h ago (14532 ms, APK 1.2.85), 299534 and 656908 ok, 315635 failed `netmirror: frozen` at 62477 ms startup (41.5 h ago). All rows are `tv.imgcdn.kim/newtv/hls/...`, Telugu. The device reaches newtv; the VM IP does not.

VM side:
- provider_health: 711 attempts, 299 successes, last ok 2026-12-05 05:41 UTC (361.9 h ago), 5 misses, breaker open until 07:45:51 UTC, 92 trips.
- metrics_minute: 74 calls, 74 errors since 2026-12-19 10:23 UTC.
- Netflix path (embed-tmdb): 61 of 61 calls failed in the 2026-12-20 log (`Netflix direct failed: fetch failed`). Mirror errors: netfree.cc `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` 33, `ECONNRESET` 25, `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR` 3; iosmirror.cc `ENOTFOUND` 7. net27.cc and net79.cc log no error line, so they answered a non-2xx status that the code does not log.
- newtv: `data/netmirror-state.json` `blockedUntil` 11:58:20 UTC (17:28 IST), reason page-not-found. Each 6 h re-probe sends 2 calls and gets 403: 2026-12-18 18:01, 2026-12-19 04:17, 10:23, 16:26, 2026-12-20 05:58 UTC.
- Self-heal: the 6 h block, the single re-probe and the breaker cool-down all behave as designed. They cannot fix an IP-level refusal. `masterMatchesTitle` is untouched.
- Cost: netmirror is not `surfaceOnDevice`, so each VM error puts it in `cacheBlockingErrors` (`apiServer.js:1613`) and that APK answer is not memoized. Up to 74 answers in 21 h.

Smallest fix (VM): treat a newtv 403 plus a Netflix TLS failure as "VM path down" and skip netmirror for APK callers while the newtv block holds, as `serveSkip` does for vaplayer. The APK resolves netmirror on the device. Keep it for the web.

## Should the VM count attempts for device-only providers?

- The route table marks mapple and vaplayer `web: off, apk: device` (served `/api/resolve-config` `routes`, checked today). The aggregate does not run them for any caller (`apiServer.js:1053`).
- The counts are old. provider_health mapple 1 of 93, vaplayer 0 of 84. metrics_minute holds 1 call each, both the 2026-12-19 21:57 IST debug calls on the single-provider route. The rest predates the 2026-11-22 rule.
- The canary still runs vaplayer on the VM every 6 h: 111 runs, 111 fails, `no apiToken on the player page`, state `blocked`. It does not write provider_health.
- Harm: the admin `statusDetail` verdict uses VM provider_health and the canary (`routes/admin.js:254`, `lib/runtime/providerVerdict.js`). vaplayer shows `failing` while devices resolve it 6 of 8. mapple shows a verdict from 1 call.
- Recommendation: for `surfaceOnDevice` providers, take the admin verdict from `device_provider_stats` (resolve) and `source_stats` (play), and do not record the single-provider debug route into provider_health. Stop the vaplayer canary: it costs a request every 6 h and nothing reads its result for the fan-out.

## Other tables

- selfheal_drops: no rows for the three providers. Only `MultiMoviesResolver` sends a drop account.
- selfheal_variant, selfheal_header, device_heal_hint: no rows for the three.
- play_day: 2 rows only (netmirror 1389379 apk 1.2.85 ok 2; netmirror 299534 `web` ok 1). Unexplained: the 299534 source_stats row says device `tv`, and the VM has not resolved netmirror since 2026-12-05.

## Not verified

- No device log: `adb devices` listed none, and `adb mdns services` found none. Device facts come from APK events stored on the VM.
- The media3 fallback path is static reasoning from the 1.5.1 class and the measured bytes, not a device repro. One segment was measured; the JPEG length may differ per segment.
- The bumper was reproduced once from the laptop (front s27). Which front the phone got is not logged on the VM.
- The net27.cc and net79.cc status codes. No VM request was sent to check.

## Requests made

Laptop: 1 vaplayer resolve plus master, variant and 1 segment (the first run fetched the variant without the token and got a 404 HTML page, so the chain ran twice). 1 mapple resolve plus 1 playlist read. VM: read-only SSH, SQLite readonly, pm2 logs. HTTP GET `/api/status` and `/api/resolve-config` on the VM. No newtv, no port 8799, no device input.
