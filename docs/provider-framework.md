# Provider framework

Status: DRAFT 2, 2026-12-26, revised after four reviews. Extends `provider-architecture.md`.
Evidence is static reading of our code and of the projects in section 9.

## In short

- One engine runs every server. NetMirror stays separate.
- A server is a record: addresses, field names, limits and checks.
- A server that differs names a hook. A hook is a small shared function in this repo.
- A new server that fits needs a record only: no code, no deploy, no app release.
- A new trick needs one new hook. Every later server can use it.

## 1. Parts

```
record  ->  engine  ->  rows  ->  ranking, cache, route (unchanged)
              |
           hooks (by name)
```

| Part | Holds | Changed by |
|---|---|---|
| Record | One server's data | Admin form, or `records.json` |
| Engine | The flow, safety, checks, row shape | Code review |
| Hook | One difference: data in, data out | Code review |
| Finder | Gets a link for a title | A record |
| Host reader | Turns a host's link into rows | A record. Any finder can use it |

## 2. The flow

| Step | Owner | Hook point |
|---|---|---|
| 1. Gate: on or off, accepted titles, cool-down | engine | |
| 2. Ids: TMDB, IMDb, title, year | engine | |
| 3. Host: first live address | record | |
| 4. Session: token, cookie, proof of work | hook | `session` |
| 5. Find: up to 3 requests in order, each can use the last answer | record | `buildRequest`, `find` |
| 6. Decode, extract and pick the links | record | `decode`, `extract`, `pick` |
| 7. Prove it is the right title | engine | `prove` |
| 8. Read every source: all, in turn, or racing | record | |
| 9. Read master or file, build rows | engine | |
| 10. Label the whole list | engine | `label` |
| 11. Check runtime, first segment, dead media | engine | |
| 12. Finish: file languages, subtitles, duplicates, status | engine | `rowKey` |
| 13. Late rows: add to the saved answer, clear "partial" | engine | |

- A hook never opens a connection. It calls `ctx.request()`, and the engine applies address, time and size limits.
- `find` replaces step 5 for a long chain, such as title search. Existing search code moves into it unchanged.
- `label` sees all files of the title, because some Telugu rules compare them.
- A server can run another server by name (`delegate`). A fault goes to the server that failed.
- A hook cannot turn off a title check or invent a language.

**Engine versions**

| Version | Has | Covers |
|---|---|---|
| 1 | One GET, one JSON answer, flat mp4 list or one master | Atlantic, Silverline |
| 2 | 3 requests, POST, title and year, every master, nested lists, subtitle address, relative links, `ctx.request()`, `find`, whole-list `label` | Most common site types |
| 3 | `session`, `prove`, `rowKey`, racing sources, late rows, `delegate`, heal | The servers we have |

On paper, version 1 covers 2 of 12 site types. Version 2 is measured against the same 12.

## 3. What the engine must never lose

- Every audio language, including "unknown" and "still checking".
- Every subtitle, quality and playback header.
- Rows that arrive late, such as a Telugu row found after the first answer.
- The name of the server that really failed.
- A row that is only weak stays and ranks low. A row that is proven wrong is dropped with a reason.
- Today's log lines that alerts read, and today's env switches.

## 4. Record rules

- `engine` states the version a record needs. An older server or app skips that record only and logs it.
- A new key always raises the engine version.
- Saved records carry a schema version. The server upgrades old ones on load. A record it cannot read shows in admin and is never dropped in silence.
- `accepts` states films, series and the id type. The engine makes no call it cannot use.
- An unknown key, step or hook is an error that names the field. So is a value the engine would ignore.
- Every film needs a proof: an id on the page, or the runtime check.
- `notListed` accepts 404 and 410 only, so a record cannot hide a blocked site.
- No scripts or expressions, because Node and Kotlin must agree exactly.
- Decode keys that apps already receive stay served. New secrets use `secretRef`, on the server only.
- `needsProxy` stays manual. Default is direct.

## 5. Failure rules

| Answer | Counts against the server |
|---|---|
| Title not listed | No |
| Throttled | No. Only the refused part waits: whole server, one sub-server, or one host |
| Partial | Rows are kept. The part that failed is named |
| Blocked, broken, wrong key, timeout | Yes. Each repeat waits longer, up to a limit |
| A hook crashes | Yes, for servers that use it. Admin shows it |

