# Provider architecture

Status: APPROVED by the owner 2026-12-25, with weighted ordering (section 6). Written on commit c48d117.
Checked against the code on commit f7a139e (2026-12-29): sections 3, 4, 5, 10, 11 and 12 say what the code does.
Evidence is static reading unless a line says measured.

## Decision in short

- Each provider has one record. Server, web, APK and admin read that record.
- Each provider has one entry point, `resolve(ctx)`, and returns one kind of answer.
- Working stream-finding code stayed until its server moved to the engine, one server at a time. On f7a139e every
  server but NetMirror, Mapple and VaPlayer is a `json-source` record, on the server, the web host and the app.
- Old APKs keep today's `/api/resolve-config` format.

## 1. Provider record

`lib/providers/records.json` ships the defaults. The database holds only what an admin changed.

| Field | Type | Meaning |
|---|---|---|
| `id` | text, `^[a-z0-9]{2,30}$` | Permanent key. `multimovies` never changes, whatever its label says |
| `label`, `group` | text | What viewers see |
| `type` | list, see section 3 | The method that finds the stream |
| `state` | `off`, `testing`, `on` | A new provider starts `off`. Only `on` reaches viewers |
| `surfaces` | `{server, web, apk}`, on or off each | Where it may run |
| `resolveOn` | `server`, `device`, `both` | Who finds the stream |
| `needsProxy` | `{web, apk}`, each `false` by default | Set by hand, see "Proxy rule" |
| `proxyReason` | `{surface: {reason, note, checkedAt}}` | Required when `needsProxy` is `true` |
| `hostRoutes` | list of `{host, needsProxy, reason}` | For a provider whose hosts differ, as today |
| `order` | number or empty | Admin order. Empty means no preference |
| `favourite` | `true` or `false` | Set by an admin. Lifts the provider for every viewer. Default `false` |
| `needs` | `{tmdb, imdb, title, movie, series}` | Ids and titles it supports |
| `hosts` | list of `{url, role}`, 10 at most | Roles: `api`, `player`, `site`, `mirror`, `candidate` |
| `source` | map | Addresses, patterns and headers of a data type. Sent to apps that can run it (`lib/providers/clientDoc.js`). A record with private fields is not sent yet: a gap against R1 in `CLAUDE.md` |
| `config` | map | Shipped providers: the address and path settings the code reads, listed in `lib/providers/configFields.js` |
| `limits` | `{budgetMs, stepTimeoutMs}` for data types, `{segmentTimeoutMs}` for code providers | Clamped to safe ranges. `segmentTimeoutMs` is 5000 to 60000: the APK ignores less than 5000 |
| `checks` | `{titleProof, runtime}` | How it proves the right film |
| `languages` | `{from, mayArriveLate}` | `from`: `master`, `file`, `page`, `api` |
| `client` | `{race, muxedTs, retryFirst404?, rankLast?, audioHalf?}` | How the players treat this server's rows. The last three are optional and off when missing: retry a first-segment 404 once (app), rank last, audio half of a pair (app). They stay out of the stream stamp, so saved rows survive a change |
| `heal` | `{method, verifyTitle}` | How a moved site is found again |
| `publicParams` | map | Decode values the app needs. Public by design, as today |
| `secretRef` | text | Name of a server env value. The value is never stored or served |
| `revision` | number | Rises on each edit. Stops two admins overwriting each other |

**Proxy rule (owner decision 2026-12-25): direct, unless an admin turns the proxy on**
- `needsProxy` is set by hand, for web and APK separately. The default is `false`, which means direct.
- `false`: the client gets only the direct address. There is no proxy retry. If direct fails, the next provider plays.
- `true`: the client gets only the proxy address.
- Nothing changes this field automatically. The admin test shows whether direct works and gives advice only.
- Turning it on asks for a reason: `referer_required`, `user_agent_bound`, `cors_blocked`, `ip_bound` or `needs_repackaging`.
- Step 5 copies today's measured routes as the first manual values, so no working play changes.
- The retry is removed in step 8, on web and APK. First, count the plays that only the retry saved, per provider.
  Show the owner that list, so `needsProxy` can be set for them before the retry goes.
- Installed old APKs keep their built-in retry until they update.

**Which value wins:** proven host repair, then admin change, then shipped record.
A repair may change `hosts` only. Shipping a new version never wipes an admin change (today it does).

