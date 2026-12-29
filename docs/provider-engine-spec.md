# json-source engine 2

Engine 2 is built. Node runs engine 1, 2 and 3 in one flow, `providers/types/jsonSourceFlow.js`: `profileOf(source.engine)` picks the settings, and `resolveTitle` is the one title start. Since 2026-12-29 the flow is split into parts: `jsonSourceFind.js`, `jsonSourceRead.js`, `jsonSourceOneRequest.js`, `jsonSourceTitleSteps.js`, `jsonSourceFlowShared.js`. Validation: `providers/types/json-source.js` (engine 1), `providers/types/jsonSourceRequestsCheck.js` (engine 2), `providers/types/jsonSourceBlocksCheck.js` with `jsonSourceBlocksRules.js` (engine 3 blocks). The web's own host runs the same Node code. The app runs the same flow in `android/app/src/main/java/com/chitram/app/engine/JsonSourceEngine.kt`. Both follow this file. Engine 3 blocks: [provider-engine3-spec.md](provider-engine3-spec.md). Shared test vectors: `test/fixtures/engine-shared/`. Overview: [provider-framework.md](provider-framework.md), section 10.

## 0. Rules that hold everywhere

- A record with `source.engine: 1` runs exactly as engine 1. Same rows, same errors, same logs.
- Every key in section 2 marked **v2** needs `engine: 2`. With `engine: 1` it is an error: `<path>: needs engine 2`.
- An engine that is older than `source.engine` skips that record only and logs `needs engine N`.
- No scripts, no expressions. A record can name no point hook (section 5). An engine 3 block may name a block hook from a fixed registry.
- Unknown key, unknown hook, unknown placeholder, or a value the engine would ignore: error naming the path.
- Engine 2 key names are final. Engine 3 adds capability blocks; it renames nothing (`requests` stays, it is what engine 3 calls `find.steps`).
- Capability blocks (section 10) live inside `source` and need `source.engine: 3`. At record top level they are refused: `<block>: a capability block lives inside source and needs source.engine 3`. `heal` and `languages` are record fields today and keep that meaning at top level.

## 1. Stored row (server store, admin)

```
{ id, label, group, type: 'json-source', state: 'off'|'testing'|'on', order, favourite,
  needsProxy, proxyReason, surfaces, limits, checks, hostRoutes, source,
  schemaVersion: 1 }
```

- `schemaVersion` (integer) describes the stored row layout, not the engine. Current: **1**. A row with no `schemaVersion` is 0.
- On load the server runs migrations `0 -> 1 -> ... -> current`, in order. 0 -> 1 only adds `schemaVersion: 1`.
- A row that fails a migration or `assertRunnable` is **kept** in the store, never served, and listed in admin as `broken: { id, error, schemaVersion }`. Never dropped in silence.
- A row with `schemaVersion` above the server's is treated as broken with error `newer schema N`.
- Undo re-validates the restored row. An invalid restore is refused (409 `UNDO_INVALID`) or stored as broken, never served. The undo of a delete puts the stored row back as it was, broken if it cannot run. Any other invalid undo is refused.
- A broken custom row can be deleted. The delete keeps its content and `schemaVersion` as stored.
- `hostRoutes` on custom records: host entries only, same shape and checks as shipped host entries. `source.expiry` reads these hosts.
- `limits.budgetMs` and `limits.stepTimeoutMs` are the only time limits for engine 2 (clamped 1000..30000 and 500..15000 on the app; 30000 since 2026-12-29, CastleTV 25 s as app 1.2.112). `source.budgetMs` / `source.stepTimeoutMs` are refused with engine 2; with engine 1 they are kept and clamped to the same ranges.

## 2. `source` schema

