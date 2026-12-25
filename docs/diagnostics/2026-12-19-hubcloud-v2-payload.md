# HubCloud (HDPlay4u) v2 payload: how master URLs are delivered, 19 December 2026

Investigation only. No provider, APK or config code changed. Evidence rung: a standalone Node decoder run on live page HTML, HTTP fetches of the decoded masters, and Playwright with CDP breakpoints on the live page. The new format is not wired into `/api/streams` or the APK yet, so this is unverified there.

## Verdict

HDPlay4u no longer ships master URLs in plain sight. `streams[].m3u8_url` and `item.video_url` are empty strings. The URLs sit in an encrypted blob, `__PA_PLAY__.k`, behind a sha256 proof of work. A Node decoder recovers them in about 50 ms without running page JS. Our current parser fails on every title until it learns this format.

## 1. What broke

- Live page: `https://hdplay4u.tv/watch/tt39390582?embed=1` (Hanuman Ansh, TMDB 1709391).
- `streams[0]` keys are unchanged, but `m3u8_url`, `thumbs_vtt_url` and `thumbs_sprite_url` are `""`. `m3u8_path` and `domain_name` are `null`.
- `lib/mmhub/hubcloudPage.js:78` throws `HubCloud player has no supported public HLS source`. I confirmed this by running `parse()` on the page.
- The APK has the same gap: `android/app/src/main/java/com/chitram/app/resolve/HubcloudResolver.kt:114` reads `m3u8_url`.
- `__PA_SEAL_KEY__` (`pa4u-stream-seal-v1`) and the `pa!~` XOR seal are still present. The v2 plaintext holds plain `https://` URLs, so the seal is a no-op for these values.

## 2. The v2 format

`__PA_PLAY__` gains `k`:

```json
"k": {"v":2, "s":"ef5dbd6ce73118a7", "c":"6e05dd3c…9f3b", "m":150000, "b":"sG+sVqXJ…THMPGQ=="}
```

| Field | Meaning |
|---|---|
| `v` | format version, 2 |
| `s` | salt, 16 hex chars |
| `c` | sha256 target, 64 hex chars |
| `m` | max proof-of-work counter |
| `b` | base64 ciphertext (1201 bytes for Hanuman Ansh) |

### Decode steps

1. Proof of work: find `n` in `0..m` where `sha256(s + String(n))` in hex equals `c`.
2. Key: `key = sha256(s + ":" + n + ":" + X)`, where X is a fixed secret (below).
3. Keystream: block `i` is `sha256(key ‖ uint32BE(i))`, 32 bytes per block.
4. Plaintext: `base64decode(b) XOR keystream`. There is no IV, no MAC, and no length change.
5. Parse the plaintext as JSON.

X = `<secret>` (the current value lives in the hubcloud record, lib/providers/records.json)

The obfuscated inline bundle builds X at runtime. It does not appear in the HTML as a literal. The same X decoded 3 titles, including one page whose bundle hash differed (`279202790f6b` against `7c5f32726d1c`), so X survives re-obfuscation. A site deploy can still rotate it. Treat X as config, not code.

### Plaintext

A JSON patch list. Each entry is `[path, value]`, applied to `window` (`"p"` stands for `__PA_PLAY__`):

```json
[[["p","streams",0,"m3u8_url"],"https://neopulse.vip/range/Rqg7F_uw…PJA.js"],
 [["p","streams",0,"thumbs_vtt_url"],"https://neopulse.vip/range/el1DcWPx…0JU.css"],
 [["p","streams",0,"thumbs_sprite_url"],"https://neopulse.vip/range/oVGpLGk1…nbQ.html"],
 [["p","item","video_url"],"https://neopulse.vip/range/Rqg7F_uw…PJA.js"],
 [["p","item","thumbs_url"],"…"],
 [["p","item","thumbs_sprite_url"],"…"],
 [["p","rv"],["https://furiosamedia.vip","https://zephyrin.fyi","https://motoko.vip"]]]
```

### Reference decoder (Node)

```js
const crypto = require('crypto');
const sha = b => crypto.createHash('sha256').update(b).digest();

function decodeV2(k, X) {
    let n = -1;
    for (let i = 0; i <= k.m; i++) if (sha(k.s + i).toString('hex') === k.c) { n = i; break; }
    if (n < 0) throw new Error('proof of work not found');
    const key = sha(`${k.s}:${n}:${X}`);
    const ct = Buffer.from(k.b, 'base64');
    const out = Buffer.alloc(ct.length);
    for (let blk = 0; blk * 32 < ct.length; blk++) {
        const ctr = Buffer.alloc(4); ctr.writeUInt32BE(blk);
        const ks = sha(Buffer.concat([key, ctr]));
        for (let j = 0; j < 32 && blk * 32 + j < ct.length; j++) out[blk * 32 + j] = ct[blk * 32 + j] ^ ks[j];
    }
    return JSON.parse(out.toString('utf8'));
}
```

## 3. How master URLs change

