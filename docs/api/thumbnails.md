# Seek-bar thumbnails

Contract for the web player and the APK. The row field is optional. New optional fields may be added; none will be renamed or removed.

Source design and numbers: `docs/diagnostics/2026-12-19-hubcloud-player-study.md`, section 2 and "Seek thumbnails: built".

## Row field: `thumbnails`

Any row in `GET /api/streams/:type/:tmdbId` may carry it. Today only `hubcloud` sets it, from its v2 payload.

```json
{
  "provider": "hubcloud",
  "url": "...",
  "thumbnails": {
    "vtt": "https://neopulse.vip/range/<token>.css",
    "sprite": "https://neopulse.vip/range/<token>.html",
    "headers": { "Referer": "https://hdplay4u.tv/", "Origin": "https://hdplay4u.tv", "User-Agent": "Mozilla/5.0 ..." }
  }
}
```

| Field | Rule |
|---|---|
| `vtt` | Required. Public `https` URL of a WebVTT thumbnail track. The extension can be fake. |
| `sprite` | Optional. The sprite the VTT names. The VTT stays the source of truth. |
| `headers` | Request headers for both files. Only `Referer`, `Origin` and `User-Agent` are kept. |

`utils/streamSchema.js` drops the field when `vtt` is not a public `https` URL. A provider supplies it by returning `thumbnails` on its row. Nothing else is needed.

The server never fetches these files while resolving. Playback does not wait for them.

### WebVTT shape

```
WEBVTT

00:00:00.000 --> 00:01:00.000
https://host/sprite.jpg#xywh=1,1,238,132
```

Each cue shows one tile: `x,y,w,h` in sprite pixels. Relative URLs resolve against the VTT URL. A cue without `#xywh=` shows the whole image. Show the cue whose start is the last one at or before the time.

## GET /api/thumbs/vtt?u=<url>

For browsers. A browser cannot send `Referer`, and the HubCloud host answers 302 to google.com without it.

- `u` must be a `thumbnails.vtt` URL from a row this server answered with in the last 12 hours. Otherwise: `403 {"error":"THUMBS_NOT_ALLOWED"}`, with no upstream request.
- The server fetches it with the row's `headers`, then returns `text/vtt`. Every image URL inside points at `/api/thumbs/sprite?u=<url>#xywh=...`.
- Images on a host the row did not name (not the `vtt` or `sprite` host) are dropped from the VTT.

## GET /api/thumbs/sprite?u=<url>

- `u` must be the row's `thumbnails.sprite`, or an image named by a VTT served above. Otherwise `403`.
- The body must be JPEG, PNG or WebP (magic bytes). The `Content-Type` comes from the bytes.

## Limits and errors (both routes)

| | VTT | Sprite |
|---|---|---|
| Max bytes | 1 MiB | 8 MiB |
| Timeout | 10 s | 30 s |

Measured on O.M (TMDB 1384528): VTT 34313 B in 0.64 s, sprite 1570180 B in 17.26 s.

| Status | `error` | When |
|---|---|---|
| 200 | | `Cache-Control: public, max-age=31536000, immutable` |
| 403 | `THUMBS_NOT_ALLOWED` | URL not named by a served row |
| 502 | `THUMBS_REDIRECT` | Upstream 3xx (the Referer was refused) |
| 502 | `THUMBS_UPSTREAM` | Upstream non-200 or network error (`upstream` holds its status) |
| 502 | `THUMBS_TOO_LARGE` | Over the byte cap |
| 502 | `THUMBS_BAD_CONTENT` | Not WebVTT, or the sprite is not an image |
| 504 | `THUMBS_TIMEOUT` | Over the timeout |

Errors carry `Cache-Control: no-store` and are never cached. Successful bodies are kept in memory (48 MiB, 24 h). Requests share the proxy rate limit (`PROXY_RATE_LIMIT_PER_MIN`).

The allowlist is in memory. After a server restart the route answers 403 until the title's streams are fetched again. The client then shows the time only.

## Clients

- Web: `web/lib/player/useSeekThumbnails.js` fetches `/api/thumbs/vtt` after playback starts. `PlayerControls.jsx` shows the tile on hover, drag or TV scrub. No thumbnails: time only.
- APK: `player/ThumbnailTrack.kt` fetches both files direct with `headers`, after the first frame. It contacts only the `vtt` and `sprite` hosts. It decodes one tile at a time.