Heal modes, set in the record: `host`, `key`, `path`, `redirect-move`, `catalogue`.

## 6. Admin

1. Create from a type. Real form fields, and hooks from a list. Nobody types code or raw JSON.
2. Validate, then test one film and one series. The test shows languages and proof.
3. Save. The server starts off.
4. Turn on after a real play passes.
5. Edit, turn off, delete and undo. History keeps every change.

Admin creates this type with engine 2.

## 7. Server and app

- Records with `resolveOn: server` work in installed apps from 1.2.108. A record needs a `group`, or the app shows its id.
- Older apps show the id of a new server. Rows should carry the label to fix that.
- An id never changes. A deleted server stays in a `retired` list, served as off. Otherwise 1.2.108 keeps using its built-in copy.
- 1.2.108 finds 11 servers with its own code. A moved server keeps its old settings section served.
- Records with `resolveOn: device` or `both` run in the Kotlin engine (`android/app/src/main/java/com/chitram/app/engine/`).
- Node and Kotlin share one set of saved answers and expected rows. Known differences to settle first: base64, dates, numbers, addresses, patterns.
- Rows the app finds itself must also follow the admin order.

## 8. Moving the servers

One server at a time. Existing decode, search and match code moves into hooks unchanged.

| Order | Server | Needs first |
|---|---|---|
| 1 | Atlantic, Silverline | Engine 1 |
| 2 | VidOut | Engine 2, extra folders |
| 3 | VidRock | All sources, retry, key heal, file languages |
| 4 | ShowsST, VidRift | Racing sources, learned order, page fetch that VidRift accepts |
| 5 | OneTouchTV, CastleTV | `find`, `prove`, whole-list `label`. CastleTV: `session`, `rowKey` |
| 6 | HubCloud | Relays, bad-host list, host move after proof |
| 7 | VidBolt | Late rows, sub-server cool-down, rows through our own route |
| 8 | GDMirror, Cineverse | `delegate`. After VidRift and VidBolt, because they run them |
| 9 | Mapple, VaPlayer | Kotlin engine with late rows and repair |

A server moves when all of these pass:
1. The new rows equal the old rows on saved answers.
2. It plays on VM, web and app routes.
3. The old path can be turned back on with a setting.
4. It has run live for 7 days without more failures. Then the old code is deleted.

A server that needs more hook code than it saves stays as it is, behind the same contract.

About 1,660 of 5,600 server lines in the nine code servers are repeated work that moves to shared code.
That is a count from reading.

These parts stay outside the flow:
- CastleTV's place in the server order, and its language help to VidRock.
- ShowsST's playlist, which our server must serve.
- OneTouchTV's copy in the browser. It joins the shared tests.

## 9. What we took from other projects

| Project | Copy | Avoid |
|---|---|---|
| Prowlarr, Jackett | Definitions, fixed steps, named filters, tests on saved answers | Scripts in definitions, unknown filters that only log |
| CloudStream, Aniyomi, movie-web | Finder and host reader kept apart | Guessing a host by similar name, no language on a stream |
| Stremio | Accepted ids and types stated up front | Settings inside the address |
| Jellyfin | Version gate, separate "malfunctioned" state | Code loaded while running |

Prowlarr runs 589 sites from definitions, and about 63 more need code. Expect some servers to need a hook.
Ideas only: several of these projects are GPL, so no code is copied.

## 10. Engine 2 record

Engine 2 is built. Full rules: [provider-engine-spec.md](provider-engine-spec.md).

A record with `source.engine: 2` runs in `providers/types/jsonSource2.js`. A record with `engine: 1` runs the engine 1 code, unchanged. An engine 2 key in an engine 1 record fails with `<path>: needs engine 2`.