Config layers, lowest first: built-in `routes/resolve-config.json`, remote, cloud, admin, heals.
- A saved admin value drops any older heal of that field. History shows it as replaced.
- The replaced heal is kept in the history row (`before.heals`). Undo and reset restore it, unless a newer heal exists.
- A heal proven after the save keeps the admin value as `over` and is served. The admin page says so.
- A host heal is served only while its seed is the first admin address.
- With no admin edits, `/api/resolve-config` is byte-equal to the shipped output.

**Editable on a shipped provider:** `config` and `source` fields in `configFields.js`, `needsProxy`,
`proxyReason`, host routes added by an admin, `limits`, `label`, `group`, `order`, `favourite`, `state`.
- Each value is checked against what installed APKs parse (`ResolveConfig.kt`).
- NetMirror and Mapple addresses are locked. A NetMirror test would send requests to NetMirror.
  Only the app reads Mapple addresses, so a server test cannot prove an edit.
- Keys, IVs, seals, user agents and patterns are not editable.

## 2. Tables

New Supabase tables, service role only. Nothing existing is changed or removed.

- `chitram_provider`: `id` (key), `changes` (jsonb, only the edited fields), `is_custom`, `revision`,
  `updated_by`, `updated_at`, `deleted_at`. For a shipped provider, `changes.config` and `changes.source`
  hold only the edited keys. They merge over the shipped values key by key. No new column is needed.
- `chitram_provider_audit`: append only. `id`, `provider_id`, `revision`, `action`, `actor`, `reason`,
  `before`, `after`, `test_result`, `at`. Undo writes the `before` value as a new revision.

The server keeps the last good copy in SQLite, so it starts when Supabase is down.
Health, quarantine, plays and repair tables stay as they are, keyed by the same `id`.

## 3. Types

| Type | Kind | First users |
|---|---|---|
| `embed-hls` | data | none shipped (insertunit, its first user, was deleted 2026-12-26) |
| `catalogue-hls` | data | none shipped (vidout moved to `json-source`) |
| `linked` | data | none shipped (cineverse and gdmirror moved to `json-source`) |
| `json-source` | data, run by the shared engine | 12: castletv, hubcloud, multimovies (VidBolt), vidrift, vidrock, vidout, gdmirror, cineverse, onetouchtv, showsst, atlantic, silverline |
| `code` | one module per provider | 3: netmirror, mapple, vaplayer |

The admin form can create the four data types. A new `code` provider needs a code change.
NetMirror stays separate on purpose (R8). Mapple and VaPlayer run on the device only (`resolveOn: device`) and keep
their own code: a gap against R5.
`linked` rows keep the name of the provider that really failed, so its fault is not charged to the wrong one.

### json-source (owner decision 2026-12-26)

A site whose answer is JSON, or JSON inside a page, is a record only: `type: "json-source"`
and a `source`. `entry` is null.
Code (one engine since 2026-12-29, split into parts): `providers/types/jsonSourceFlow.js` (the one flow for every
engine version) with its parts `jsonSourceFind.js`, `jsonSourceRead.js`, `jsonSourceOneRequest.js` (engine 1),
`jsonSourceTitleSteps.js` and `jsonSourceFlowShared.js`; `providers/types/json-source.js` (engine 1 validation),
`jsonSourceRequestsCheck.js` (engine 2 validation), `jsonSourceBlocks*.js` (engine 3 capability blocks and their
checks), `jsonSourceSteps.js` with `jsonSourceStepsLoad.js` and `jsonSourceStepsCall.js` (the step parts, see
"Engine steps" below) and `jsonSourceHooks.js` (the hook registry). `providers/registry.js` builds it as
`custom:<id>` for shipped and admin records alike.

The record states, as data:

