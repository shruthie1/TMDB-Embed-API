# json-source engine 3: capability blocks

Engine 3 is built on Node and in the app. This file states the engine 3 settings as the code checks and runs them. Engine 2 keys keep their meaning from [provider-engine-spec.md](provider-engine-spec.md) (called "spec 2" here). Overview: [provider-framework.md](provider-framework.md), section 11.

Status: built. No shipped record uses `source.engine: 3` yet. The contract was frozen on 2026-12-26; the changes after the freeze are in section 11 and are already in the sections above it.

Where the code lives:

| Part | Node | App (Kotlin, `android/app/src/main/java/com/chitram/app/`) |
|---|---|---|
| One flow for engine 1, 2 and 3 | `providers/types/jsonSourceFlow.js`: `profileOf(source.engine)`, `resolveTitle` | `engine/JsonSourceEngine.kt`: `profileOf(version)`, `resolveTitle` |
| Block steps and state between titles | `providers/types/jsonSource3.js` | `engine/Capabilities.kt` |
| Block validation and built settings | `providers/types/jsonSource3Check.js`: `BUILT`, `checkBlocks`, `builtBlocks` | `engine/Capabilities.kt`: `BUILT`, `check` |
| Engine 2 keys, shared helpers | `providers/types/jsonSource2.js` (validation), `providers/types/jsonSourceParts.js` | `engine/SourceSpec.kt` |
| Block hooks | `providers/types/jsonSourceHooks.js` (`getBlock`, `blockNames`), `providers/types/hooks/sealedPage.js` | none registered |
| Relay hosts, page script, title match | `lib/media/relayHosts.js`, `lib/media/pageScript.js`, `utils/titleMatch.js` (`matchCatalogueRows`, `catalogueYear`) | `engine/RelayHosts.kt`, `engine/PageScript.kt`, `engine/SameTitle.kt` |
| Sources hedge | `lib/media/sourcesHedge.js` | `engine/Capabilities.kt` |
| Length rule | `lib/media/masterRow.js`: `lengthVerdict(rule, ...)`, `lengthRuleOf(record)` | `engine/parts/MasterRow.kt` |

HubCloud names below (HC) refer to the code server `providers/hubcloud.js` and the app's `resolve/HubcloudResolver.kt`, the first server mapped to engine 3 (section 7).

## 0. Rules for every engine 3 record

1. A record with `source.engine: 2` gives the same validation result, rows, errors, logs and requests
   as before engine 3. A capability block inside an engine 2 source is `<path>: unknown field` on both sides.
2. `ENGINE_VERSION` is 3 (Node `providers/types/jsonSourceParts.js`, Kotlin `engine/SourceSpec.kt`).
   `source.engine` stays the stored and served key. `profileOf` maps it to a settings profile:
   1 = engine 1 steps, `lengthRule: oneLevel`; 2 = engine 2 steps, `twoLevel`; 3 and above = engine 2
   steps plus blocks, `twoLevel`. A record that needs a newer engine than `ENGINE_VERSION` is skipped.
3. Engine 3 accepts every engine 2 key with its engine 2 meaning. It adds the blocks in section 2.
4. A block holds settings only. No scripts, no expressions. A byte transform is a code hook named by
   method (section 2.8). Hook names follow `jsonSourceHooks.nameProblem` / `SourceSpec.hookNameProblem`.
5. A built block, or a built key inside one, that a record does not write is off. Off = engine 2 behaviour.
   An engine 3 record with no built setting on (`on` alone does not count) runs the engine 2 path
   unchanged, with no 2.14 row fields (lead decision L4; Node `anyBuilt`).
6. Every block takes `on: "server" | "device" | "both"` (default `"both"`). Node is the server side.
   Kotlin is the device side. A block whose `on` excludes the side is treated as absent on that side.
   Validation still checks it on both sides. One side per record: every block that sets `on` must set
   the same value, else `source.<block>.on: one side per record: every block that sets on must set the
   same value (first: <value>)`. A block with no `on` runs on both sides. `pick` takes no `on`
   (`source.pick.on: unknown field`, lead decision L1).
7. A block or key that is not built (section 4) is `<path>: unknown field`. Two texts stay
   `<path>: not built yet` because saved cases check them: `source.find.mode` and the `sources.mode`
   values `race` and `phased`.
8. Validation errors are `<path>: <message>` through the existing checker (`c.err(path, message)` in
   Node, `err(path, message)` in Kotlin). A record with any error is not runnable (Node `RECORD_INVALID`,
   Kotlin `Checked.Invalid`).
9. All state the engine keeps between titles (cool-down, bad hosts, last good host, proven move) is
   keyed by record id and held in memory: Node module scope in `providers/types/jsonSource3.js`,
   Kotlin one map per `JsonSourceEngine` instance. A change to the record's `source` JSON (compared as
   text) clears that record's state. Tests get a fresh engine (Kotlin) or call `_reset()` (Node).

## 1. Engine 3 with no blocks

- A record that is valid as engine 2 and is changed only to `source.engine: 3` gives exactly the engine 2
  outcome, rows, error text and requests.
- Proof: the test harness runs every `records2.json` case whose `record.source.engine` is 2 a second
  time with `engine: 3`, and expects the case's own `expected` block (case `e3-none-equals-e2`).
  Node: `test/engineShared.test.js`. Kotlin: `EngineShared2Test.kt`.
- `records2.json` case `engine-3-skipped` uses `engine: 4`, so it stays `skipped`.

## 2. Built settings

Each setting names the Node step in `providers/types/jsonSource3.js`. The Kotlin twin is in
`engine/Capabilities.kt` or `engine/JsonSourceEngine.kt` unless stated. "From HC" names the code server
behaviour the setting replaces.

Built keys (Node `jsonSource3Check.BUILT`, Kotlin `Capabilities.KEYS`), each block also takes `on`:

| Block | Built keys |
|---|---|
| `gate` | `coolDown` |
| `ids` | `imdb` |
| `hosts` | `followMove`, `relays`, `badHostMs` |
| `find` | `retry`, `titleSearch` |
| `decode` | `hook`, `into`, `secrets`, `maxIterations` |
| `pageProof` | `idOnPage`, `episodeOnPage`, `sameTitle` |
| `sources` | `mode`, `afterMs`, `askEach` |
| `lengthProof` | `pageRuntime`, `perSource` |
| `heal` | `redirectMove` |
| `media` | `readHeaders` |
| inside engine 2 keys | `pick.answerOk`, `fields.thumbs`, `requests[i].extract` `{ from: "script", names }` |

### 2.1 `gate.coolDown`

| Field | Value |
|---|---|
| Keys | `gate: { coolDown: { maxSec } , on }`. `coolDown: {}` is valid. |
| Types, range, default | `maxSec`: integer 1..86400, default 86400. |
| Errors | `source.gate.coolDown: an object { maxSec }`; `source.gate.coolDown.maxSec: whole seconds 1 to 86400`. |
| Run order | First thing of a title, before ids. |
| Behaviour | A throttled answer (status in `statuses.throttled`) whose request origin is the base origin, or the proven moved origin (2.4), sets `until = now + min(retryAfterSec, maxSec) * 1000` for the base origin and for that request's origin. A later title, while `now < until` for the base origin, throws before any request. Map size 32; the oldest entry is dropped first. A relay or media host 429 (2.5) never sets it. A repeat mark keeps the later end time (R8). The cool-down key is the base the title started on (after a kept move, the moved base). |
| Output | Error `<label> upstream cooldown`, `status: 429`, `throttleScope: 'provider'`, `retryAfter: ceil((until - now) / 1000)`. |
| Failure class | Throttled (no count). |
| Node step | `coolDownCheck`, `coolDownSet`, `watchThrottle`. From HC: the own-origin cool-down (32 entries). |
| Wave 1 review (fault 2) | `coolDown.defaultSec` (whole seconds 1..86400, default 60): the wait when a throttle answer has no Retry-After. `coolDown.dailyLimit: true`: a body that is a daily plan limit (Cloudflare 1027, `lib/selfheal/classify.js` DAILY_RE) waits to 00:00 UTC. The same wait marks a relay host 429 (2.5) and is the throttle error's `retryAfter`. Follow-up: `coolDown.quotaSec` (1..86400): a non-daily quota body waits quotaSec; with coolDown a Retry-After may be an HTTP date. Node `throttleWait`. Full text: wave 1 keys.md K15. |

### 2.2 `ids.imdb`