| Part | What it states |
|---|---|
| `requests` | 1 to 3 steps, in order. Each: `name`, `method` (GET or POST), `url`, `headers`, `body` (json or form, POST only), `extract`, `choose`, `take`. Not with `requestUrls` |
| `choose` | The first item of a list where every condition holds. Text compare, trimmed, case ignored. No match: not listed |
| `take` | Values from the chosen item, used later as `{v.<name>}` |
| Placeholders | `{base}` `{tmdb}` `{imdb}` `{season}` `{episode}` `{timestamp}` `{title}` `{year}` `{v.<name>}` `{secret.<name>}`. Filled in addresses, headers and bodies |
| `pick` paths | May hold `{season}` `{episode}` `{tmdb}` `{imdb}` inside a name, like `catalogue.{tmdb}.S{season}E{episode}` |
| `fields` | Files: `each` (inner list), `parent`, `languageValue`, `urlBase`. Masters: `list`, `language`, `label`, `urlBase`: up to 8 masters, each with its own language, cut as files are |
| `subtitles.request` | One more request for subtitles. Its failure keeps every row |
| `secrets` | Up to 3 names, each an env reference `PROVIDER_SECRET_<REF>`. Server only |
| `hooks` | `buildRequest`, `find`, `decode`, `extract`, `pick`, `label` (whole list). `ctx.request` allows 6 calls per title |
| `statuses` | `notListed` only 404 and 410. `throttled` only 429 and 503. `expired` 400 to 499, apart from both |
| Time limits | `limits.budgetMs` and `limits.stepTimeoutMs` only. `source.budgetMs` is refused |

Rules the record cannot change:
- Proof. A film needs `pick.titleId`, a `choose` on `{tmdb}` or `{imdb}`, or the runtime check. A series needs one of the first two. A title match is not proof. Rows carry `proof`.
- Links there but none usable is "answer shape changed". Only no links is "not listed".
- Files up to 40, masters up to 8. A cut keeps Telugu first, then one per language, and logs it.
- Length, films: under 0.6 of the TMDB runtime (or 40 min) is the wrong film. 0.6 to 0.82 is a shorter copy: kept, marked with `durationSec`, never dropped by the engine.
- Capability blocks live inside `source` (engine 3). At record top level they are refused.
- Hook names say what the hook does, never a site.
- A master with its own audio tags keeps them. An untagged master takes the stated language.
- Patterns: ASCII, no lookbehind, no back-references, no `\p{`, no inline flags.

Measured on 12 site shapes with made-up answers: 10 run from a record (2 with a registered hook), 2 need engine 3. Engine 1 ran 2.

## 11. Engine 3: one flow, opt-in capabilities

Engine 3 is built on Node and in the app. No shipped record uses it yet. The contract as built is [provider-engine3-spec.md](provider-engine3-spec.md). A record turns a capability on by writing its block inside `source`, with `source.engine: 3`. No block, no capability; an engine 3 record with no built setting on runs exactly as engine 2. Every capability is named for what it does; no capability, hook, route or table takes a site name. The "always" column cannot be turned off (also in [provider-engine-spec.md](provider-engine-spec.md), section 10). Byte transforms (decrypt, sealed page, work proof) stay code hooks, named by method.

A block holds settings only: names, numbers, paths, patterns, templates. Every block also takes `on: server | device | both` (default `both`), because the server and the app differ today for some servers. One side per record: every block that sets `on` must set the same value.

The table is the design. Only the keys in the "Built" column run. Every other block or key is refused as `unknown field`, except `find.mode` and `sources.mode` `race` or `phased` (`not built yet`). For a block that is not built, its "always" rules are the design, not engine rules.

Engine 3 also adds keys inside engine 2 keys: `pick.answerOk`, `fields.thumbs` and `requests[i].extract` `{ from: "script", names }`.

