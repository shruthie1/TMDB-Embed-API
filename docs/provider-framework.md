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

Creating this type in admin stays closed until engine version 2.

## 7. Server and app

- Records with `resolveOn: server` work in installed apps from 1.2.108. A record needs a `group`, or the app shows its id.
- Older apps show the id of a new server. Rows should carry the label to fix that.
- An id never changes. A deleted server stays in a `retired` list, served as off. Otherwise 1.2.108 keeps using its built-in copy.
- 1.2.108 finds 11 servers with its own code. A moved server keeps its old settings section served.
- Records with `resolveOn: device` or `both` need the Kotlin engine, in one app update.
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