| Key | Engine | Type | Meaning |
|---|---|---|---|
| `engine` | 1 | int 1..3 | version the record needs |
| `accepts` | 1 | `{ movie: bool, tv: bool, id: 'tmdb'\|'imdb' }` | titles it serves |
| `base` | 1 | https url | `{base}` |
| `requestUrls` | 1 | `{ movie?, tv? }` templates | one GET. Not allowed together with `requests` |
| `requestHeaders` | 1 | headers | for `requestUrls` |
| `requests` | **v2** | list of 1..3 steps (2.1) | ordered requests |
| `extract` | 1 | 2.2 | how the last answer becomes JSON (`requestUrls` form only; in `requests` each step has its own) |
| `pick` | 1 | `{ item, titleId, episodes }` | 2.3 |
| `output` | 1 | `'files'\|'master'` | |
| `fields` | 1 (+v2 keys) | 2.4 | |
| `fileKind` | 1 | word | |
| `subtitles` | 1 (+v2 keys) | 2.5 | |
| `originalAudio` | 1 | up to 5 words | |
| `playbackHeaders` | 1 | headers | on every row |
| `statuses` | 1 | 2.6 | |
| `expiry` | 1 | `{ param, addSec }` | |
| `secrets` | **v2** | `{ <name>: <REF> }` up to 3 | 2.7 |
| `hooks` | 1 | `{ <point>: <name> }` | refused: no point hook is registered (section 5) |
| `budgetMs`, `stepTimeoutMs` | 1 only | number | refused with engine 2 |

### 2.1 `requests[i]` (v2)

```
{ name: 'search',                       // ^[a-z][a-zA-Z0-9]{0,19}$, unique
  method: 'GET' | 'POST',               // default GET
  url: '<template>' | { movie?, tv? },  // starts with {base}, {v.<name>} or https://
  headers: { Name: '<template>' },      // optional
  body: { type: 'json' | 'form', fields: { key: '<template>' | number | boolean } },  // POST only, required for POST
  extract: { from: 'json' } | { from: 'next-rsc', startKey } | { from: 'pattern', pattern },   // default json
  choose: { list: '<path>', where: [ { path: '<path>', equals: '<template>' } ] },          // optional, 1..3 conditions
  take: { <valueName>: '<path>' } }     // optional, up to 5; read from the chosen item, else the root
```

- Steps run in order. A step's `take` values are available to every later step, to `subtitles.request`, and to `fields.urlBase`, as `{v.<valueName>}`. Value names are unique across steps.
- The last step's root goes to `pick`.
- `choose`: the first item of `list` (array) whose every `where` holds. Compare: both sides as strings (section 3.2), trimmed, case-insensitive. No item matches: **not listed** (`why: no match in <step>`). `list` not an array: shape changed.
- `take` path missing or blank: **not listed** (`why: <step> has no <valueName>`).
- A step with no `choose` and no `take` that is not the last step is an error.
- Statuses (2.6) apply to every step. A non-200 outside them is a broken answer naming the step: `<label> <step> HTTP <n>`.
- Engine sets `Content-Type` (`application/json` or `application/x-www-form-urlencoded`). A record may not set it.
- JSON body: `{ key: value }`, strings filled raw (no URL encoding), numbers and booleans literal. Form body: keys and filled values form-encoded (3.3).

### 2.2 extract

Same as engine 1. `pattern`: group 1 must be JSON. In engine 2, `{ from: 'text' }` is not offered.

### 2.3 pick

Engine 1 meaning. v2 additions:
- Path templates: `pick.item`, `pick.episodes.*` may hold `{season}`, `{episode}`, `{tmdb}`, `{imdb}` inside a segment, e.g. `catalogue.{tmdb}.S{season}E{episode}`. The filled value must not contain `.`; else not listed.
- `pick.titleId` is compared with `ids[accepts.id]` (string compare, 3.2).

### 2.4 fields

`files` keys: `list, url, quality, language, codec, kind, mode` (v1) + **v2** `each, parent, languageValue, urlBase`.
`master` keys: `url` (v1, one master) or **v2** `list, url, language, label, urlBase` (several masters).

