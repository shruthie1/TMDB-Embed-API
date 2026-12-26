# Device events API (v1)

Contract for the APK and web player. Field names are stable. New optional fields may be added; none will be renamed or removed in v1.

Source design: `docs/diagnostics/2026-12-19-apk-events-heal.md`.

## POST /api/events

One batch of queued events. Send it on app start, when the network comes back, after each play, and when the VM answers again.

Request: `Content-Type: application/json`, body at most 32768 bytes.

```json
{
  "v": 1,
  "app": "1.2.68",
  "dev": "tv",
  "cfgRev": "3f9a0c1d2e4b5a67",
  "sentAt": 1766131205000,
  "events": [
    {"id": "6f1c...uuid", "at": 1766131200000, "kind": "play",
     "t": "movie", "tmdb": 579974, "s": 0, "e": 0,
     "provider": "multimovies", "identity": "cdn.example.net/hls/abc/index.m3u8",
     "ok": true, "reason": null, "startupMs": 2100, "waitMs": 4200,
     "stalls": 0, "stallMs": 0, "recoveries": 0, "connection": "wifi",
     "wantLang": "te", "heardLangs": ["te", "hi"], "langOk": true,
     "appVersion": "1.2.79", "resolvePath": "device"},
    {"id": "...", "at": 1766131200000, "kind": "provider",
     "provider": "netmirror", "outcome": "error", "ms": 6000, "rows": 0,
     "note": "throttled", "t": "movie", "tmdb": 579974},
    {"id": "...", "at": 1766131200000, "kind": "heal",
     "provider": "vidrift", "field": "host", "value": "https://embed.vidrift.example",
     "proofTitle": 579974}
  ]
}
```

### Envelope

| Field | Type | Rule |
|---|---|---|
| `v` | int | Required. Must be `1`. |
| `app` | string | App version, max 24 chars. Optional. |
| `dev` | string | `tv`, `mobile` or `web`. Anything else is stored as null. |
| `cfgRev` | string | The `revision` of the resolve-config the device used. Optional. |
| `sentAt` | int | Optional. The device clock (epoch ms) when the batch is sent. When it is more than 5 min off the server clock, every `at` is corrected by that offset. |
| `events` | array | 1 to 50 events. |

### Every event

| Field | Type | Rule |
|---|---|---|
| `id` | string | Required. Random per event (UUID). 8 to 64 chars of `A-Z a-z 0-9 _ -`. Dedupe key, kept 7 days. Never per install. |
| `at` | int | Epoch ms when it happened. Optional. Corrected by `sentAt`. Still older than 7 days or more than 5 min in the future: the device clock is wrong, so the arrival time is stored. Not a number: rejected `stale`. |
| `kind` | string | `play`, `provider` or `heal`. |
| `appVersion` | string | Optional. The app version that recorded the event (APK `BuildConfig.VERSION_NAME`). A queued event can outlive an upgrade, so it can differ from the envelope `app`. 1 to 24 chars of `A-Z a-z 0-9 . _ + -`, starting with a letter or digit. Any other value is stored as null; the event is not rejected. |

### kind `play`

| Field | Type | Rule |
|---|---|---|
| `t` | string | `movie` or `tv`. |
| `tmdb` | int | Required, 1 to 1e9. |
| `s`, `e` | int | Season, episode. 0 for a movie. |
| `provider` | string | Required. Lower-case family name, for example `multimovies`, `castletv`. |
| `identity` | string | The media identity: lower-case host plus path of the UPSTREAM url, no scheme, no query, no fragment. For a proxied url (`/m3u8-proxy?url=...`), use the inner `url`. A rotating `_123.m3u8` suffix becomes `.m3u8`. Max 300 chars. |
| `ok` | bool | Required. True when the source played. |
| `reason` | string | Failure reason, max 60 chars. |
| `startupMs` | int | Tap to first frame. Over 120000 is stored as an outlier (null). |
| `waitMs`, `stallMs` | int | Optional. |
| `stalls`, `recoveries` | int | Optional. |
| `connection` | string | `wifi`, `cellular`, `ethernet`, max 24 chars. |
| `wantLang` | string | Language asked for. ISO code (`te`) or name (`Telugu`). |
| `heardLangs` | string[] | Audio languages read from the tracks or PMT. Max 8. |
| `langOk` | bool or null | True when `wantLang` is in the tracks. False when it is missing. Null when not checked. |
| `prefOk` | bool or null | Optional. True when the played row's own tags hold the preferred language (`PREFERRED_AUDIO_LANGUAGE`, default Telugu), false when they name other languages only, null when unknown. |
| `resolvePath` | string | Optional. `device` when the row came from the on-device resolver, `server` when it came from `/api/streams`. Any other value is stored as null; the event is not rejected. |