| Field | Value |
|---|---|
| Keys | `ids: { imdb: { required: true } \| { optional: true, fallback }, waitMs, on }`. `waitMs` sits inside `imdb`. |
| Types, range, default | Exactly one of `required: true` or `optional: true`. `fallback`: template, required with `optional`, 1..100 characters, placeholders `{tmdb}` `{season}` `{episode}` only; the filled text must match `^[A-Za-z0-9._-]{1,40}$`. `waitMs`: integer 1..4000; absent = wait within the budget. |
| Errors | `source.ids.imdb: one of { required: true } or { optional: true, fallback }`; `source.ids.imdb.fallback: required with optional`; `source.ids.imdb.fallback: only {tmdb} {season} {episode}`; `source.ids.imdb.waitMs: whole milliseconds 1 to 4000`; `source.ids.imdb.optional: not with accepts.id imdb: the title id must exist`. |
| Run order | Ids step, after gate. The engine asks `imdbOf` when `ids.imdb` is set, whatever the templates use. |
| Behaviour | The answer counts only when it matches `^tt\d{1,10}$`. `required`: missing, late, failed or not matching = not listed, why `no imdb`. `optional`: in those cases `{imdb}` fills with the filled `fallback`. `pick.titleId` and `idOnPage` compare with the real IMDb id only; with the fallback in use and `accepts.id: tmdb` they compare with tmdb as in engine 2. |
| Output | `ids.imdb` = the id or the filled fallback; `ids.imdbFallback = true` when the fallback was used (log `<tag> imdb fallback <text>`). |
| Failure class | Not listed (required) or none (optional). |
| Node step | `imdbFor`. Kotlin: `withTimeoutOrNull(waitMs) { deps.imdbOf(...) }` in the title start. From HC: IMDb path with a TMDB fallback. |

### 2.3 `find.retry`

| Field | Value |
|---|---|
| Keys | `find: { retry: { on: "reset", times, delayMs }, on }` |
| Types, range, default | `on`: only `"reset"` (required). `times`: integer 1..3 (required). `delayMs`: integer 0..1000, default 100. |
| Errors | `source.find.retry: an object { on, times, delayMs }`; `source.find.retry.on: only 'reset'`; `source.find.retry.times: 1 to 3`; `source.find.retry.delayMs: whole milliseconds 0 to 1000`; `source.find.retry: not with hooks.find`. |
| Run order | Inside each find request (requests steps, titleSearch spellings, askEach runs). Not master reads, file reads or the subtitle request. |
| Behaviour | A connection reset before an answer is tried again after `delayMs`, at most `times` more, inside the budget. A reset is: Node `e.code === 'ECONNRESET'` or `e.cause.code === 'ECONNRESET'`; Kotlin an `IOException` whose message holds `reset` (any case). Each try is a recorded request. An abort or budget end stops the retry. A retry repeats the whole request from the step's own URL, redirect chain included (R15). It never applies to the subtitle request, master, variant or file reads (R10). |
| Output | The answer of the try that answered. |
| Failure class | Last reset is the step's broken answer (counts). |
| Node step | `withRetry`, `stepRead`. From HC: reset retry x3 on the player page. |

### 2.4 `hosts.followMove`

| Field | Value |
|---|---|
| Keys | `hosts: { followMove: {}, on }` |
| Types | Empty object. |
| Errors | `source.hosts.followMove: an empty object`; `source.hosts.followMove: not with hooks.find`. |
| Run order | Inside find requests whose URL origin is the base origin. |
| Behaviour | The engine reads such a request with redirects not followed (Node reader option `followRedirects: false`, Kotlin by hand as today). At most 2 redirects per request; a third is an error. A redirect to the same origin is followed. A redirect to another origin is a move candidate when `redirectMove.candidate(url, status, location)` gives an `origin` (301, 302, 307, 308, https, public, same path and query, same brand, single-label ICANN suffix). The candidate is followed for one hop with every header re-filled with `{base}` = the candidate origin. A second off-origin hop is refused (`second hop`). Any other off-origin redirect is refused. A URL seen twice is a cycle. After `pick` passes on the candidate's page, `{base}` is the candidate origin for master reads, `playbackHeaders` and thumbnails headers; later find steps of the same title still use the old base. A move is kept in memory (later titles start on the moved origin) or stored (`heal.redirectMove`, 2.13) only when the title proved identity by id (`pick.titleId`, a `choose` on `{tmdb}`/`{imdb}`, or `idOnPage`) or by a known length at full length (at least 0.82); else the move serves this title only (R6). Every hop follows spec 3.4: 301, 302, 303 continue as GET with no body; 307, 308 keep method and body only to the same origin; on any origin change Cookie, Authorization, Proxy-Authorization and every header that held a `{secret.*}` are dropped, and a secret-filled header is never re-filled for a candidate (R4). Any not-listed status from a candidate is an error, never not listed (R18). |
| Output | `s.base` (effective base) and `s.moved = { from, to }`. |
| Errors at run | `<label> <step>: untrusted redirect to <host>` plus ` (<refused reason>)` when `candidate` gave one; `<label> <step>: redirect limit`; `<label> <step>: redirect cycle`; candidate not-listed status: `<label> <step> HTTP <n>` with `status: <n>`. Kotlin refusals carry no status. |
| Failure class | Broken (counts). |
| Node step | `followChain`; `lib/providers/safeFetch.js` option `followRedirects: false`; `lib/selfheal/redirectMove.js` `candidate`, `describe`. Kotlin: `resolve/RedirectMove.kt`. |

### 2.5 `hosts.relays` and `hosts.badHostMs`

| Field | Value |
|---|---|
| Keys | `hosts: { relays: { from, max } \| { list }, badHostMs, on }` |
| Types, range, default | `from`: a path (spec 3.1) read on the found root after `decode`. `max`: integer 1..4, default 3, only with `from`. `list`: 1..4 https origins, no path, no port other than 443. `badHostMs`: integer 0..86400000, default 43200000, only with `relays`. |
| Errors | `source.hosts.relays: { from, max } or { list }`; `source.hosts.relays.max: 1 to 4`; `source.hosts.relays.list: 1 to 4 https origins with no path`; `source.hosts.relays: only with output master`; `source.hosts.badHostMs: only with hosts.relays`; `source.hosts.badHostMs: whole milliseconds 0 to 86400000`. |
| Run order | Master reads (step 9 of section 3). |
| Behaviour | Relays from the answer: each value that is a string equal to its own public https origin, or that origin plus `/`, and that passes the lexical public-host check (no IP literal, no `.lan`, `.local`, `.internal`, `.home`, `.localhost`, no single-label host; R20); valid values first, then duplicates dropped, then the first `max` kept (R19). For a master `https://h/p?q`: hosts = `[origin of h, ...relays without it]`. Order: drop hosts marked bad (mark expired = not bad); if none is left, all hosts in that order; the record's last good host goes first when it is in the list. Each host is asked `host + path + query` of the master. Success: status 200 and text that starts with `#EXTM3U` after a BOM and leading whitespace. Then the host is unmarked, and it becomes last good when the final URL has the same origin. Failure: error, other status, or not a playlist; the host is marked bad for `badHostMs` (map of 64; oldest dropped; last good cleared when it is that host); the next host is tried. An abort, budget end or our own time limit never marks a host (R7). A literal 429 from a host that is not the base or moved origin (not `statuses.throttled`, R17): that host is marked bad for `min(retryAfterSec, 86400) * 1000` (60 s when absent), and the master stops (no further host). A repeat mark keeps the later end time (R8). A 429 from the base or moved origin is the provider throttle (engine 2 rule, plus 2.1). |
| Output | The row is built from the answer that worked: its final URL is the row URL, and relative URIs resolve against it. |
| Errors at run | Not a playlist: `<label> master is not a playlist`. Every host failed: the last host's error. |
| Failure class | One master failing is partial (2.11). Every master on a host 429: error `<label> master HTTP 429`, `status: 429`, not throttled (no `throttleScope`). |
| Node step | `relaysOf`, `relayRead`; `lib/media/relayHosts.js` (`relayOrigins`, `hostOrder`, `markBad`, `markGood`, `publicHost`). Kotlin: `RelayHosts.kt`. The HC code server uses the same modules. |

### 2.6 `find.titleSearch` and `pageProof.sameTitle`

The two keys need each other.