- `each` (path): every item of `list` holds an inner list at `each`. One link per inner item. Field paths are read from the inner item.
- `parent` (`{ language?, quality?, codec?, mode? }` -> path): read from the outer item. The inner item's own value wins when present and not blank.
- `languageValue` (string): a fixed language for every link whose language is blank. Must be a known language name or code (canonicalised). It never overrides a stated language and never applies to `originalAudio` links.
- `urlBase`: `'answer'` (the final URL of the last request, after redirects) or a template that starts with `{base}`, `{v.<name>}` or `https://` (e.g. `{base}/files/`, `https://{v.host}/files/`, `{v.dir}/`; a `{v.*}` that starts the template is filled raw, 3.3). Relative links resolve against it (3.4). Without `urlBase` a relative link is not a link.
- Several masters (`output: master` with `list`): each item gives one master link `{ url, language, label }`. De-duplicated by URL, then at most 8, cut as files are (next line).
- `master` also takes `language` and `languageValue`.
- Caps: files 40, masters 8. A cut keeps Telugu first, then one per language, then the rest, by the stated language; the kept links stay in answer order. It is logged (`<n> files|masters, kept <max>: ...`). Files: engine 1 and 2. Masters: engine 2.

### 2.5 subtitles

v1 keys + **v2** `request`, `urlBase`.
- `request`: one step (2.1 shape without `name`, `choose`, `take`), run after `pick` succeeds. Its root is where `subtitles.list` is read. Placeholders: built-ins and `{v.*}`.
- Failure of the subtitle request (any status, timeout, bad JSON) keeps every row, with no subtitles from it, and logs `<tag> subtitles failed: <reason>`. It never counts against the server.
- Subtitles found in the main answer and in the request are both kept, main first, de-duplicated by URL. Node and the app join the two lists the same way (2026-12-29).

### 2.6 statuses (v2 rules; v1 records keep their stored values)

- `notListed` subset of `[404, 410]`. Default `[404]`.
- `throttled` subset of `[429, 503]`. Default `[429]`.
- `expired` subset of 400..499, disjoint from the other two. Default `[]`.
- A link or file list that is present but unusable (not a list, or no usable link): **shape changed**, engine 1 and 2. Only a missing or empty list is not listed.

### 2.7 secrets (v2)

- `secrets: { aesKey: '<ID>_KEY' }`. REF matches `^[A-Z][A-Z0-9_]{2,39}$`. The server reads env `PROVIDER_SECRET_<REF>`.
- Naming rule: a record names only its own secrets. A REF is the record id in capitals, or that followed by `_` and more (`newsite`: `NEWSITE`, `NEWSITE_KEY`, `NEWSITE_API_TOKEN`). Else refused at save and at run (`source.secrets.<name>: a record names only its own secrets: <ID> or <ID>_<WORD>, like <ID>_KEY`). The admin test child gets `PROVIDER_SECRET_<REF>` only for REFs its record owns. A record whose id starts with a digit cannot name a secret (the REF must start with a letter).
- A secret value under 8 characters is refused where it is used: broken answer `<label> secret <name>: env PROVIDER_SECRET_<REF> is under 8 characters; refused` (code `SHORT_SECRET`, before any request). The variable is named, never the value. Such a value is never scrubbed, so it cannot damage normal text.
- Use: `{secret.<name>}` in request `url`, `headers`, `body`, and `ctx.secret(name)` in hooks.
- A record with `secrets` is server-only: never in client documents, never `resolveOn: device`. Admin tests are scrubbed of it.
- Missing env at run time: broken answer `missing secret <name>` (counts against the server).
- A step that fills a secret (url, header or body), or whose request holds one of the record's secret values in any form below, is sent only to an origin the record lists (scheme, host and port): the origin of `base`, an origin written as `https://<host>[:port]` in a request url (`requestUrls`, `requests[i].url`, `subtitles.request.url`), or a `hostRoutes` host (https, port 443). Else a broken answer `<label> <step>: a secret is never sent to <host[:port]>, a host the record does not list` (code `ESECRETHOST`), before any request. A host filled from `{v.*}` comes from an answer and is listed only if one of these names it. A hook's `ctx.request` that carries a secret value follows the same rule (step name `hook request`; reported as a hook crash).
- No public output holds a secret. At save: `fields.urlBase: 'answer'` is refused when the last find request's url (`requests[last].url` or `requestUrls`) has `{secret.*}`; `subtitles.urlBase: 'answer'` is refused when that url or `subtitles.request.url` has one (`not 'answer' when the request it resolves against has a secret in its address`). At run time (only for a record with secrets): a link or subtitle that holds a secret value in any form below is dropped before any read; after the rows are built, a subtitle and then a row (url, headers, title, audio names, labels) that holds one is dropped. Never published scrubbed: a scrubbed link cannot play. Each drop is counted (drop account reasons `secret`, `secret-subtitle`) and named: `<label>: <n> row(s) and <m> subtitle(s) dropped: each held a secret, and a link with a secret is never published`. With no row left that is the title's broken answer (code `ESECRETROW`); else the partial error (`upstreamError`).
- Forms, for the scrub and the checks above: raw; encodeURIComponent (upper and lower hex), encodeURI, form encoding; the WHATWG URL parser's normalised query, path and fragment forms of each; each URL form encoded again (double encoding); JSON string, with `\uXXXX` (either case) and `\/` escapes; header form (non-ASCII percent-encoded); base64 and base64url; and any base64 run of 12 or more characters that decodes to text holding the value (Basic `user:secret`).
- Owner rule: a text is scrubbed with the secrets of the server that produced it only: its env `PROVIDER_SECRET_<REF>` values for the REFs it names, and the engine's own deps values. Registry, the stream API, admin test text and stored test rows pass the server; a text with no known server is scrubbed with every env value. A redirect's dropped headers (3.4) still use every known value.