| # | Capability | Built | Settings in the design (opt-in) | Always, cannot be turned off | Failure rule |
|---|---|---|---|---|---|
| 1 | `gate` | `coolDown` | `accepts`, `episodeRequired` (default true), `coolDown` | | skip = not listed, no count |
| 2 | `ids` | `imdb` {required or optional + fallback, waitMs} | `imdb`, `titleYear`, `otherNames`, `absoluteEpisode`; each `required` or `optional` with `fallback` template; `waitMs` 0..4000 | | missing required id = not listed; optional uses the fallback |
| 3 | `hosts` | `followMove`, `relays`, `badHostMs` | `list` (16), `pairs`, `walk`, `followMove` {sameNamePattern}, `relays` (4), `badHostMs`, `rediscover` | address guard on every hop | all dead = broken, counts |
| 4 | `session` | not built | `steps` (1..2 with `take`), `cookies`, `ttlSec` 60..21600, `shareInFlight`, `perMediaHost`, `proofHook` | | refused = broken; 429 = throttled |
| 5 | `find` | `retry` {on reset, times, delayMs}, `titleSearch` | mode `address` / `steps` (1..4) / `titleSearch` {spellings, otherNames, seasonWord} / `catalogueLink` {site, serverPattern, learnKey} / `catalogueFile` {extraFolders}; `perItem` (one request per list item, 24 max); `seasonAsItem` | secrets only to listed origins | no match = not listed; bad shape = shape changed |
| 6 | `decode` | `hook`, `into`, `secrets`, `maxIterations` | `hook` (a code hook named by method), `secretRef`, `field` | 1 MB cap | hook crash counts |
| 7 | `pick` | `answerOk` | engine 2 `pick`, `fields`; `notHereWhen`, `retryWhen`, `dropWhen`, `dropCodecs`; `sourceKey` {pattern, unwrapQuery, fallback host+path} | cut of files (40) and masters (8 in engine 2) keeps Telugu first, then one per language, logged | usable links none = shape changed |
| 8 | `pageProof` | `idOnPage`, `episodeOnPage`, `sameTitle` {yearSlack} | `idOnPage`, `idCrossCheck`, `sameTitle` {minScore, yearSlack}, `tieBreak`, `listedMarker`, `seasonName` | | proven wrong = drop with reason |
| 9 | `sources` | `mode` all / inTurn / hedge, `afterMs`, `askEach` {as, list, fromStep} | `mode` all / inTurn / hedge {afterMs} / race {betterWaitMs, maxMs} / phased {stepMs, reserveMs}; `askEach` {listPath or list, plain, max 16}; `learnOrder`; `sourceCoolDown` | one source failing = partial, named | |
| 10 | `media` | `readHeaders` | `retry` {on, times}, `initCodecProbe`, `fingerprintDedupe`, `route` mpdToHls / inlinePlaylist / demuxMuxedTs, `routeHosts`, `headerProfiles`, `requestProfile` | row keeps the headers that worked | read fails = that source partial |
| 11 | `lengthProof` | `pageRuntime`, `perSource` | `checks.runtime` (record) is the switch; `pageRuntime`, `perSource` | two levels on Node and Kotlin: under 0.6 or 40 min = wrong film, drop; 0.6 to 0.82 = shorter copy, kept with `durationSec` | unknown length = keep |
| 12 | `languages` | not built | `stated` hint / trusted, `languageValue`, `oneClaimWins` {language}, `mpdPlan`, `fromFirstSegment` {respectClaimDrop, ignoreBareEnglish}, `perFileTracks`, `defaultTrackOnly`, `noClaims`, `catalogueNote`, `tagsOnly` | no invented language for an original link; no language dropped without a stated reason | conflict = keep row, language unknown |
| 13 | `verify` | not built | `firstSegment` {dead: sink / dropSource}, `deadAudio`, `disguised`, `emptyMaster` | slow is not dead; 401, 403, 429 and timeouts are unknown, never dead; reads use the row's own headers | dead = sink or drop, in drop account |
| 14 | `finish` | not built | `fileLanguages` {probe ts / mp4, when now / later}, `subtitles` {request, waitMs, parallel} | merge by `sourceKey` unites languages, audio and subtitles, and never merges rows whose headers differ; a subtitle answer after `waitMs` is patched into the saved answer, else the answer is marked partial | subtitle failure keeps rows, no count |
| 15 | `late` | not built | `lateRows` {askMs, keepMs, maxTitles}, `preferredLater` {language, maxMs}, `lastGood` {on404Ms} | late rows pass steps 8 to 14 like phase rows; the late store and partial heal work for any record id | late failure = nothing added, no count |

Around the flow:
Not built, refused as `unknown field`: `delegate`, `throttle`, `playback`, and every `heal` mode but `redirectMove`.