| Key | Meaning |
|---|---|
| `engine` | The engine version the record needs. The server has 3. A higher one: the server logs it and skips the record; admin refuses to save it. |
| `accepts` | `{movie, tv, id}`. `id` is `tmdb` or `imdb`. A title it cannot serve sends no request. |
| `base`, `requestUrls`, `requestHeaders` | Request templates. Placeholders `{base} {tmdb} {imdb} {season} {episode} {timestamp}`. |
| `extract` | Where the JSON is: `{from: "json"}` (whole body), `{from: "next-rsc", startKey}` or `{from: "pattern", pattern}` (group 1 is the JSON). |
| `pick` | Plain dotted paths: `item`, `titleId` (a different id is not listed), `episodes` (season and episode lookup). Per type paths are `{movie, tv}`. |
| `output`, `fields`, `fileKind` | `files` (one file per audio, `fields.list` and `fields.url`) or `master` (one HLS master, `fields.url`). |
| `subtitles` | List path, url, language and label paths, id prefix. |
| `originalAudio` | Values that mean the original audio. Such a file is never labelled from its name, only from its own tag (ffprobe). |
| `playbackHeaders` | Headers the player sends. `{}` means none. |
| `statuses` | `notListed`, `throttled` (provider-wide, `retryAfter`), `expired` (the master is refetched once). |
| `expiry` | `{param, addSec}`: `lib/urlExpiry.js` reads it for the record's `hostRoutes` hosts. No per-host code. |
| `hooks` | Optional. `{point: name}`, names from the registry only. |
| `budgetMs`, `stepTimeoutMs` | Optional time limits. `limits` on the record still wins. |

Reused record fields: `label` (log and error words), `state`, `surfaces`, `limits`,
`hostRoutes` (playback route per host and the expiry hosts), `checks.runtime`, `languages`.

Strict schema: an unknown key, hook point or hook name is an error with its field path.
Paths are plain dotted paths: no eval, no expressions, no loops.

**Flow.** The engine alone owns fetching (`safeFetch`: https only at every hop, private
addresses refused, size and time limits), throttling, the title and runtime checks, the language
rules, drops, errors and the final row shape. Finding the link (`find`) and reading the host's
file (`readHost`) are separate calls, so a later finder can hand its link to a host record.

**Hook contract (removed).** Point hooks are gone: none shipped, every name in `source.hooks` now fails validation, and the engine calls none. Current hook rules, including engine 3 block hooks: [provider-engine-spec.md](provider-engine-spec.md), section 5. The old contract was five fixed points, each with a default that reads the record:

| Point | Call | Returns | Default |
|---|---|---|---|
| `buildRequest` | `(ctx)`, ctx `{title, ids, source, now}` | `{url, headers}` | fills `requestUrls`, `requestHeaders` |
| `decode` | `(text, ctx)` | text | the text unchanged |
| `extract` | `(text, ctx)` | the JSON root, or null (not listed) | `extract.from` |
| `pick` | `(root, ctx)` | `{links, subtitles}` or `{notListed, why}` | `pick`, `fields`, `subtitles` |
| `label` | `(link, ctx)` | `{audioName, language, original}` | `originalAudio`, language field |

A hook is plain data in, plain data out. It gets no fetch, no file system and no clock beyond
its input. Its output is checked: a `label` hook cannot mark an original track as a language,
and a hook's link is still fetched through `safeFetch`. Hooks are repo code registered by name
in `jsonSourceHooks.js`. Nothing loads at run time from admin, the database or a URL. The point
registry is empty; Atlantic and Silverline use the defaults.

**Engine steps (`providers/types/steps/`).** The engine runs a title through fixed call points in
`jsonSourceFlow.js`. A step part is one numbered file in `steps/`. It names the record keys it owns, checks
them, gives their settings and runs at those call points. `jsonSourceSteps.js` reads the keys from the part,
so a new part needs no edit to a shared file. A part does nothing for a record that writes none of its keys.
The web's own host runs the same Node parts (`lib/web/ownStreams.js`). The app runs its own copy
(`android/.../engine/StepParts.kt`, `StepPartsRun.kt`). Step code names no server (owner rule 2026-12-26: generic
steps, opt-in per record).