## 3. Value conversions (Node and Kotlin must agree; shared vectors in `test/fixtures/engine-shared/`)

### 3.1 Paths
- Dotted segments, `^[A-Za-z0-9_$-]{1,40}$`, up to 8. `__proto__`, `prototype`, `constructor` refused.
- On an object: own key only. On an array: only `^\d+$` (index); any other segment, including `length`, gives missing.
- `''` = the value itself. A path through a missing value gives missing. No wildcards.

### 3.2 Strings and numbers
- JSON string: as is. JSON integer (or a double with no fraction, magnitude < 2^53): decimal, no `.0`, no exponent. Other doubles: shortest round-trip (JS `String(n)`). `true`/`false` as words. null/missing = blank.
- Blank = missing, null, or a string that is empty after trim.
- Season and episode compare: both sides trimmed, decimal digits only (`^\d+$`), compared as integers. Anything else does not match.
- Quality: first match of `\b(2160|1440|1080|720|480|360)p\b` (case-insensitive) on the string form. Engine 2 also accepts the bare string form equal to one of those numbers. Else `Auto`.

### 3.3 Templates
- `{name}` tokens; no nesting; unknown name is a load error.
- Built-ins: `{base}` (as written, trailing `/` cut), `{tmdb}`, `{imdb}`, `{season}`, `{episode}`, `{timestamp}` (Unix seconds, floor), **v2** `{title}`, `{year}`, `{v.<name>}`, `{secret.<name>}`.
- `{title}`: TMDB English `title` (film) or `name` (series). `{year}`: first 4 characters of `release_date` / `first_air_date`. Blank: the template fails (`TEMPLATE_VALUE`) and the title is not listed (`why: no title|year`).
- Encoding in a URL: UTF-8 percent-encoding of everything except `A-Z a-z 0-9 - _ . ! ~ * ' ( )`; space is `%20` (JS `encodeURIComponent`). `{base}` is not encoded. A `{v.<name>}` at the very start of an address template is not encoded either: it is an address the answer gave.
- In JSON bodies: raw text. In headers: raw ASCII, non-ASCII runs percent-encoded as UTF-8 (section 9, header values). Form bodies: `application/x-www-form-urlencoded` with space as `+` (WHATWG `URLSearchParams`).
- A filled header value with CR or LF is a broken answer.