| Field | Value |
|---|---|
| Keys | `find: { titleSearch: { step, list, title, year, spellings: { withYear } } }`; `pageProof: { sameTitle: { yearSlack } }` |
| Types, range, default | `step`: name of a `requests` step. `list`, `title`: paths; `year`: path, optional. `spellings`: optional object; absent = one request with the TMDB title as is. `withYear`: boolean, default false. `yearSlack`: 0 or 1, default 0. |
| Errors | `source.find.titleSearch.step: names a step in requests`; `source.find.titleSearch.step: that step has choose: titleSearch picks the item`; `source.find.titleSearch.step: its url needs {title}`; `source.find.titleSearch: needs pageProof.sameTitle on the same side`; `source.pageProof.sameTitle: needs find.titleSearch on the same side` (R3: `find.on` must equal `pageProof.on`); `source.pageProof.sameTitle.yearSlack: 0 or 1`; `source.find.titleSearch: not with hooks.find`. |
| Run order | When the named step runs, in place of that step's `choose`. Its `take` reads from the chosen item. |
| Behaviour | Spellings: `withYear` false = `searchSpellings(title)` (head on); true = `searchSpellings(title, { year })`. The step runs once per spelling, in order, with `{title}` = the spelling, until `list` is a non-empty array. `list` present but not an array = shape changed. All spellings empty = not listed, why `no search results`. Match on the first non-empty list: passes A then B, each with year gate d = 0, then d = 1 when `yearSlack` is 1. A = the 9 passes of Node `findTitleMatch` with `joined: false` (exact, loose, no article, same part, two prefix-noise passes, three trailing-alt-title passes). B = same `compactTitle`, 4 letters or more. Year gate: a row passes when TMDB has no year, the row has no year, or `abs(rowYear - year) <= d`. Row year from `year`: a 4-digit string or number; a number (epoch seconds when below 1e11, else ms, UTC year); a string starting `YYYY-MM-DD` gives YYYY; anything else is unknown; a year outside 1900..(UTC year of `now`) + 2 is unknown. The chosen item is the first hit in list order. No hit = not listed, why `no same title in <step>`. A same-title match is not proof (spec 6): a film still needs runtime proof, a series an id. |
| Output | The chosen item for `take`. Log `<tag> same title "<row title>" by pass <n>`. |
| Failure class | Not listed (no count); shape changed (counts). |
| Node step | `titleSearchStep`; `utils/titleMatch.js` `searchSpellings`, `matchCatalogueRows`, `catalogueYear`. Kotlin: `SameTitle.kt` `matches`. Kotlin also moves to the next spelling on a 404. |

Shared title vectors: `records3.json` key `titleVectors` (section 6).

### 2.7 `requests[i].extract: { from: "script" }`