- Shape: `https://<host>/range/<token>.<ext>`. The extension is fake (`.js`, `.css`, `.png` or `.html`). The body is a real HLS master, served as `application/javascript` with `access-control-allow-origin: *`.
- Variant, audio and subtitle URIs inside the master are relative `/range/<token>.<ext>` paths on the same host.
- Each title has its own primary host. `rv` lists up to 3 relay hosts per title, drawn from a pool.
- player.js only switches hosts after a manifest error: on a parse failure, or one with no response code. It keeps the path and swaps the host, at most 3 times. It stores a bad host in localStorage `pa_q` for 12 h (`432e5` ms). After a relay host plays, it records that host as preferred (`pa_q.g`).
- The same path on a relay host returned an identical master.

| Title | Primary host | `rv` |
|---|---|---|
| tt39390582 Hanuman Ansh | neopulse.vip | furiosamedia.vip, zephyrin.fyi, motoko.vip |
| tt21357150 | zephyrin.fyi | elysianora.top, sorenvash.top, motoko.vip |
| tt29218808 | caspianor.top | elysianora.top, zephyrin.fyi, motoko.vip |

## 4. Evidence

| Check | Result |
|---|---|
| Proof of work, tt39390582 | n = 55902, 39 ms |
| Proof of work, tt21357150 / tt29218808 | n = 77364 / 70135, 60 / 53 ms |
| `sha256(key ‖ uint32BE(0))` against the keystream from the browser | equal |
| Node plaintext against the browser's `TextDecoder.decode` output (tt39390582) | identical, 1201 bytes |
| GET master on neopulse.vip | HTTP 200, 4385 bytes, `#EXTM3U` |
| GET the same path on furiosamedia.vip | HTTP 200, 4385 bytes, identical |
| `rowFromMaster` on that master | 1080p row; audio Hindi, Tamil, Telugu, Kannada, Gujarati, Malayalam (5.1, tagged); English subtitles |
| `k` across curl and browser loads | identical (LiteSpeed cache hit) |

The masters for tt21357150 and tt29218808 were decoded but not fetched.

## 5. How the browser trace was done

- The Chrome extension was not connected, so I used Playwright through mcp-router.
- DisableDevtool in the inline bundle sends automated sessions to the home page. I defined `window.DisableDevtool` as a no-op in an init script.
- Use a fresh browser context for each run. Init scripts pile up on the shared page, and a second non-configurable `defineProperty` throws.
- The page does no WebCrypto. The proof of work and keystream use a bundled SHA-256 (`var K=new Int32Array([1116352408,…`).
- The decrypt function sits at line 298, around col 42645-44000 of the HTML. A CDP breakpoint at col 43975 exposed the nonce, the key and the 36-byte `key ‖ counter` buffer.

## 6. Open questions

- Token lifetime: the blob and master token were stable during this session. Expiry is unknown.
- X rotation: unknown cadence. A canary decode of `CANARY_TITLE` (TMDB 1709391) would detect it.
- Multi-stream titles: all 3 titles had one stream. The patch list indexes streams by position, so it should cover more.

## 7. Fix outline

Server items done 19 December 2026. The APK item is still open.

1. Done. `lib/mmhub/hubcloudPage.js` decodes `k.v === 2` through `lib/mmhub/hubcloudV2.js` when a stream has no `m3u8_url`. It applies only `streams.<i>.m3u8_url`, `streams.<i>.label`, `item.video_url` and `rv` patches. The proof of work is capped at `min(m, 1,000,000)`, the page budget and the abort signal. Ciphertext is capped at 64 KiB. Another `v` throws `HubCloud payload version N unsupported`. A decode memo (10 min, 64 entries) skips the proof of work on a repeat.
2. Done. X is `hubcloud.sealSecrets` (array of 64-hex, first is current) in `CONFIG_DEFAULTS`, `routes/resolve-config.json` and `web/public/resolve-config.json`. Each secret is tried in order. All failing throws `HubCloud seal secret rejected`; the MM canary logs it as a title error (no canary code change was needed).
3. Done. `providers/hubcloud.js` retries the same path and query on each `rv` host when a master is not 200, fails on the network, or is not `#EXTM3U`. The row URL is the host that worked. A 429 still stops and starts the cooldown. A failed host is skipped for 12 h (64 hosts max); if every listed host is marked bad, all are tried in page order. The last good host goes first when a title lists it.
4. Open. `HubcloudResolver.kt`: same decode and relay retry, so the APK path matches the server.
5. Server done: `test/hubcloud.test.js` (round trip, secret fallback, all secrets fail, v1, unknown version, memo, relay retry, bad host, 429, real vector in `test/fixtures/hubcloud-v2-k-tt39390582.json`). `HubcloudResolverTest.kt` is open.

Live check, 2026-12-19 08:30 UTC, one call of `getHubcloudStreams('1709391','movie')`: 4567 ms, one row `HubCloud | 1080p`, host neopulse.vip, languages Hindi, Tamil, Telugu, Kannada, Gujarati, Malayalam (12 audio tracks, 6 and 2 channels), levels 1080p, 720p, 360p.