`appVersion` and `resolvePath` are written to the batch log line (`path=device:1,server:2 appv=1.2.79:3`) and, for `play` events, to the play counts (`play_day`, docs/api/admin.md "Play counts"). Old APKs omit both; the envelope `app` then stands in for `appVersion`.

A failed `play` from one IP counts once per hour per title and provider toward `play_fails` and cache eviction. Audio evidence always lands.

A successful `play` without the preferred language clears `play_fails` but does not set `played_ok_at` (the learned-ranking "confirmed" flag). Without it means `prefOk: false`, or `langOk: false` when `wantLang` is the preferred language. Null in both stays a confirmation. 656908 (2026-12-19): a Russian-only insertunit play confirmed its row and lifted it above the Hindi rows.

### kind `provider`

| Field | Type | Rule |
|---|---|---|
| `provider` | string | Required. A provider the server knows: a registry name, or `vidbolt`. Any other name: rejected `unknown_provider`. |
| `outcome` | string | `ok`, `empty`, `error`, `skipped` or `timeout`. |
| `ms` | int | Time spent. |
| `rows` | int | Rows found. |
| `note` | string | Max 80 chars, for example `throttled`, `breaker open`. |
| `t`, `tmdb` | | Optional title. |
| `fail` | object | Optional, on a failed outcome. `{"step": "session", "code": 404, "cls": "path"}`. `step`: `watch`, `session`, `media`, `encrypt`, `master`, `va_src`, `player`, `api` or `generate`. `cls`: `path`, `blocked`, `rate`, `down`, `empty`, `drift`, `offline` or `clock`. `code` outside 100 to 599 becomes 0. Other values drop the field. Older apps send `note` only; the server reads the step and class from it. |
| `drops` | object | Optional. The device's drop account for this resolve: `{"found": 17, "kept": 13, "usable": 13, "reasons": {"no-variants": 4}}`. `found`: rows the upstream listed. `kept`: rows the device returned. `usable`: kept rows not known dead. `reasons`: rows dropped per reason, at most 8 keys matching `[a-z0-9][a-z0-9-]{0,23}`; other keys are dropped. Counts only, max 10000. |

`drops` is stored as the provider's latest `apk` drop account (`selfhealDropsPut`, one row per provider and source, overwritten). It is not under the hourly provider window. The admin provider page shows it beside the server's account. State `dropped-all` (found > 0, no usable row, our filter dropped rows) is not a dead provider. Reasons the device sends today: `unsupported-kind`, `no-variants`, `master-unreadable`, `hevc`, `dead-segments`, `label`.

### kind `heal`

| Field | Type | Rule |
|---|---|---|
| `provider` | string | Required. A provider the server knows: a registry name, or `vidbolt`. Any other name: rejected `unknown_provider`. |
| `field` | string | `host` or `paths`. Other values are rejected `unsupported_field`. |
| `value` | string | An `https://` origin. Path, query and fragment are dropped. |
| `proofTitle` | int | Optional. The title the device played on the new host. |

A heal is a hint. `vidrift` and `vidbolt` hosts go to the server's next heal run for that provider, which adopts a host only after its own title proof passes (`providers/registry.js`, `lib/selfheal/proof.js`). Every other provider, Mapple included, is recorded only (Mapple is device-only by owner rule).

#### field `paths` (device repairs)

`{"kind":"heal","provider":"mapple","field":"paths","paths":{"sessionPath":"/api/x"},"was":{"sessionPath":"/api/ui/bootstrap"},"proofTitle":550}`