### 3.4 Addresses
- WHATWG URL rules. Absolute `https:` links stay **as written** (engine 1 behaviour). Others resolve against `urlBase`: `//host/p` takes `https:`; `/p` root; `p`, `./p`, `../p` against the base directory; query kept; fragment kept.
- Result must be `https:`, with no user or password. Else the link is unusable.
- Every request and media read passes the address guard (https only, public addresses only, every redirect hop checked). An address filled from `{v.*}` gets the same checks. Public (Node `lib/net/addressGuard.js` isPublicAddress and Kotlin `JsonSourceEngine.publicAddress` alike): IPv4 outside 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4; IPv6 in 2000::/3 outside 2001::/23, 2001:db8::/32, 2002::/16 (6to4), 3fff::/20; an IPv4-mapped or NAT64 (64:ff9b::/96) address is judged by the IPv4 address inside.
- A redirect to another origin (scheme, host or port): Authorization, Proxy-Authorization, Cookie and any header whose name matches `/key|token|secret|passw|session|signature|auth|cookie|bearer|credential/i` (server: also any header holding a known secret value) are dropped; a 307 or 308 that would resend a body is refused with `refused: a <code> redirect to another origin (<host>) would resend the request body`. 301, 302 and 303 after a POST become a GET with no body. Node and Kotlin alike.

### 3.5 Base64 (for hooks and fixtures)
- Standard and URL-safe alphabets, padding optional, ASCII whitespace ignored. Any other character: decode error = shape changed.

### 3.6 Patterns
- JS-compatible subset, flag `i`, group 1. Validator refuses: non-ASCII characters, lookbehind `(?<=` `(?<!`, `\p{`, possessive and atomic forms, backreferences, and anything `patternCheck` calls slow. Case folding is ASCII only on both sides.

### 3.7 Languages
- `canonicalLanguage` / `knownLanguage` from `utils/streamSchema.js` are the reference. Kotlin keeps a table generated from it; vectors in the shared fixtures.

## 4. The flow (engine 2)

1. Gate: `accepts`, season and episode present for a series.
2. Ids: tmdb; imdb when `accepts.id: imdb` or any template uses `{imdb}`; title and year only when a template uses them. A missing one: not listed with a reason.
3. Find: `requests` in order (or the v1 `requestUrls` single GET).
4. Per step: request -> statuses -> `extract` -> `choose` -> `take`.
5. `pick` on the last root -> `{ kind: 'files'|'master', links, subtitles }` or not listed.
6. Proof (section 6).
7. Subtitle request, if any.
8. Label the whole list of links (`originalAudio`, the language field).
9. Read: files: one head read of the best link (Telugu first, then height), mp4 check, runtime check, later tag probe (as v1). Masters: read every master (in parallel, within the budget). A master that fails is dropped and named in the log (`<tag> master <i> failed: <reason>`); rows of the others are kept. All fail: the first failure is the error. Runtime check on the first Telugu master, else the first master. The length rule is in section 6.
10. Rows: one row per file; one row per master (`rowFromMaster`). A master with its own audio `LANGUAGE` tags keeps them. A master with none takes the link's stated language (`fields.language`, else `languageValue`), canonicalised; else stays unknown. Nothing is removed.
11. Expired (status in `expired`) on a master: one fresh find, as v1.

Failures: not listed (no count) / throttled (no count, `throttleScope: provider`) / broken, shape changed, timeout, missing secret, hook crash (counts). Partial (some masters or the subtitle request failed): rows kept, failed part named.

## 5. Hooks

Point hooks are removed. None ever shipped. Node and the app keep the six point names (`buildRequest`, `find`, `decode`, `extract`, `pick`, `label`) only for the error text:

- An unknown point: `source.hooks.<point>: unknown hook point; points: buildRequest, find, decode, extract, pick, label`.
- A known point: `source.hooks.<point>: unknown hook; registered: none` (app: `unknown hook; this app has: none`).
- The flow calls no point hook. `hooks.describe()` returns `{}`, so the admin hook lists are empty.
- The `not with hooks.find`, `not with hooks.pick` and `not with hooks.extract` rules stay, so their saved texts hold.