| Part | Job |
|---|---|
| `1asks.js` (A, asks) | What is asked, in what order and phases, and what is remembered per item: `session`, `throttle`, `sources`, `hosts` |
| `2catalogue.js` | Catalogue title search and rows that arrive after the answer (`find.titleSearch.catalogue`, `late.lateRows`). On a host with no memory between calls (the web's own host) late rows finish inside the call or the answer stays partial (`lateSteps.js` finishInCall) |
| `3proof.js` (C, proof) | One language plan over every answer, and the checks that a stream plays. A slow check keeps the row and its audio |
| `4rows.js` (B, rows) | What a row carries: quality, codec, name, headers, media kind. Languages come from the plan, never from here |

Files without a number are helpers of a part: `asks*.js`, `catalogue*.js`, `lateRows.js`, `lateSteps.js`,
`proof*.js`, `rows*.js` and `itemPath.js`. Decode hooks sit in `providers/types/hooks/`: `decrypt.aesCbc`,
`decrypt.aesCbcSessionKey`, `decrypt.aesGcm` and `sealedPage`. The app has the same four (`engine/hooks/DecodeHooks.kt`). Keys and rules in full:
[provider-engine-spec.md](provider-engine-spec.md).

**Wrong film.** A runtime mismatch returns an empty list with a drop account: status
`not_listed`, reason "our filter kept none of N", drop state `dropped-all`, a `policy` drop.
It is not a breaker miss.

**Old APKs.** 1.2.108 adds a served provider it does not ship when the served entry has a valid
label (`ProviderRecords.parse`), on only when `state` is on and `surfaces.apk` is true. Rows
come from the server, so it plays them with the row's route.

## 4. Resolver contract

```js
resolve(ctx) -> { status, rows, reason, failedProvider, retryAfterSec }
// ctx: { title: {type, tmdbId, season, episode}, imdbId(), about(), record, config, signal, log }
//   imdbId() and about() (name, year, runtime) are looked up on first use
// status: 'ok' | 'partial' | 'not_listed' | 'blocked' | 'throttled' | 'broken'
```

| Today | New status | Counts against health |
|---|---|---|
| rows | `ok` | clears it |
| rows with `upstreamError`, or a cached partial | `partial` | as today |
| `notListed`, `titleMiss`, `titleEmpty` | `not_listed` | no |
| WAF, challenge, 403 forms | `blocked` | as today |
| cooldown, 429, NetMirror decoy master, quota | `throttled` | no, back off only |
| timeout, 5xx, bad key, changed page shape | `broken` | yes |
| plain `[]` | kept as "empty, cause unknown" in `reason` | as today |

An adapter wraps each old function first. It must give the same rows and the same health result as today.
At the deadline the server stops waiting and the work goes on, as today. A late answer is cached for the next open.
`signal` is advice only: stopping the work would lose those rows.

**Row rules**
- `languageState`: `complete`, `pending` or `unknown`. CastleTV, VidRock and Showsst answer before file
  languages are read, so they send `pending`. No stage may rank, cache or drop a pending row as "no Telugu".
- All existing row fields stay, with the same names. New fields are only added.
- NetMirror keeps `masterMatchesTitle`.

The app runs engine records in `engine/JsonSourceEngine.kt` (`resolve/OnDevice.kt` picks the record). Its old
resolvers were deleted on 2026-12-29. NetMirror, Mapple and VaPlayer keep their own resolvers.

## 5. Data flow

The plan splits the all-providers route (`GET /api/streams/:type/:tmdbId` in `apiServer.js`, 712 lines on c48d117)
into 10 stages, in today's order. On f7a139e the whole route is out of `apiServer.js`: `lib/pipeline/streamsRoutes.js`
holds the route and `lib/pipeline/engineCore.js` the provider runs, caches and memo. The web's own host calls the
same module in process (`lib/web/ownStreams.js`, switch `WEB_OWN_STREAMS`).

| Stage | Job | Where on f7a139e |
|---|---|---|
| 1 request | Read type, id, season, episode, client | `lib/pipeline/request.js` (checks shared by both streams routes) |
| 2 cache | Return a stored answer, ranked again | `streamsRoutes.js`, `engineCore.js` |
| 3 title | Start IMDb id and film identity lookups | `streamsRoutes.js` |
| 4 plan | Choose providers from the records | `streamsRoutes.js`, list from `providers/registry.js` |
| 5 run | Call `resolve`, apply budget, breaker and per-provider cache | `engineCore.js` and `providers/registry.js` |
| 6 collect | Castle gate, Telugu wait, late answers, retry | `streamsRoutes.js` |
| 7 enrich | Castle languages for VidRock, link expiry, demux rows, last known good | `streamsRoutes.js`, `engineCore.js` |
| 8 judge | Dead hosts, wrong length, byte checks | `engineCore.js` |
| 9 rank | Today's ranking, then admin lift (section 6) | `lib/pipeline/rank.js` |
| 10 deliver | Direct or proxy addresses, flags, cache headers | `engineCore.js`, `streamsRoutes.js` |

Play results feed back into health, repair and the caches, outside the request.
The 24 cross-provider rules keep their order. A rule with no test gets one before it moves.

## 6. Order: weighted and dynamic (owner decision 2026-12-25)

Telugu first stays a fixed rule. Inside each language group, order is weighted.

1. Start from today's order. It already uses live health, learned score and quality.
2. A row gets **lift** points for direct play, for being a favourite and for admin order.
   Direct play has a high weight. The device decides it, because one row can be direct on the APK and proxied on web.
3. To pass the row above it, a row pays a **cost**. The cost grows with the gap between the two rows:
   - known-bad state (dead video, wrong length, failing). It costs most and fades as the evidence gets old;
   - learned score, meaning how often it really plays;
   - picture quality, per step (720p to 1080p is one step).
4. The row moves up while its lift covers the total cost, then stops.

| Case | Result |
|---|---|
| Favourite, one quality step lower, equally healthy | Favourite plays first |
| Favourite with a video that failed minutes ago | Stays below working copies |
| Same favourite, old failure, no new one | Comes back up by itself |
| Higher admin order, two quality steps lower | Better picture plays first |
| Direct and proxied, same language and health, one quality step apart | Direct plays first |
| Only Telugu copy is proxied | It still plays before a direct Hindi one |

- With all weights at zero the result is identical to today. Steps 5 to 7 run that way. Step 8 turns the weights on.
- Rows with no lift keep today's order among themselves.
- Weights live in the config section `ordering`, held to 0..10, so they change without a release.
  Start values (`lib/ordering/defaults.json`): favourite 2, direct 1.5, admin up to 1. Costs: one quality step 1,
  learned score 0.5 per point, a fresh failure 5. All lifts together (4.5) stay under one fresh failure.
- A play failure halves its cost every 24 h. A wrong-length or dead file does not fade.
- The table above is `test/fixtures/order-cases.json`. Server, web and APK run the same cases.
- Favourites are set by an admin on the provider record (`favourite`), never by viewers (owner decision 2026-12-26).
- The server applies favourite and admin order lift, so old apps get both. New web and APK add direct lift, and
  favourite lift for rows found on the device.
  Each row carries a new `rankFacts` field (health, score, quality step, needs proxy), so both use the same costs.
- The server last played for the same title still opens first, inside the Telugu group, as today.
- A failed favourite falls through to the next row.
- Points of change (490c4af, line numbers of that commit): server `lib/pipeline/rank.js` `weightedOrder` (line 147) with `lib/ordering/lift.js`,
  `web/lib/backend.js:462`, `web/lib/player/menuOrder.js:14`, `Ranking.kt` `rank` (line 506) and `lifted` (line 548),
  plus both failover lists. Web and APK ship together, with shared test cases.

## 7. MultiMovies split

- `multimovies` is shown as VidBolt. Its key stays.
- VidRift, VidOut, GDMirror, Cineverse and HubCloud each get their own group (InsertUnit and Nexus were
  deleted 2026-12-26).
- `lib/linkfinder/multimovies.js` keeps the page lookup. GDMirror and Cineverse use it for each play.
  VidBolt and VidRift use it only to repair a host.
- Each of those is tested with TMDB and IMDb ids. If the site accepts one, the link finder is dropped for it.
- Old APKs carry their own label map, so some keep the old names until they update.

## 8. What each client receives

- **Old APKs:** an adapter builds today's `/api/resolve-config` from the records, field for field.
  `state` other than `on` is sent as `enabled: false`. Installed apps have obeyed that for all 11 on-device
  providers since 2026-11-24 (`ResolveConfig.kt:283`).
- **New web and APK:** the same document gains a `providers` list with `id`, `label`, `group`, `order`,
  `state`, `surfaces`, `needsProxy` and `client`. Old apps ignore unknown fields.
- **Web static copy:** generated from the records by one script. A test fails if it differs.
- A provider that runs on the server needs no app update. One that runs on the device does.
- **Device repairs (2026-12-26):** an app that finds a new path for a device provider reports it as a heal (`field: paths`, `docs/api/events.md`). Layer order: built-in < remote < cloud < admin < heals. An accepted repair is a heal, so it wins over a stale cloud path. When the cloud or admin value changes, the repair drops. `DEVICE_REPAIRS` (`off`, `review` default, `auto`) sets who accepts; `auto` acts as review until a stronger proof than network counts exists. Relayed (`x-vercel-id`) requests are no network. The document carries `deviceRepair: {enabled, mode, providers}`; only `mapple` is served until a vaplayer capture exists. An auto-shared set is withdrawn after 3 path failures at that step from 2 networks within 2 hours; an admin-accepted set raises an admin alert instead. Code: `lib/selfheal/deviceRepair.js`.

## 9. Admin

- Routes: `GET /api/admin/providers`, then `POST`, `PATCH`, `DELETE` and `POST .../test`, `.../undo` on one id.
- Delete is a soft delete. Shipped providers can be turned off, not deleted.
- **Test before save** runs the draft on a known title, proves it is the right film and checks video bytes.
- `testing` becomes `on` only after a real play passes.
- **Input checks:** https only, public addresses only (the step 1 guard), a name with no DNS answer is refused, known placeholders only,
  patterns up to 300 characters with a slow-pattern check, no line breaks in headers.
- Every write needs a login, the current `revision` and a reason. Secret values are rejected: in addresses and
  headers, and inside free text that can reach a public answer (User-Agent, label, group, notes). Every string
  of a save is also swept for a bearer value, a JWT or a secret name set to a value (`lib/providers/schema.js`).
- An address or route change on an `on` provider needs a passing test of that exact draft, under 24 h old.
- Every provider test (draft and saved) runs in a short-lived Node child (`lib/providers/testChild.js`).
  Input: the record, the overlay with the draft row, the live heals, config layers and rate limits.
  Output: the test result and the rate limits it ends with; the live server keeps the later of each.
  The child has its own memory and a throwaway folder (store, heals, page samples). It gets only the
  environment names provider code reads: no admin, Supabase or session values, and no `.env`.
  One test runs, at most 3 wait; a client that hangs up cancels its test. 150 s limit then SIGKILL,
  256 MB heap cap. A folder left by a killed server is removed at the next start.
- A provider the live server holds off after a site rate limit (NetMirror cool-down,
  a Retry-After window) is not tested: the answer is 429 `PROVIDER_HELD_OFF` with the end time.
- Every outgoing connection a provider makes is checked at connect time (`addressGuard.installProviderGuard`):
  fetch, axios and node-fetch, redirects, and pooled http and undici sockets opened outside a provider run.
  Only public DNS answers are used; a name is refused when none is public. NAT64 (64:ff9b::/96) is judged
  by the IPv4 address inside. A refusal is a normal failed request.
- Undo (of an edit or a turn-off) keeps a provider `on` only when the content it returns to served live
  right before the edit: it was `on` with that hash, it answered live (health `lastOkAt`) after that
  content was put in place and under 24 h before the edit, the edit is under 24 h old, and no test of
  that hash failed. Else it comes back off with notice `RESTORED_OFF`.
- The edit panel shows per setting: the shipped value, the edited value, a self-heal value, and reset to shipped.
  Raw JSON sits under Advanced.
- Each row shows the address in use, the last good answer, the last error in words and the breaker.

## 10. Folders

```text
lib/providers/          records.json  records.js (load, merge)  schema.js  contract.js  clientDoc.js
                        admin.js  adminTest.js  testChild.js  configFields.js  safeFetch.js  store.js
                        contentVersion.js (stream stamp)  privateConfig.js  throttles.js
lib/pipeline/           request.js  rank.js  streamsRoutes.js  engineCore.js  callRoute.js (the streams route)
lib/ordering/           lift.js  defaults.json
lib/linkfinder/         multimovies.js
providers/types/        embed-hls.js  catalogue-hls.js  linked.js  json-source.js  jsonSourceFlow.js
                        (flow parts jsonSourceFind, Read, OneRequest, TitleSteps, FlowShared)
                        jsonSourceRequestsCheck.js  jsonSourceBlocks*.js  jsonSourceSteps*.js
                        jsonSourceHooks.js  template.js  and other jsonSource*.js helpers
providers/types/steps/  engine step parts (1asks, 2catalogue, 3proof, 4rows) and their helpers
providers/types/hooks/  decode hooks (aesCbc, aesCbcSessionKey, aesGcm, sealedPage)
providers/<id>.js       code providers (netmirror, mapple, vaplayer), and the heal facts (UPSTREAM,
                        keyHeal, exploreVariants) and private config of moved servers; rows come from the engine.
                        vidrift.js has no finder left: its host heal proves a new address with the engine,
                        and a new movie path with that path's RRR page and master (lib/selfheal/vidrift.js)
providers/registry.js   runs a provider, holds no names
```

There is no `providers/code/` or `providers/legacy/` folder: code providers sit at the top of `providers/`.
The old server copies in `providers/legacy/` and the switch back to them were deleted on 2026-12-29.

Server names: `test/sharedCodeNoServerNames.test.js` fails when shared code (`lib/`, `routes/`, `apiServer.js`,
`web/lib`) names a server outside its allow list. Each allowed name says why it stays. Settings that named a
server in code moved into the records (`heal.titlePageOffers`, `heal.deviceNames`, `heal.deviceRepair`).

Aim: `providers/` may import `lib/`, and `lib/` never imports `providers/`, to end the import cycles.
Not met on f7a139e: 26 files under `lib/` still import from `providers/` (for example `lib/providers/schema.js`
reads `providers/types/` for its checks).

## 11. Migration and rollback

| Step | Change | Proof | Undo |
|---|---|---|---|
| 1 | Private-address guard | New tests, playback check | Revert commit |
| 3 | Fixtures of 15 providers | Files exist, cleaned | Not needed |
| 4 | Delete dead providers, Showbox alone | Suites pass | Revert commit |
| 5 | Records plus readers | Every old list equals the list built from records | Revert commit |
| 6 | One provider per commit | Fixture match, then a real play | Done for all but NetMirror, Mapple and VaPlayer. The switch back and the old copies were deleted on 2026-12-29 (one engine): see "Rollback now" |
| 7 | MultiMovies split | Same rows, only label and group differ | Revert commit |
| 8 | Ordering, favourites, no proxy retry. Retry removed on web and APK (owner 2026-12-26): a failed direct play goes to the next server. An APK certificate failure (device clock) does too | Empty settings give today's order; the cases in section 6; `useHlsDirect.test.jsx`, `DirectRouteTest.noProxyRetryOfADirectRow` | Clear the order; revert the retry commit |
| 9 | Tables and admin | Full create to undo run | Ignore the tables, use shipped records |

**Fixtures.** This repo is public. Raw site answers and signed links stay outside git. Git gets cleaned rows:
provider, languages, subtitles, quality, codec, header names, route, host pattern.
NetMirror's server path fails today (202 of 202 calls, measured), so its fixture comes from existing recorded
test data and one request on a device. `mapple` and `vaplayer` are recorded through the APK resolver code.
A site can change by itself, so a mismatch was checked against the old engine at the same moment (history: the old
engine is gone).

**Old engine removal (done 2026-12-29):** server copies and the `PROVIDER_ENGINE_LEGACY` switch are gone, and the
app's old resolvers are gone.

**Rollback now.** There is no per-server switch.
- Server: swap back the previous release folder on the VM (`scripts/deploy-vm.sh` keeps it), plus a git revert.
- App: ship a new, higher version. A pushed version can never be replaced.
- Web: promote the previous build.

## 12. Not part of this work

Found in the review, left unchanged so nothing shifts during the move. Each needs its own decision.

Known gaps on f7a139e (2026-12-29):
- The server has no late-header pass. Only the app re-plans rows on a late file header
  (`languages.oneClaimWins.evidence.lateHeaderMs`, `PhasedRun.replanLate`).
- ShowSST heal does not start when every address fails DNS.
- HubCloud starts no pause on a 429 from a moved address, and ignores the admin time limit.
- VidBolt's healed player path is not used.
- The app sends no Vidrift page-change report.
- On the app, the old per-server settings in `ResolveConfig.kt` (`enabled`) still decide on or off.
- Mapple and VaPlayer use their own code, not the engine.
- Per-server heal modules stay in `lib/selfheal/` (vidbolt, vidrift, onetouchtv, titlePage), listed as gaps in
  the server-name guard.

Older items:
- VidBolt and VidRift prove the film only by the id in the address (`pageProof.idInAddress`). `checks.runtime` is
  false for both.
- Late checks can run past the 12 s budget, to about 30 s in the worst case (not measured).
- A good play reported by the APK does not clear a dead-host mark.
- `/api/restart` accepts a deleted user's login for up to 12 hours.
- Public hosts can still be fetched through the proxy without a signed link.