- `paths`: 1 to 4 keys from the provider's `heal.deviceFields`. Mapple: `sessionPath`, `mediaSessionPath`, `encryptPath`, `watchPath`. Vaplayer: `vaSrcPath`, `generatePath`. NetMirror is denied.
- Each path matches `^/[A-Za-z0-9._/{}-]{1,80}$`, has no `..` or `//`, and has no token-like segment. `watchPath` keeps `{type}` and `{id}`. Else `bad_value`.
- `was`: the paths the device was served. Required, same keys. Else `bad_was`.
- `proofTitle`: required, the title that played. Else `bad_proof`.

The server counts reporters by network (IPv4 /24, IPv6 /64, memory only). A request with `x-vercel-id` (relayed by the web) counts as no network: it adds no reporter, no failure or ok network and no renewal. Its events are still stored. The APK posts to the VM directly.

Limits per network and provider, per hour: 4 `provider` events and 4 `heal` events (status `net_window` past that). Each address also counts once an hour. One network holds reporter slots in at most 3 sets (status `limited`); the server keeps at most 500 sets in memory and refuses new ones when full.

Mode `DEVICE_REPAIRS`: `off` ignores reports, `review` (default) holds them for the admin. `auto` acts as `review` and logs one warning: network counts from this anonymous endpoint are not proof of distinct reporters (`AUTO_PROOF` in `lib/selfheal/deviceRepair.js`). Shared paths reach clients in `/api/resolve-config`. Old apps ignore the new field.

### Privacy

Do not send a device id, account, email, or IP. Never send a full stream url: signed urls carry tokens. Fields not listed above are ignored and never stored. A scheme, query or fragment in `identity` is stripped. A url inside `reason` or `note` is replaced with `<url>`.

### Response

`200`:

```json
{"ok": true, "v": 1, "accepted": 2, "duplicates": 1,
 "rejected": [{"i": 3, "id": "...", "error": "bad_tmdb"}],
 "cfgRev": "3f9a0c1d2e4b5a67"}
```

- Drop every event of the batch from the queue, including duplicates and rejected ones. A rejected event will not pass on retry.

Per-event `rejected[].error`:

| `error` | When |
|---|---|
| `bad_event`, `bad_id` | The event is not an object, or `id` is missing or invalid. |
| `bad_kind`, `stale` | Unknown `kind`, or `at` is not a number. |
| `bad_tmdb`, `bad_provider`, `bad_ok`, `bad_outcome`, `unsupported_field`, `bad_value` | A required field of the kind is missing or invalid. |
| `unknown_provider` | A `provider` or `heal` event names a provider that is not in `providers/registry.js` and is not `vidbolt` (`lib/events/ingest.js` `registryProvider`). Never returned for `play`. |
| `store_failed` | The write failed. The id is not marked seen, so a resend can land. |
- When `cfgRev` differs from the device copy, fetch `/api/resolve-config` now.

Errors (whole batch):

| Status | `error` | Device action |
|---|---|---|
| 400 | `bad_envelope`, `unsupported_version`, `too_many_events` | Drop the batch. |
| 413 | `too_large` | Split the batch and resend. |
| 429 | `RATE_LIMITED` | Keep the batch. Retry after `Retry-After` seconds. |
| 5xx, network | | Keep the batch. Retry later. |

Rate limit: per IP, 120 requests per minute (`EVENTS_RATE_LIMIT_PER_MIN`, 0 turns it off). The same limit covers `POST /api/playback-report`.

## GET /api/resolve-config

The body now carries `revision`: a 16-hex content hash of the served config. The `ETag` header is `"<revision>"`. Send `If-None-Match: "<revision>"` to get `304` with no body when nothing changed. Use `revision` as `cfgRev` in event batches.

## POST /api/playback-report

Unchanged for old APKs. It now has the rate limit above. New code should send `play` events instead.

Optional fields for play counts: `client` (`web`) and `playId` (2 to 64 chars of `A-Z a-z 0-9 _ -`, random per title or episode opened, never per device). The web player sends both. Neither is stored.

Optional `prefOk` (bool or null), same meaning and rule as in the `play` event. The web sends it on its ok report (`web/components/Player.jsx`).