Block hooks remain. An engine 3 block names one: today only `decode.hook`. Node registry `jsonSourceHooks.getBlock('decode', name)`: `sealedPage`, `decrypt.aesGcm`, `decrypt.aesCbc`, and the step part hook `decrypt.aesCbcSessionKey`. The app has the same four (`engine/hooks/DecodeHooks.kt`). Contract: [provider-engine3-spec.md](provider-engine3-spec.md), section 2.8.

`ctx` for a block hook = `{ source, title: { type, season, episode, tmdbId }, ids: { tmdb, imdb, title, year }, values (taken v.*), now, label, request, secret, runPattern }` plus `deadline`, `signal`, `maxIterations`, `secretNames`.
- `ctx.request({ method, url, headers, body })` -> `{ status, text, url }`. The engine applies https, address guard, the step timeout, the budget, 1 MB text cap, statuses for throttle. At most 6 calls per title. Hooks never open connections.
- A hook's answer is data. The engine checks it; a bad answer is shape changed. A hook throwing counts against the server and the hook name is logged.
- A hook cannot remove a proof check.
- Hook names say what the hook does (`decrypt.aesCbc`, `decrypt.module`, `sealedPage`, `computeProof`, `findKey`), never which site uses it. The registry refuses a name that holds a record id (shipped or retired, 4 characters or more, case and `.`/`-` ignored), a name that ends like a host (`.com`, `.net`, `.io` and similar), and a name outside 1 to 40 of `A-Z a-z 0-9 . -` starting with a letter. Node `jsonSourceHooks.nameProblem`, app `SourceSpec.hookNameProblem`; shared cases `test/fixtures/engine-shared/hooknames.json`.

## 6. Proof (identity)

- Film: needs `pick.titleId`, or a `choose.where` comparing with `{tmdb}` or `{imdb}`, or `checks.runtime` not false. A record with none is refused at validation.
- Series: needs `pick.titleId` or a `choose.where` comparing with `{tmdb}` or `{imdb}`. Runtime is never checked for a series.
- `{title}` / `{year}` matches are not proof.
- The test result reports `proof: 'id' | 'runtime' | 'none'` per title.
- Length rule (engine 2, films, when `checks.runtime` is on and TMDB has a runtime): two levels, as the app's resolvers and players.
  - At least 0.82 of the runtime: full length.
  - 0.6 to 0.82 (and at least 40 min, or 0.6 x runtime for a film under 40 min): a shorter copy. Rows are kept. The measured row carries `durationSec` (0.1 s). The answer's `sameNameFilm` and `lengthSuspect` (server `lib/media/filmIdentity.js`) and the players' strict rule then decide. The engine never drops it.
  - Below that: wrong film. Every row is a `policy` drop (`runtime`).
  - Length unknown: rows kept, no mark.
  - The rule is one function with a per-record setting, `lengthRule` (`lib/media/masterRow.js` `lengthVerdict`, `lengthRuleOf`; app `engine/parts/MasterRow.kt`): `twoLevel` for engine 2 and 3, `oneLevel` for engine 1, catalogue-hls, linked and embed-hls. It is resolved from the record, never stored.
  - Engine 1 keeps one level (0.82). Engine 2 and 3 keep and mark. The old code resolvers on the server and the app are gone (2026-12-29); NetMirror, Mapple and VaPlayer keep their own rules.

## 7. Admin contract (server <-> web form)