| Field | Value |
|---|---|
| Keys | `extract: { from: "script", names: { <valueName>: "<NAME>" } }` on a request step (engine 3 only). |
| Types, range | `names`: 1..3 entries. valueName: `^[a-z][a-zA-Z0-9]{0,19}$`. NAME: `^[A-Za-z_][A-Za-z0-9_]{0,39}$`. |
| Errors | `source.requests.<i>.extract.from: one of 'json', 'next-rsc', 'pattern', 'script'` (engine 3 text; engine 2 keeps its own); `source.requests.<i>.extract.names: 1 to 3 { valueName: NAME }`; `source.requests.<i>.extract.names.<n>: a NAME of letters, digits and _`; `source.requests.<i>.extract: not with hooks.extract` (R2). |
| Behaviour | For each NAME: the first assignment `window.NAME =` (an `=` that is not part of `==`, `===`, `!=`, `<=`, `>=`, `=>`; R13). If the next character is `{`: scan to the matching close, skipping JSON strings with `\` escapes; depth counts `{` and `[`; depth above 64 = shape changed; the slice is parsed as JSON. If it is `"`: the JSON string literal `"(?:[^"\\]\|\\.)*"` is parsed. Else, no match, or bad JSON: that value is missing. The root is an object of the values found. It is never null, so a page with none gives `{}`, and `pick` decides. |
| Failure class | Shape changed (counts) on the depth limit only. |

Wave 1 (review fault 4): `requests[i].extract.unreadable: "notListed"`, only with `from: "json"` or a `{ movie, tv }` from holding `"json"`. A JSON answer that does not parse to an object is then not listed at that step (why `<step> answer unreadable`), not shape changed. Full text: wave 1 keys.md K16.
| Node step | `scriptRoot`; `lib/media/pageScript.js` `scriptValues`. Kotlin: `PageScript.kt` `values`. |

### 2.8 `decode` block and the hook `sealedPage`

| Field | Value |
|---|---|
| Keys | `decode: { hook, into, secrets, maxIterations, on }` |
| Types, range, default | `hook`: a name in the decode block registry. `into`: one path segment, default `decoded`; must not be a key the root already has (else shape changed at run). `secrets`: 0..3 names from `source.secrets`. `maxIterations`: integer 1..1000000, default 1000000. |
| Errors | `source.decode.hook: unknown hook; registered: <names>`; `source.decode.into: one field name`; `source.decode.secrets.<i>: not named in source.secrets`; `source.decode.maxIterations: 1 to 1000000`. A name listed in `decode.secrets` counts as used for the spec 2.7 rule `not used by any template or hook`. |
| Run order | After the last find step's extract, before `pick`. |
| Contract | `fn(root, ctx) -> { value, partial }`. `ctx` = engine 2 ctx plus `deadline` (ms epoch), `signal`, `maxIterations`, `secretNames`; `ctx.secret(name)` only for names in `decode.secrets`. The engine sets `root[into] = value`. `partial: true` makes the answer partial (2.11). A thrown error is a hook crash. `value` must be an object, else shape changed. |
| Registry | Node `jsonSourceHooks.js` block registry `BLOCK_HOOKS = { decode: { sealedPage } }` with `getBlock`, `blockNames`. Point hooks (`source.hooks`) are gone, so a block hook is the only hook a record can name. Kotlin: empty block registry; a record naming a decode hook is invalid on the app (`source.decode.hook: unknown hook; registered: none`). |
| `sealedPage` (Node only) | Input root `{ play, sealKey }` from 2.7. Output `value = { sources: [{ url, label, thumbs: { vtt, sprite? } \| null }], relays: [origin], runtimeMinutes }`, `partial`. Body: `lib/media/sealedPage.js` (stream list, v1 unseal) and `lib/media/sealCipher.js` (v2 seal) behind `providers/types/hooks/sealedPage.js`, without the HC identity checks (those are `pageProof`). Secrets: `ctx.secret` values for the listed names, first is current. Proof of work: `min(k.m, maxIterations)`; it yields to the event loop at least every 10000 tries and stops with an abort error when the title's signal fires (R12). Decode memo 10 min, 64 entries. Name check: `sealedPage` holds no record id and no host end. |
| Failure class | Hook crash (counts): `<label> hook decode "sealedPage" failed: <message, 80 chars>`. |
| Node step | `decodeRoot`. |

### 2.9 `pick.answerOk`

| Field | Value |
|---|---|
| Keys | `pick: { answerOk: "<path>" }` (engine 3 key inside the engine 2 `pick`). |
| Behaviour | Read on the root before `pick.item`. Not JSON `true` = shape changed. |
| Errors | `source.pick.answerOk: a dotted path`; `source.pick.answerOk: not with hooks.pick` (R1); run: `<label> answer shape changed`. |
| Failure class | Shape changed (counts). |
| Node step | `answerOk`. |

### 2.10 `pageProof.idOnPage` and `pageProof.episodeOnPage`

| Field | Value |
|---|---|
| Keys | `pageProof: { idOnPage: { path, required, whenPresent }, episodeOnPage: { season, episode, kind, filmKind } }` |
| Types, default | Paths are read on the picked item (`pick.item`), like `pick.titleId`. `required`: boolean, default false. `whenPresent`: 1..3 paths. `season`, `episode`: paths, both required. `kind`: path, optional; `filmKind`: text 1..20, required with `kind`. |
| Errors | `source.pageProof.idOnPage: not with pick.titleId: one place for the id`; `source.pageProof.idOnPage.whenPresent: 1 to 3 dotted paths`; `source.pageProof.episodeOnPage.season: required`; `source.pageProof.episodeOnPage.filmKind: required with kind`; `source.pageProof.idOnPage: not with hooks.pick` and the same for `episodeOnPage` (R1). |
| Behaviour | `idOnPage`: the value at `path` and every non-blank `whenPresent` value must equal `ids[accepts.id]` (spec 3.2 string compare). A blank `path` value: `required` true = not listed, why `page has no id`; false = engine 2 rule (film falls back to runtime proof). A match is proof `id` and counts for spec 6 validation like `pick.titleId`. `episodeOnPage` for a series: both values must equal the asked season and episode (spec 3.2 number compare), else not listed, why `page is for another episode`. For a film: a season or episode value that is a whole number above 0, or a non-blank `kind` value not equal to `filmKind` (spec 3.2 text compare), is not listed, why `page is not a film`. |
| Failure class | Not listed (no count). |
| Node step | `pageProof`. |
| Wave 1 follow-up (K19) | `pageProof.mismatch: 'error'`: a failed idOnPage or episodeOnPage check throws `<label> title identity mismatch` (or contradictory title identity, episode identity mismatch, media type mismatch) instead of not listed; a series page for another real episode reached at an address ending in that episode's numbers stays not listed. Full text: wave 1 keys.md K19. |

### 2.11 `sources`

| Field | Value |
|---|---|
| Keys | `sources: { mode, afterMs, askEach: { as, list, fromStep }, on }` |
| Types, range, default | `mode`: `"all"` \| `"inTurn"` \| `"hedge"`, required. `afterMs`: integer 100..60000 (raised from 10000 in wave 1 so a hedge can wait for the first source's whole title budget), required with `hedge`, else refused. `askEach.as`: value name, not taken by any `take`. `askEach.list`: 1..16 distinct strings of `^[A-Za-z0-9_.-]{1,40}$`. `askEach.fromStep`: a `requests` step name; that step and every later step must not be the titleSearch step. |
| Errors | `source.sources.mode: one of 'all', 'inTurn', 'hedge'`; `source.sources.mode: race\|phased: not built yet`; `source.sources.mode: hedge needs sources.askEach`; `source.sources.mode: only with output master or sources.askEach`; `source.sources.afterMs: whole milliseconds 100 to 60000`; `source.sources.afterMs: only with mode hedge`; `source.sources.askEach.as: a value name not taken by a step`; `source.sources.askEach.list: 1 to 16 distinct short words`; `source.sources.askEach.fromStep: names a step in requests after the titleSearch step`; `source.sources: not with hooks.find`. A `{v.<as>}` used before `fromStep` is refused by the template check (`no earlier step takes this value: {v.<as>} ...`). |
| What a source is | With `askEach`: one list value. Steps before `fromStep` run once; steps from `fromStep` run per value with `{v.<as>}` = the value; then pick, proof, subtitles, label and read, per value. Without `askEach`: one master link of `output: master`. |
| `all` | Every source at once. Rows in source order. |
| `inTurn` | One after another, in order. Every source is read. |
| `hedge` | Source 1 alone. The rest start together when source 1 ends without rows, or `afterMs` after source 1 started. Results are taken in list order: the first source with rows wins; every loser is cancelled at once (abort signal on Node, coroutine cancel on Kotlin), makes no further request and is not partial (R9). |
| Always (when a `sources` block is on) | Rows from several sources are joined in source order; a later row with the same `url` is dropped. One source failing (error, all masters failed) makes the answer partial when another gives rows: `rows.upstreamError = "<label>: some sources were unavailable"` (Node), `Resolved.incomplete = true` (Kotlin). A provider throttle stops sources not yet started; with rows: rows plus that partial; without: the throttle error. Budget end with rows: rows plus `"<label>: lookup incomplete"`. No rows: every source not listed = not listed; any wrong film and no error = wrong film; else the first error in source order. Without a `sources` block a failed master is dropped silently, as in engine 2. |
| Node step | `runSources`, `join`, `forSource`; `lib/media/sourcesHedge.js` `runSources`, `hedge` (also used by the ShowSST code server). Kotlin: `Capabilities.runSources`. |
| `firstErrorStops` (wave 1 K12, review fault 7) | `true` or absent, only with `inTurn` or `hedge`. Source 1 ending with an error, a wrong film, or its own timeout (the title's own deadline or cancel excepted) ends the list: no other source is asked. Not listed and all-dropped go on. |

### 2.12 `fields.thumbs`, `lengthProof.pageRuntime`, `lengthProof.perSource`

| Field | Value |
|---|---|
| Keys | `fields.thumbs: { vtt, sprite }` (master `list` only); `lengthProof: { pageRuntime, perSource, on }` |
| Types, default | `vtt`: path, required; `sprite`: path, optional. `pageRuntime`: 1..2 paths on the picked item. `perSource`: boolean, default false. |
| Errors | `source.fields.thumbs: only with output master and fields.list`; `source.fields.thumbs.vtt: required`; `source.lengthProof.pageRuntime: 1 to 2 dotted paths`; `source.lengthProof.perSource: true or false`; `source.fields.thumbs: not with hooks.pick` and `source.lengthProof.pageRuntime: not with hooks.pick` (R1). Record `checks.runtime` stays the switch; there is no `lengthProof.runtime` key (`unknown field`). |
| thumbs | A link whose `vtt` value is an https link (spec 3.4) gets `row.thumbnails = { vtt, sprite?, headers: <row headers> }`; `sprite` is kept only when it is an https link too. Never fetched. |
| pageRuntime | Films only, when `checks.runtime` is on and TMDB has no runtime: the first value that is a number above 0 and below 1440 is the wanted runtime. |
| perSource | Every master is checked, not only the first Telugu one: the two-level rule of spec 6 per master. Wrong film = that master dropped (drop account `policy`, `runtime`); shorter = that row gets `durationSec`. Every master dropped = wrong film. |
| Length rule | `lengthVerdict('twoLevel', ...)` (`lib/media/masterRow.js`; Kotlin `parts/MasterRow.kt`). Engine 2 and 3 records resolve to `twoLevel`; engine 1, catalogue-hls, linked and embed-hls to `oneLevel` (`lengthRuleOf`). |
| Node step | `withThumbs`, `pageRuntimeOf`, `wantedRuntime`, `lengthOf`, `markShorter`. |
| Wave 1 follow-up (K17, K18) | `lengthProof.waitInBudget: true`: the wanted runtime is awaited before any master read, never past the title budget, and a master whose length check the budget cuts gives no row (old HubCloud). `lengthProof.seriesRuntime: 'page'` (needs pageRuntime): a series is checked against the page runtime, no TMDB runtime asked. Node `inBudget`, `readMasters`. Full text: wave 1 keys.md K17, K18. |

### 2.13 `heal.redirectMove`

| Field | Value |
|---|---|
| Keys | `heal: { redirectMove: {}, on }` (inside `source`; the record-level `heal` keeps its meaning). Needs `hosts.followMove`. |
| Errors | `source.heal.redirectMove: needs hosts.followMove on a side that includes the server` (R3); `source.heal.redirectMove: an empty object`. |
| Behaviour | Once per title with rows: a proven move is stored with `redirectMove.store(record id, 'base', origin, { redirect, tmdbId, previous })`; else a base in use is renewed with `redirectMove.renew`. `store` answering false (an admin undid it) clears the in-memory move at once and the title errors (R5). With `heal.redirectMove` on (server), each title starts from `utils/upstreamBase.getBase(record id, source.base)`, so an admin undo takes effect on the next title; the in-memory move is used only when `heal.redirectMove` is off. Store or renew throwing is logged only. Device: nothing beyond the in-memory move of 2.4 (use `on: "server"`). |
| Errors at run | `<label> move to <host> refused: the value was undone by an admin`. |
| Node step | `keepMove`. Kotlin: not built beyond 2.4. |

### 2.14 Engine 3 row fields (always, engine 3 only)

- `serverLabel` = `<label> / <link label>` when the master link has a label, else `<label>`.
- `providerGroup` = record `group`, else `<label>`.
- Engine 2 `display` stays as built today.
- Written only when at least one built setting is on (rule 0.5). Node `rowFields`. Kotlin carries them on `EngineResult.Rows` (`serverLabels`, `providerGroup`).

### 2.15 `media.readHeaders`

| Field | Value |
|---|---|
| Keys | `media: { readHeaders: { <Header>: "<template>" }, on }`. Every other `media` key is `unknown field`. |
| Types | 1..4 entries. Header name `^[A-Za-z0-9-]{1,40}$`. Value: one line, up to 300 characters, placeholders `{base}` `{tmdb}` `{season}` `{episode}` only. |
| Errors | `source.media.readHeaders: 1 to 4 { Header: template }`; `.<Header>: bad header name`; `.<Header>: this header is set by the engine or refused (Cookie, Authorization, Host, Content-Length, Content-Type, Transfer-Encoding, Connection, Range)`; `.<Header>: value must be one line up to 300 characters`; `.<Header>: never {secret.*}: master reads go to hosts the record does not list`; `.<Header>: looks like a secret: master reads never carry one`; `.<Header>: only {base} {tmdb} {season} {episode}`; `source.media.readHeaders: only with output master`. |
| Behaviour | Sent on master, variant and length reads, direct and relay: `playbackHeaders`, then `readHeaders` over them (names compared without case). Rows keep `playbackHeaders` only. The cross-origin drop rule of spec 3.4 applies. |
| Node step | `readHeadersOf`. From HC: the page `Accept` header (lead decision L7). |

### 2.16 `delegate`, `find.catalogueLink`, `pageProof.listedMarker` (wave 3)

| Field | Value |
|---|---|
| Keys | `delegate: { url: { movie, tv }, on }`, `find.catalogueLink: { page, server, keyParam }`, `pageProof.listedMarker: { pattern }`. |
| Types | `delegate.on` only `server`. `url.movie` required, `url.tv` required when `accepts.tv`; each a template up to 300 characters that starts `{base}` or `https://`. `catalogueLink.page` a catalogue page name; `server` a regex of 1..200 characters; `keyParam` `^[A-Za-z0-9_]{1,20}$`, required when a url uses `{key}`. `listedMarker.pattern` a regex of 1..300 characters, placeholders allowed. |
| Errors | `source.delegate: needs find.catalogueLink`; `source.find.catalogueLink: only with delegate`; `source.pageProof.listedMarker: only with delegate`; the usual `required`, `unknown field` and bad regex errors. |
| Behaviour | The record's page walk runs as one step: the catalogue page names the server's link, the link opens the server page, each child server on it resolves with its own code. `listedMarker` turns a page with no match for the title into `notListed`. A failing child is named in `failedProvider`. Learned keys live per resolver, as before. |
| App | Server only. The app keeps `delegate` unknown and refuses such a record; it knows `catalogueLink` and `listedMarker` as keys. |

## 3. Run order of one title (engine 3)

1. gate: `accepts`, series season and episode (engine 2); `gate.coolDown`.
2. ids: tmdb; `ids.imdb` or the engine 2 imdb rule; title and year as templates need.
3. find, per source when `askEach` (2.11): steps in order. Per request: secret host rule, read (`find.retry`, `hosts.followMove`), statuses, extract (incl. `script`), `choose` or `titleSearch` + `sameTitle`, `take`.
4. `decode` block on the last root.
5. pick: `answerOk`, `pick.item`, `pageProof.idOnPage`, `episodeOnPage`, engine 2 pick, `fields` (incl. `thumbs`).
6. proof check (spec 6).
7. subtitle request (engine 2).
8. label (engine 2).
9. read: files as engine 2; masters per `sources.mode`, each through `hosts.relays`, with `media.readHeaders`.
10. length: engine 2 rule, or `perSource`; wanted runtime from TMDB, else `pageRuntime`.
11. rows: engine 2 row, then 2.14 fields, then `thumbnails`.
12. `heal.redirectMove`.
13. secret drop (spec 2.7), then partial text.

## 4. Not built (each refused: `<path>: unknown field`)

These names come from the design. No code runs them. Each is refused as `unknown field`, except `source.find.mode` and the `sources.mode` values `race` and `phased`, which give `not built yet` (rule 0.7).

- `source.gate.accepts`, `source.gate.episodeRequired`
- `source.ids.titleYear`, `.otherNames`, `.absoluteEpisode`
- `source.hosts.list`, `.pairs`, `.walk`, `.rediscover`; `.followMove.sameNamePattern` (`source.hosts.followMove: an empty object`)
- `source.session` (whole block)
- `source.find.mode`, `.steps`, `.catalogueFile`, `.perItem`, `.seasonAsItem`, `.titleSearch.otherNames`, `.titleSearch.seasonWord`
- `source.decode.secretRef`, `.field`
- `source.pick.notHereWhen`, `.retryWhen`, `.dropWhen`, `.dropCodecs`, `.sourceKey`
- `source.pageProof.idCrossCheck`, `.tieBreak`, `.seasonName`, `.sameTitle.minScore`
- `source.sources.mode` values `race`, `phased`; `.askEach.listPath`, `.askEach.plain`, `.learnOrder`, `.sourceCoolDown`
- `source.media` keys other than `readHeaders` (`retry`, `initCodecProbe`, `fingerprintDedupe`, `route`, `routeHosts`, `headerProfiles`, `requestProfile`)
- `source.lengthProof.runtime` (record `checks.runtime` is the switch)
- `source.languages`, `source.verify`, `source.finish`, `source.late`, `source.throttle`, `source.playback` (whole blocks)
- `source.heal.host`, `.key`, `.path`, `.headerProfile`, `.catalogue`, `.device`
- `source.pick.on` (lead decision L1)
- Engine rule `obsolete` for a call that began under older settings: not in the engine. The registry and the MultiMovies code server have their own `obsolete` mark.

## 5. Address guard and secrets on each new request path

| Path | Address guard | Secrets |
|---|---|---|
| titleSearch spellings (2.6) | Same as a request step: https, public address, every hop (Node `lib/net/addressGuard.js` via `safeFetch`; Kotlin `JsonSourceEngine.publicAddress` + DNS check). | Spec 2.7: a step that fills a secret goes only to a listed origin. Each spelling is a separate check. |
| askEach runs (2.11) | Same as a request step. `{v.<as>}` is a list value from the record, filled URL-encoded. | Same as a request step. A list value is not a host source. |
| find.retry (2.3) | The retried request is checked again. | Same rule, checked again. |
| followMove (2.4) | Every hop checked by the guard. A candidate must also pass `redirectMove.candidate` (public, https, no port). | A request that fills a secret is re-checked against the candidate origin before the hop: not listed = `ESECRETHOST`. A candidate origin is never a listed origin. Cross-origin header drop of spec 3.4 applies before the re-fill. |
| relay master reads (2.5) | Every relay host and hop checked. Relays from an answer must be a public https origin (lexical check), then the guard at connect. | Master reads send `playbackHeaders` only. Those cannot hold `{secret.*}` (engine 2 rule). A relay is never a listed origin. |
| decode hook (2.8) | `ctx.request` as engine 2 (6 calls, guard, 1 MB). `sealedPage` makes no request. | `ctx.secret` only for `decode.secrets`. A hook request carrying a secret value follows the listed-origin rule. Rows and subtitles holding a secret are dropped (spec 2.7). |
| imdb lookup (2.2) | Not a site request (app or server TMDB client). | None. |
| heal store (2.13) | No request. | None. |

## 6. Shared case file `test/fixtures/engine-shared/records3.json`

Same shape as `records2.json` (`{ about, cases }`), plus `titleVectors`. Differences:

- Every case: `since: 3`, `expectedFrom: "spec"` or `"node-engine3@<sha>"`.
- `answers[]` may hold `fail: "reset"`: the mock throws a reset (Node: `Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })`; Kotlin: `IOException("Connection reset")`). Several answers for one URL are used in order, the last repeats (records2 rule).
- `answers[]` 3xx with `Location`: the mock follows them unless the engine read with `followRedirects: false` (Node) or by hand (Kotlin); then the 3xx itself is the answer.
- `imdbLate: true`: the mock `imdbOf` never answers within the case.
- `titles: [title, ...]` in place of `title`, with `now: [ms, ...]` and `expected: [block, ...]` of the same length: runs on one engine instance, in order (state kept between calls).
- `runsOn: "server" | "device"`; a case with `source.secrets` is `"server"`. `expectedDevice`: optional block that replaces `expected` on the device side (blocks with `on`).
- `expected.upstreamError`: exact partial text (Node `rows.upstreamError`); on Kotlin it means every row has `incomplete = true`.
- `expected.why`: optional; when present, the not-listed reason must equal it.
- Rows project as records2 `projectRow2` plus `serverLabel`, and `thumbnails` `{ vtt, sprite, headers }` when set.
- Reset failure cases leave out `message` (platform texts differ).
- `titleVectors[]`: `{ name, title, year, yearSlack, now, rows: [{ title, year }], expected: [index, ...] }`: `expected` = every index the winning pass accepts, in row order (Node `matchCatalogueRows`, Kotlin `SameTitle.matches`). At least 12 vectors: each of the 9 passes of A, B, year d=1 only with slack 1, a part conflict that must not match, an under-4-letter title.

Tests: Node `test/engineShared.test.js` (new block, same runner as records2 with engine 3), Kotlin
`EngineShared3Test.kt` (copy of `EngineShared2Test.kt` runner). Never written by `ENGINE_SHARED_WRITE`.

### 6.1 Cases (at least 3 per built setting: off, limit, failure)

| Setting | Off by default | Limit | Failure |
|---|---|---|---|
| engine 3, no blocks | `e3-none-equals-e2` (records2 rerun, 38) | `e3-unknown-block-key` invalid `source.find.mode: not built yet` | `e3-block-in-engine2` invalid `source.hosts: unknown field` |
| `on` | `on-default-both` | `on-server-only-device-ignores` (`expectedDevice`) | `on-bad-value` invalid `source.sources.on` |
| gate.coolDown | `cooldown-off-second-call-asks` (2 titles) | `cooldown-maxsec-caps-retryafter` (Retry-After 99999, maxSec 60) | `cooldown-second-call-throttled-no-request` |
| ids.imdb | `imdb-engine2-missing-notlisted` | `imdb-waitms-4001-invalid` | `imdb-optional-late-uses-fallback` (`imdbLate`), `imdb-required-bad-format-notlisted` |
| find.retry | `retry-off-reset-is-error` | `retry-times-3-fourth-reset-error` | `retry-times-4-invalid` |
| hosts.followMove | `move-off-crossorigin-followed` | `move-third-redirect-limit` | `move-second-hop-refused`, `move-candidate-404-error`, `move-other-brand-refused` |
| hosts.relays | `relays-off-master-fails` | `relays-max-3-of-5` | `relays-all-fail-last-error`, `relays-host-429-skips-source`, `relays-only-with-master-invalid` |
| hosts.badHostMs | `badhost-default-skips-on-second-call` (2 titles) | `badhost-0-no-memory` | `badhost-without-relays-invalid` |
| titleSearch + sameTitle | `search-off-engine2-choose` | `search-year-slack-1-hits-near-year` | `search-no-results-notlisted`, `search-list-not-array-shape`, `search-needs-sametitle-invalid` |
| extract script | `script-off-json` | `script-depth-65-shape` | `script-missing-name-empty-root` (answerOk then shape changed) |
| decode sealedPage | `decode-off-plain-urls` | `decode-maxiterations-cap-error` (server) | `decode-hook-unknown-invalid`, `decode-secret-not-named-invalid` |
| pick.answerOk | `answerok-off-engine2` | `answerok-string-true-is-not-true` | `answerok-false-shape` |
| idOnPage | `idonpage-off-runtime-proof` | `idonpage-whenpresent-3` | `idonpage-mismatch-notlisted`, `idonpage-required-missing-notlisted` |
| episodeOnPage | `episode-off-rows` | `episode-film-kind-other-notlisted` | `episode-other-episode-notlisted` |
| sources.mode | `sources-off-parallel-unordered` | `sources-inturn-ordered` | `sources-one-fails-partial`, `sources-hedge-without-askeach-invalid` |
| sources.hedge | `hedge-first-wins-no-more-requests` | `hedge-afterms-99-invalid` | `hedge-first-notlisted-second-wins`, `hedge-all-notlisted` |
| sources.askEach | `askeach-inturn-joins-dedupes` | `askeach-17-values-invalid` | `askeach-value-before-fromstep-invalid` |
| fields.thumbs | `thumbs-off-no-field` | `thumbs-vtt-http-dropped` | `thumbs-with-files-invalid` |
| lengthProof.pageRuntime | `pageruntime-off-unknown-keeps` | `pageruntime-1440-ignored` | `pageruntime-wrong-film` |
| lengthProof.perSource | `persource-off-first-telugu-decides` | `persource-shorter-marks-one-row` | `persource-all-wrong-wrongfilm` |
| heal.redirectMove | `heal-off-move-in-memory` (2 titles) | `heal-without-followmove-invalid` | `heal-undone-by-admin-error` (server, mock store false) |
| invented 3-server record | `mix-titlesearch-hedge-relays` (rows) | `mix-hedge-second-source-relay` | `mix-series-without-id-invalid` |
| HubCloud record (section 7) | `hc-rrr-v1-page` | `hc-series-redirected-episode` | `hc-v2-seal-wrong-secret-crash` (all `runsOn: server`) |
| length rule | | `length-rule-two-level-066-kept-shorter` (a 0.66 copy is kept as shorter) | |
| cool-down key | | `cooldown-key-after-kept-move` (3 titles) | |
| one side per record | | | `on-blocks-differ-invalid` |

## 7. HubCloud: every behaviour mapped

`R` = record setting, `H` = method-named hook, `E` = engine rule (no setting), `X` = not mapped (missing or
dropped, with the chosen answer). Full table, 59 rows: section 7.1.

### 7.1 Behaviour table

| # | Behaviour | Maps to |
|---|---|---|
| 1 | Off switch answers not listed | E: record `state` |
| 2 | Base from config, public https | R: `source.base`; E: guard |
| 3 | Budget 12 s, clamp 1..16 s | R: `limits.budgetMs: 12000` (engine clamp 1..20 s) |
| 4 | Series without season or episode: not listed | E: engine 2 gate |
| 5 | Own-origin 429 cool-down, 32 entries, provider scope | R: `gate.coolDown` |
| 6 | Relay or CDN 429 is that host's | R: `hosts.relays` (2.5 429 rule) |
| 7 | One deadline, keep verified rows on deadline | E: budget; R: `sources` ("lookup incomplete") |
| 8 | Title path by IMDb id, TMDB fallback, 1.5 s wait | R: `ids.imdb {optional, fallback "tmdb-{tmdb}", waitMs 1500}`, url `{base}/watch/{imdb}?embed=1` |
| 9 | Series path | R: `requests[0].url.tv` |
| 10 | UA, Referer, Origin headers | R: step `headers`, `playbackHeaders` with `{base}` |
| 11 | Redirects at most 2, cycle check, public URL per hop | R: `hosts.followMove` (limit 2, cycle); E: guard |
| 12 | Reset retry x3, 100 ms, page only | R: `find.retry {on reset, times 3, delayMs 100}` |
| 13 | 429 = quota error with Retry-After | E: `statuses.throttled` (engine default retry 60 s; open question 6) |
| 14 | Same-brand move candidate, one hop, own Referer/Origin | R: `hosts.followMove` |
| 15 | Other same-origin redirects followed | R: `hosts.followMove` |
| 16 | Page 404 from configured host: not listed; from candidate: error | E: statuses + 2.4 candidate 404 rule. Kotlin gives not listed for both: X, Node rule chosen |
| 17 | Non-200: error with status | E: engine 2 |
| 18 | `window.__PA_PLAY__` object, `__PA_SEAL_KEY__` string, 1 MB, depth 64 | R: `extract {from script, names {play, sealKey}}`; E: 1 MB |
| 19 | `ok !== true` or no item: error | R: `pick.answerOk: "play.ok"`. Kotlin not listed on `ok:false`: X, Node rule chosen |
| 20 | tmdb id on page must equal | R: `pageProof.idOnPage {path "item.tmdb_id", required}` (class changes: open question 1) |
| 21 | IMDb cross-check | X: not built (`idCrossCheck`); Node behaviour (no check) chosen |
| 22 | `movie.tmdb_id` contradicts | R: `idOnPage.whenPresent ["movie.tmdb_id"]` |
| 23 | Episode identity | R: `pageProof.episodeOnPage {season "item.season", episode "item.episode"}` |
| 24 | Sent to another episode: not listed | R: `episodeOnPage` (every episode mismatch is not listed) |
| 25 | Film page with season, episode or other type: error | R: `episodeOnPage {kind "item.type_slug", filmKind "movie"}` (class: open question 1) |
| 26 | Streams list, else `item.video_url` | H: `sealedPage`. Kotlin (missing = error, empty = not listed): X, Node chosen |
| 27 | v2 seal: decode when a stream URL is empty | H: `sealedPage` (`decode.secrets ["seal","sealOld"]`) |
| 28 | v2 decode fails but a v1 URL exists: partial | H: `sealedPage` returns `partial` |
| 29 | Proof of work, cap 1e6 (Kotlin 2e6), every 4096 | H: `sealedPage`; R: `decode.maxIterations` (cap 1e6 chosen) |
| 30 | sha256 counter keystream, secrets tried in order | H: `sealedPage` |
| 31 | Patch list filter (streams, item thumbs, rv) | H: `sealedPage` |
| 32 | Decode memo 10 min, 64 | H: `sealedPage` (code) |
| 33 | v1 `pa!~` XOR unseal with page key | H: `sealedPage` |
| 34 | First 8 streams; more = partial | H: `sealedPage` (partial); E: master cut 8. Kotlin errors over 8: X, Node chosen |
| 35 | Unusable URL: partial; dedupe by URL | H: `sealedPage` |
| 36 | No source: error | H: `sealedPage` throws (hook crash, counts) |
| 37 | Label cut to 80 | H: `sealedPage`; R: `fields.label "label"` |
| 38 | Kotlin label fallback `version_slug` | X: Node rule (label only) chosen |
| 39 | Seek thumbnails per stream, item, v2; row headers | H: resolved by `sealedPage`; R: `fields.thumbs {vtt "thumbs.vtt", sprite "thumbs.sprite"}` |
| 40 | Runtime: TMDB, page fallback; Kotlin page only | R: `lengthProof.pageRuntime ["item.runtime_minutes","movie.runtime_minutes"]`; Kotlin follows Node |
| 41 | Relays `rv`, up to 3, origin only | R: `hosts.relays {from "decoded.relays", max 3}` |
| 42 | Host order, 12 h bad, last good first, all bad = all | R: `hosts.badHostMs 43200000` |
| 43 | Master must start `#EXTM3U`; else next host | R: `hosts.relays` (2.5) |
| 44 | Row from the master that answered | R: `hosts.relays` (row URL = final URL) |
| 45 | Runtime check per source, drop that source | R: `lengthProof.perSource: true` (two levels both sides) |
| 46 | Runtime checked on series too | X: engine never checks a series (spec 6); keeps more rows |
| 47 | Sources in turn (server), all at once (device) | R: `sources {mode "inTurn", on "server"}`; device = engine 2 parallel |
| 48 | Source failure = partial; provider 429 stops loop | E: `sources` always rules |
| 49 | All mismatched, none partial: not listed | X: engine gives wrong film (no count either); listed change |
| 50 | Store proven move after rows, renew, admin undo | R: `heal.redirectMove {on server}`; device: 2.4 memory |
| 51 | Partial texts | E: 2.11 texts (wording changes) |
| 52 | Throttle export to admin test child | X: not wired this round (open question 5) |
| 53 | Canary title | X: record test defaults, not engine |
| 54 | Kotlin DNS private address refusal, 1 MB body cap | E: Kotlin engine guard and `TEXT_MAX` |
| 55 | Kotlin row key `hubcloud-<id>-<masterKey>` | X: `pick.sourceKey` not built; device keeps HR |
| 56 | Kotlin Retry-After parse (seconds <= 3600, date, default 60) | E: Kotlin engine throttle rule |
| 57 | Kotlin master 429 = provider throttle | X: Node host rule (row 6) chosen |
| 58 | Kotlin distinct rows by URL | E: 2.11 join drops repeat URLs |
| 59 | Seal secret value in code and served config | R: `source.secrets {seal: "HUBCLOUD_SEAL", sealOld: "HUBCLOUD_SEAL_OLD"}` from env; record server only |

### 7.2 The HubCloud engine 3 record (server only)

```json
{ "id": "hubcloud", "label": "HubCloud", "group": "HubCloud", "type": "json-source", "resolveOn": "server",
  "limits": { "budgetMs": 12000 }, "checks": { "runtime": true },
  "source": { "engine": 3,
    "accepts": { "movie": true, "tv": true, "id": "tmdb" },
    "base": "https://hdplay4u.net",
    "gate": { "coolDown": {} },
    "ids": { "imdb": { "optional": true, "fallback": "tmdb-{tmdb}", "waitMs": 1500 } },
    "hosts": { "followMove": {}, "relays": { "from": "decoded.relays", "max": 3 }, "badHostMs": 43200000 },
    "requests": [ { "name": "page",
      "url": { "movie": "{base}/watch/{imdb}?embed=1", "tv": "{base}/series/tmdb-tv-{tmdb}/s-{season}/ep-{episode}?embed=1" },
      "headers": { "User-Agent": "<browser UA>", "Referer": "{base}/", "Origin": "{base}" },
      "extract": { "from": "script", "names": { "play": "__PA_PLAY__", "sealKey": "__PA_SEAL_KEY__" } } } ],
    "find": { "retry": { "on": "reset", "times": 3, "delayMs": 100 } },
    "secrets": { "seal": "HUBCLOUD_SEAL", "sealOld": "HUBCLOUD_SEAL_OLD" },
    "decode": { "hook": "sealedPage", "secrets": ["seal", "sealOld"], "into": "decoded" },
    "pick": { "item": "play", "answerOk": "play.ok" },
    "pageProof": { "idOnPage": { "path": "item.tmdb_id", "required": true, "whenPresent": ["movie.tmdb_id"] },
                   "episodeOnPage": { "season": "item.season", "episode": "item.episode", "kind": "item.type_slug", "filmKind": "movie" } },
    "output": "master",
    "fields": { "list": "decoded.sources", "url": "url", "label": "label", "thumbs": { "vtt": "thumbs.vtt", "sprite": "thumbs.sprite" } },
    "sources": { "mode": "inTurn", "on": "server" },
    "lengthProof": { "pageRuntime": ["item.runtime_minutes", "movie.runtime_minutes"], "perSource": true },
    "playbackHeaders": { "User-Agent": "<browser UA>", "Referer": "{base}/", "Origin": "{base}" },
    "heal": { "redirectMove": {}, "on": "server" } } }
```

Note: `pick.item: "play"` makes `fields.list` relative to `play`; the hook writes `root.decoded`. So
`fields.list` reads `decoded.sources` from the root, not the item. Rule: a `fields.list` path whose first
segment equals `decode.into` is read on the root. This is the only root-relative field path.

The record as tested also carries the shipped row's `needsProxy`, `proxyReason`, `routeCheckedAt`, a page `Accept` header (now `media.readHeaders`, 2.15), and secret refs named after the record id (`<ID>_SEAL`) (lead decisions L6, L7).

### 7.3 Invented record using three servers' steps

```json
{ "id": "fx3-mix", "label": "Fx3Mix", "type": "json-source", "resolveOn": "both", "checks": { "runtime": true },
  "source": { "engine": 3, "accepts": { "movie": true, "tv": false, "id": "tmdb" }, "base": "https://api.mix.example",
    "requests": [ { "name": "search", "url": "{base}/search?q={title}", "take": { "id": "id" } },
                  { "name": "sources", "url": "{base}/title/{v.id}/{v.src}" } ],
    "find": { "titleSearch": { "step": "search", "list": "results", "title": "name", "year": "year" } },
    "pageProof": { "sameTitle": { "yearSlack": 1 } },
    "sources": { "mode": "hedge", "afterMs": 1500, "askEach": { "as": "src", "list": ["s1", "s2", "s3"], "fromStep": "sources" } },
    "hosts": { "relays": { "list": ["https://r1.mix.example"] } },
    "output": "master", "fields": { "list": "masters", "url": "url", "language": "lang" } } }
```

Title search and same title from CastleTV, hedge over named sources from ShowSST, relays from HubCloud.

## 8. Failure classes (summary)

| Outcome | Count against server | Settings that give it |
|---|---|---|
| Not listed | No | `ids.imdb.required`, titleSearch no results or no same title, `idOnPage`, `episodeOnPage`, all sources not listed |
| Throttled | No | `gate.coolDown`, base-origin 429 |
| Wrong film | No | `perSource` all wrong, `pageRuntime` wrong |
| Partial (rows kept) | No | source failure, `sealedPage` partial, budget end with rows |
| Broken / shape changed / hook crash | Yes | `find.retry` exhausted, `followMove` refusals, `answerOk`, script depth, `sealedPage` crash, relays all failed, host 429 on every master (status 429, not throttled) |

## 9. Open questions (lowest-risk answer chosen, marked CHOSEN)

1. Identity mismatch class. Old HC (Node and Kotlin) counts a wrong tmdb id or episode as an error.
   Engine 2 makes `pick.titleId` mismatch not listed. CHOSEN: engine 2 class (not listed, reason kept).
   The HC saved set lists every changed outcome for owner approval before HC moves.
2. Kotlin differences from Node in HC (rows 16, 19, 21, 26, 34, 38, 40, 46, 57). CHOSEN: Node rule for
   the engine on both sides. `HubcloudResolver` stays the device path, unchanged, this round.
3. `sealedPage` on the device. Engine records with secrets are server only (spec 2.7). CHOSEN: Node only
   this round; the HC engine record is `resolveOn: server`. The seal value moves to env
   `PROVIDER_SECRET_HUBCLOUD_SEAL` before the record can run; served `hubcloud.sealSecrets` stays for
   installed apps. Unverified: whether the VM env holds it.
4. How the engine reads a healed base. CHOSEN: `utils/upstreamBase.getBase(record id, source.base)` on
   Node, falling back to `source.base`. Unverified: that `getBase` reads the value `redirectMove.store`
   writes for a json-source id. Device: memory only.
5. Throttle export for an engine record (`lib/providers/throttles.js`). CHOSEN: not wired this round;
   no engine record is live.
6. Retry-After default. Old HC uses `quotaError` (Retry-After, else 3600 s quota or 900 s rate, daily
   quota to 00:00 UTC). Engine 2 uses Retry-After else 60 s. CHOSEN: engine 2 rule; listed change.
7. `sameTitle.minScore` in the design draft has no code behind it. CHOSEN: not built; `yearSlack` 0 or 1 maps
   to `matchCastleRows` gates. Kotlin `fold` and other-name passes are left out of the engine.
8. the design draft puts HC "retry reset x3" under `media`. Code retries the player page only. CHOSEN:
   `find.retry`; `media.retry` not built.
9. the design draft `decode {secretRef, field}`. CHOSEN: `decode {secrets, into}` (a list, as HC keeps a current
   and a fallback secret); `secretRef` and `field` refused as not built.
10. `ids.waitMs` range. the design draft says 0..4000. CHOSEN: 1..4000 inside `ids.imdb`; 0 has no meaning.
11. ShowSST throws when its first source fails (`providers/showsst.js:458`). The engine rule is "one source
    failing is partial". CHOSEN: engine rule. ShowSST's bare route (`null` source) has no list value
    (askEach values are non-blank). Left for the ShowSST move.
12. `hedge` timing (`afterMs` firing before source 1 ends) is not in shared cases: instant mocks make it
    untestable. CHOSEN: each platform tests it with a fake clock in its own unit tests.
13. Node `castleYear` reads any `Date.parse` text; Kotlin reads only `YYYY-MM-DD`. CHOSEN: the engine
    uses the Kotlin rule on both sides; castletv keeps its own.
14. `records2.json` case `engine-3-skipped` must change to engine 4 (section 1). CHOSEN: change it and
    name it in the report.

## 10. Repair decisions after review (lead, 2026-12-26)

From the server review (F, N) and the app review (D). These rules bind both engines; sections 2 and 3 already include them.

- R1 (F1). With `hooks.pick`, the keys `pick.answerOk`, `pageProof.idOnPage`, `pageProof.episodeOnPage`, `fields.thumbs`, `lengthProof.pageRuntime` are refused: `<path>: not with hooks.pick`. idOnPage then never counts as proof.
- R2 (F2). With `hooks.extract`, `requests[i].extract.from: "script"` is refused: `source.requests.<i>.extract: not with hooks.extract`.
- R3 (F3). Settings that work together must run on the same side. `pageProof.sameTitle` needs `find.titleSearch`, and `find.on` must equal `pageProof.on`: else `source.pageProof.sameTitle: needs find.titleSearch on the same side`. `find.titleSearch` without `sameTitle` on that side is refused the same way (`source.find.titleSearch: needs pageProof.sameTitle on the same side`). `heal.redirectMove` needs `hosts.followMove` on a side that includes the server.
- R4 (F4, D1, D2, D3). Every followMove read follows spec 3.4: 301, 302, 303 continue as GET with no body; 307, 308 keep method and body only to the same origin; a body to another origin is refused (`EREDIRECTBODY` text of engine 2). On any origin change, Cookie, Authorization, Proxy-Authorization and every header that held a `{secret.*}` are dropped before the hop; a secret-filled header is never re-filled for a candidate origin.
- R5 (F5). `redirectMove.store` answering false clears the in-memory move at once and the title errors. With `heal.redirectMove` on (server), each title starts from `upstreamBase.getBase(id, source.base)`, so an admin undo takes effect on the next title; the in-memory move is used only when `heal.redirectMove` is off.
- R6 (F6). A move is kept (memory) or stored only when the title proved identity by id (`pick.titleId`, a `choose` on `{tmdb}`/`{imdb}`, or `idOnPage`) or by a known length at full length (spec 6, at least 0.82). Runtime unknown or shorter copy: the move serves this title only.
- R7 (F7). An abort, budget end or our own time limit never marks a host bad. Only an answer (status, not a playlist) or a network error from the host marks it.
- R8 (D7, D8). A repeat mark (bad host, cool-down) keeps the later end time; it never shortens a block.
- R9 (F8, D12). Hedge cancels every loser once a winner is taken (abort signal on Node, coroutine cancel on Kotlin). A cancelled loser makes no further request and is not partial.
- R10 (F9). `find.retry` never applies to the subtitle request, master, variant or file reads.
- R11 (F10). Engine and hook error texts carry the record label, never a site or provider name. Shared libraries take the label as a parameter; the old code server passes its own label, so its texts stay.
- R12 (N1). The `sealedPage` work proof keeps its limit and result, yields to the event loop at least every 10000 iterations, and stops with an abort error when the title's signal fires.
- R13 (N2). Script extract takes the first assignment (`=` not part of `==`, `===`, `!=`, `<=`, `>=`, `=>`), not the first mention.
- R14 (N3). The titleSearch match log line ends `by pass <n>` (n = 1-based pass number), both engines.
- R15 (D4). `find.retry` repeats the whole request from the step's own URL, redirect chain included.
- R16 (D5). No change: SPEC 2.3 defines a reset per platform (Node ECONNRESET, Kotlin IOException message holding "reset").
- R17 (D6). A relay host answer counts as throttle only on literal 429 (SPEC 2.5), not on `statuses.throttled`. It marks that host for `min(retryAfterSec, 86400)` s and stops that master.
- R18 (D9). Any not-listed status from a move candidate is an error, never not listed (extends SPEC 2.4 "404").
- R19 (D10). Relays from an answer: filter valid values first, then drop duplicates, then keep the first `max`. No cut before the filter.
- R20 (D11). A relay origin must pass the lexical public-host check used for move candidates (no IP literal, no `.lan`, `.local`, `.internal`, `.home`, `.localhost`, single-label host) on both engines, then the connect guard.
- R21 (serviceFor). A served `servers` entry may add new hosts but never takes over a host a built-in entry owns, whatever the order or pattern breadth. Built-in owners are matched first; a served pattern is used only for a host no built-in pattern matches.
- R3 text for heal: `source.heal.redirectMove: needs hosts.followMove on a side that includes the server`.
- Test note: Gradle does not see records3.json as a test input. After a fixture change run with `--no-build-cache` (and `cleanTestReleaseUnitTest`).

## 11. Changes after the freeze

Each line is in the code and in the sections above.

- Not built keys and blocks are `unknown field`; the hand-kept "not built" lists are gone. Two texts stay `not built yet` (rule 0.7).
- `media.readHeaders` is built (lead decision L7, section 2.15).
- One flow for engine 1, 2 and 3: `profileOf(source.engine)` and one title start, `resolveTitle`, on Node and Kotlin. Engine 3 starts on `source.engine >= 3` on both sides.
- Length rule: one function with a per-record setting, `lengthRule` `oneLevel` or `twoLevel` (`lib/media/masterRow.js`, `engine/parts/MasterRow.kt`). It is resolved from the record, never stored.
- One side per record (rule 0.6).
- Point hooks (`source.hooks`) are removed. Every name in `source.hooks` fails validation (`unknown hook; registered: none` on Node, `unknown hook; this app has: none` on the app). Block hooks stay (2.8). The `not with hooks.*` rules stay so the saved texts hold.
- The cool-down key is the base the title started on (after a kept move, the moved base) on both sides. The evidence name is `lengthOk` on both sides.
- A missing IMDb id gives not listed with no `why` on both sides.
- Engine 3 with no built setting on runs the engine 2 path (lead decision L4).
- The sources "always" rules apply only with a `sources` block on.
- Provider-only parts live outside the engine: Node `lib/providers/shared/` (`claimWinner`, `sideCall`, `sourceKey`, `hostTable`), Kotlin `resolve/shared/` (`ClaimWinner`, `SourceKey`).