- `delegate` {childBy: the child record's `hosts` and `platformNames`, `directoryPage`, `chargeChild`}.
  Always: the child's `languages`, `languageSource`, `audio`, `subtitles` and headers pass through as
  built. The parent adds provider, label and group only. A parent partial that came from a child heals
  when the child heals.
- `heal` {modes: host, key, path, headerProfile, redirectMove, catalogue; `device` {repairableFields, rules}}. Built: `redirectMove` (needs `hosts.followMove` on a side that includes the server).
- `throttle` {statuses, scope server / source / host, `reportChallenge`}. A challenge page is reported as
  blocked. The engine never tries to pass it.
- `playback` (device and VM route): `appendToken`, `carrySignature` {hosts}, `rewriteMpdLanguage`,
  `unwrapImageSegments`, `swapTsAudio`, `expiry` {param, pattern}. A record that uses `playback` or device
  `fileLanguages` carries `minAppVersion`. Older apps get the row through the VM route, never as a broken
  direct row.

Server matrix (the design: no server has moved to engine 3 yet). A word is the setting value; `-` is off; `dev:` means the device side differs (`on` value). CT castletv, HC hubcloud, MM multimovies, VB the host protocol MM runs (not its own record), VF vidrift, VR vidrock, OT onetouchtv, SS showsst, MA mapple, VA vaplayer, VO vidout, GD gdmirror, CV cineverse. NetMirror stays outside the engine.

| Server | gate, ids | hosts | session | find | pageProof | decode | sources | media | lengthProof | languages | verify | finish | late, other |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CT | episodeRequired false; title, otherNames | list | steps (key) | titleSearch, steps 4, perItem, seasonAsItem | sameTitle, tieBreak | decrypt | all | demuxMuxedTs | - | perFileTracks, defaultTrackOnly, catalogueNote, fromFirstSegment | - | ts later | swapTsAudio |
| HC | imdb optional, fallback tmdb, waitMs 1500 | followMove, relays, badHostMs | - | address | idOnPage | sealedPage (+proofHook) | inTurn; dev: all | retry reset x3 | runtime | tagsOnly | - | - | secrets (device-served) |
| MM | - | list, rediscover | via VB | address | - | - | phased, sourceCoolDown | mpdToHls, mp4 head, headerProfiles | - | hint, oneClaimWins, mpdPlan, fromFirstSegment | firstSegment, deadAudio, disguised, emptyMaster | ts now | lateRows; carrySignature, rewriteMpdLanguage |
| VB | - | list | steps (page token, server list) | - | - | - | askEach | - | - | - | - | - | inside MM |
| VF | - | walk | - | address | - | pageJson | all over bases | relays | - | oneClaimWins | emptyMaster | subtitles | page Referer, requestProfile |
| VR | episodeRequired false | list | - | address | - | decrypt | all | retry 403 | runtime | hint, fromFirstSegment | firstSegment | ts later, subtitles 500 | secrets |
| OT | episodeRequired false; title, imdb, absoluteEpisode | pairs | - | titleSearch, seasonWord | sameTitle, idCrossCheck, seasonName | decrypt | inTurn | retry transport x2 | - | noClaims | - | subtitles | lastGood; key device-served |
| SS | episodeRequired false | pairs, walk | - | address | - | - | hedge, learnOrder | inlinePlaylist, mp4 head | - | - | firstSegment dropSource | mp4 later, subtitles 500 | reportChallenge |
| MA | - | list | steps, cookies, ttl, shareInFlight, proofHook | steps | - | - | race, askEach 13 fronts, sourceCoolDown | initCodecProbe, emptyMaster | - | noClaims | emptyMaster | dev: mp4 | dev: preferredLater; device repair |
| VA | imdb | list | perMediaHost | address, steps | - | moduleDecrypt | all | fingerprintDedupe | - | - | - | dev: mp4 | appendToken, unwrapImageSegments, key heal |
| VO | - | list | - | catalogueFile | - | - | inTurn then all | - | runtime | - | - | - | master headers |
| GD | imdb | list | - | catalogueLink, learnKey | idOnPage, listedMarker | - | - | - | runtime (child) | - | - | - | delegate, directoryPage |
| CV | - | list | - | catalogueLink | listedMarker | - | - | - | - | - | - | - | delegate |

Not covered by a capability: the byte transforms above (code hooks); two pipeline rules after the flow, `shareLanguagesBySameFile` and `orderGate`; the app's prewarm and start race; env overrides in code servers until each server moves. A server with no film proof of its own moves with `checks.runtime` on, and every row that changes is listed and approved before the move.