- `GET /providers` adds `jsonSource: { engine: 2, maxEngine: 3, hooks: {}, placeholders: [...] }` (`engine` is the form default, `maxEngine` the server's `ENGINE_VERSION`) and `broken: [ { id, error, schemaVersion, provider } ]`. `provider` is the admin row of that id, for undo, delete and history. A broken record is listed only in `broken`, never in `providers`.
- Create, edit, test, enable, disable, delete, undo: the same routes as every other type.
- `POST /providers/test` and `/providers/:id/test` with no title run the film test (default RRR 579974) and, when `accepts.tv`, a series test (default from the record test defaults). Answer: `{ test: { passed, film: <result>, series: <result>|null } }`. Each result: `{ passed, videoBytes, languages, qualities, proof, steps, title, advice }`.
- Turning on (`state: 'on'`) needs a fresh pass (24 h, this exact content) of the film test and, when `accepts.tv`, the series test, each having read real video bytes (master, variant, segment). Else 409 `TEST_REQUIRED` naming the missing part.
- json-source create in admin opens with engine 2.

## 8. What engine 2 does not do (engine 3)

Engine 2 has no capability blocks. Engine 3 adds the built blocks (section 10) and the step parts in `providers/types/steps/` (`session`, `throttle`, phased sources, late rows and more; [provider-architecture.md](provider-architecture.md), section 3). Not built in any engine: `rowKey`, racing sources. Shapes 5 (iframe embeds of other servers) and 8 (raced mirrors, inline playlist) stay "cannot" as first written; the inline playlist has a helper now (`providers/types/jsonSourceInline.js`).

## 9. Details both engines follow

Client document:
- `GET /api/resolve-config` `providers[]` entries carry `type` and `source` (a copy) for `type: json-source` with `resolveOn` `device` or `both`, and no `secrets`. Built in `lib/providers/clientDoc.js` publicRecord. Server records carry neither.
- `source.engine` is the version field.

Values:
- Base64 per 3.5: whitespace is ignored; padding is optional, and when present it must make the length a multiple of 4.
- Integers: a JSON integer below 2^53 (1.0, 1e3 and -0 count), or a string `^-?[0-9]{1,15}$`.
- No engine 2 key uses dates. `date()` exists for hooks and fixtures only.
- Patterns: ASCII, flag `i`, no lookbehind, back-references, inline flags, `\p`, atomic or possessive forms; at most 300 characters; no nested quantifiers.
- Node exports these from `lib/providers/valueGrammar.js`: `str, seasonMatch, quality(v, engine), int, base64(input, mode), date, httpsUrl, patternError, patternValid`.
- Engine 1 records keep the engine 1 path reader (`length` on an array returns it). The 3.1 "missing" rule is engine 2. The app runs no engine 1 records from the server.

Engine behaviour:
- Masters take `fields.language` and `languageValue`.
- Engine 1 records keep the per-link `label`.
- Rows carry `rows.proof`.
- Engine 2: an answer with no id under `pick.titleId` falls back to the runtime check for a film. A series is not listed (`why: no id to prove the title`). Engine 1 keeps "a missing id passes".

Rows and requests:
- Untagged master audio name: the master's `fields.label` value, else the language name.
- JSON body: `JSON.stringify` of the fields in record order, no spaces. A filled template stays a string, even when it looks like a number.
- Form body: numbers and booleans as their JSON text (`hd=true`, `n=2`).
- Header values: after filling, each run of non-ASCII characters is percent-encoded as UTF-8 (`encodeURIComponent` of that run); ASCII is sent as is. Node cannot send characters above U+00FF and OkHttp refuses non-ASCII, so raw is not an option. Example: `X-Title: Caf%C3%A9 Society & Co`.
- A blank language with `languageValue` gives the canonical name as the audio name. A stated code is kept as written.
- `parent`: an inner value that is blank after trim is blank, so the parent value or `languageValue` fills it.
- `choose` takes the first item that matches, not the only one.
- Quality: the bare form must equal the number exactly (`" 720 "` is `Auto`).
- Master reads have no fixed order. The app may read them in order.
- The subtitle request runs before the master reads.
- A device app skips a record with `secrets` and logs `<id>: server only (secrets)`. `resolveOn` `device` or `both` with `secrets` is refused at save.
- A template needs `{title}` or `{year}` and TMDB has none: not listed, no request sent, no count.

## 10. Engine 3 capability flow

Engine 3 runs the general flow in [provider-framework.md](provider-framework.md), section 11. The contract as built is [provider-engine3-spec.md](provider-engine3-spec.md). A record turns a capability on by writing its block inside `source`, with `source.engine: 3`.

Built keys (Node `jsonSourceBlocksRules.BUILT`, app `Capabilities.KEYS`). Each block also takes `on`: `server`, `device` or `both`; every block that sets `on` must set the same value. Step parts (`providers/types/steps/1asks.js` to `4rows.js`, app `StepParts.kt`) own more keys of their own; each part lists them in `owns`.

| Block | Built keys |
|---|---|
| `gate` | `coolDown`, `throttle`, `episodeRequired` |
| `ids` | `imdb` {required, optional, fallback, waitMs}, `absoluteEpisode` |
| `hosts` | `followMove` {}, `relays` {from, max} or {list}, `badHostMs`, `timeoutMarksBad`, `walk` {list} (the find steps on each host in turn; VidBolt uses it) |
| `find` | `retry` {on, times, delayMs}, `titleSearch` {step, list, title, year, spellings {withYear}}, `catalogueLink`, `cacheMs` |
| `decode` | `hook`, `into`, `secrets`, `maxIterations`, `field`, `body`, `keyPart` |
| `pageProof` | `idOnPage`, `episodeOnPage`, `sameTitle` {yearSlack}, `idInAddress`, `mismatch`, `otherEpisodeInPath`, `listedMarker`, `idCrossCheck`, `seasonName` |
| `sources` | `mode` (`all`, `inTurn`, `hedge`, or a step part's mode such as `phased`), `afterMs`, `askEach`, `firstErrorStops`, `failedError`, `partialOn`, `noRowsError` |
| `lengthProof` | `pageRuntime`, `perSource`, `rule`, `onDevice`, `waitInBudget`, `seriesRuntime`, `wrongFilm`, `fromAnswerOnly` |
| `heal` | `redirectMove` {}, `fields`, `startHost` |
| `media` | `readHeaders`, `retry`, `mediaPlaylistRow`, `timeoutMs`, `noRead` |
| `languages` | `stated`, `trackName`, `statedText`, `aliases`, `oneClaimWins` |
| `verify` | `firstSegment` |
| `finish` | `fileLanguages`, `subtitles` |
| `delegate` | `url`, `handTo`, `directoryOf`, `directoryPlayer` |
| `late` | `lastGood` |
| inside engine 2 keys | `pick.answerOk`, `pick.dropWhen`, `pick.notHereWhen`, `pick.answerHasOne`, `fields.thumbs` {vtt, sprite}, `requests[i].extract` {from: `script`, names} |

Not built: every other key of a built block, unless a step part owns it. Each is refused as `<path>: unknown field`. Two texts stay `not built yet` because saved cases check them: `source.find.mode`, and `source.sources.mode` `race` (or `phased` with no step part that runs it). There is no `lengthProof.runtime` key: record `checks.runtime` is the switch.

`languages.oneClaimWins.evidence.lateHeaderMs` (step part C): the app reads a file header on past `timeoutMs` to this time and re-plans the rows it gave (`PhasedRun.replanLate`). The server checks the key but has no late-header pass: a gap.

Rules that hold whatever a record writes:

| Step | Always |
|---|---|
| `hosts` | The address guard on every hop |
| `find` | Secrets go only to listed origins |
| `decode` | 1 MB cap |
| `pick` | The cut of files (40) and masters (8) keeps Telugu first, then one per language, and is logged |
| `sources` | With a `sources` block on: one source failing is partial, and named |
| `lengthProof` | Two levels on Node and the app (`lengthRule: twoLevel`): under 0.6 or 40 min is wrong film, dropped; 0.6 to 0.82 is a shorter copy, kept with `durationSec` |

The design also names "always" rules for `media` (a row keeps the headers that worked), `languages`, `verify`, `finish`, `late`, `delegate` and `throttle` ([provider-framework.md](provider-framework.md), section 11). Those blocks are built now (table above). This file does not check each design rule against the code.
