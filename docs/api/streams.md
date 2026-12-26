# Same-name films and file length

Contract for the web player and the APK. All three fields are optional. New optional fields may be added; none will be renamed or removed.

Code: `lib/media/filmIdentity.js`, `lib/media/rowLength.js`, `lib/media/lengthStore.js`, `apiServer.js` (`sortStreamsCanonically`, `sameNameField`).

## Top-level fields: `sameNameState` and `sameNameFilm`

`GET /api/streams/movie/:tmdbId` carries `sameNameState`, the state of the same-name lookup (TMDB lists another film with the same normalised title or original title, released within 1 year):

| `sameNameState` | Meaning | `sameNameFilm` |
|---|---|---|
| `found` | another film has this name | `true` |
| `none` | the lookup finished: no such film | absent |
| `pending` | the lookup was still running when the answer left | `true` |
| `failed` | the lookup failed (retried after 10 minutes) | `true` |

- A shorter copy (0.6 to 0.82 of the TMDB runtime) plays as a shorter version only on `none`. Every other state is strict (one level, 0.82).
- Apps 1.2.107 and 1.2.108 read only `sameNameFilm`, so it is `true` on every state but `none`. The server never sends `false`.
- The lookup starts with the request. The answer waits for it, at most until `REQUEST_BUDGET_MS` from the request start (log `[same-name] waited Nms`). After one answer waited the whole budget for a run, later answers do not wait for that run again.
- `pending` and `failed` log one `[same-name]` line per answer. Rows are never dropped and keep their languages in every state. `lengthSuspect` needs a finished lookup.
- Web and app: a later answer that says `none` clears an earlier strict state. No server answer (web browser-side rows, app VM paused or unreachable) counts as `failed` for a film. Before the first answer the app holds a shorter verdict, with no note, until an answer settles it.
- A memo (cached) answer waits at most `SAME_NAME_MEMO_WAIT_MS` (300 ms) for a lookup that has to run again, then goes out `pending`.
- Web and app keep a `pending` or `failed` answer 60 s only (`UNSETTLED_CACHE_TTL_MS`, `StreamCache.UNSETTLED_TTL_MS`). The next Play asks again: a memo hit, no new provider runs.
- A "runtime mismatch (Nm vs Mm)" report for a film in the shorter band (0.6 to 0.82) is not stored when the state is not `found` (`filmIdentity.unsettledRefusal`, `/api/playback-report` and `/api/events`). It covers apps 1.2.107 and 1.2.108, which send the same text. On `found`, below 0.6 and for episodes the report still sinks the row.
- Cache: 6 hours, failures 10 minutes.
- Films only: tv answers carry neither field. The per-provider route `/api/streams/:provider/...` does not carry them.

## Row field: `durationSec`

File length in seconds, rounded to 0.1. Set only when the server already holds it:

| Source | Where |
|---|---|
| Castle file's own finished playlist, read for the demux or the language probe | `lib/media/republish.js`, `providers/castletv.js` |
| mp4 `mvhd` box, from the reads that find the audio language | `lib/mmhub/mp4AudioLang.js` |
| MPD `mediaPresentationDuration` | `providers/multimovies.js` |
| Finished playlist (`#EXT-X-ENDLIST`) already fetched by warm or verify | `proxy/proxyServer.js`, `lib/media/segmentVerify.js` |
| Earlier measurement of the same file | SQLite `media_length` |

No extra upstream request is made for it. It orders rows only inside a language group: see Length order.

## Row field: `lengthSuspect`

`"lengthSuspect": true` means the row is most likely the other film of the same name. All of these must hold:

1. The row's length is under 0.82 of our TMDB runtime.
2. The length fits the known runtime of a namesake feature (40 min or longer). A namesake with an unknown runtime is no evidence.
3. The namesake is either within 1 year (the answer then has `sameNameFilm`), or released later, when another server-measured row of the same answer fits our runtime.

A row is also flagged when Castle's catalogue language for its file is not our TMDB original language AND is the original language of a namesake within 1 year. Kalki (610096, Telugu, 2019): Castle's only entry says Malayalam, and frames show the Malayalam Kalki (619593). Its measured length then flags rows of other providers within 1.5 s of it (the same file: 8342.2 s on Castle, vidrock and VidBolt), unless a file of that length is catalogued in our language. A file with no measured length carries nothing over. Castle picks a same-title entry in our language over a namesake-language one (score −3). On 26 titles checked 2026-12-24, 2 of 23 right entries name another language (Major Hindi, Kushi Tamil); neither is a namesake's language, so neither is flagged.

A film with no TMDB release year has no namesakes, near or later.

One film can have two TMDB entries (for example a Telugu and a Tamil entry, same title and year). A same-title entry is the same film when its runtime is within 2 min of ours or it shares a director: it is then no namesake at all (no `sameNameFilm`, no length or language verdict). The catalogue-language rule also needs proof that the namesake is another film: both runtimes known and more than 2 min apart, and both director lists known with none shared. Missing runtime or credits means no flag. Directors come from the details call already made (`append_to_response=credits`, director ids kept). Kalki: 142 against 152 min, directors Prasanth Varma against Praveen Prabharam.

Later namesakes do not set `sameNameFilm`. Beast (800383, 2022, 155 min): its Telugu rows at 6869.9 s were Russell Crowe's Beast (2026, 115 min), checked by eye. Older namesakes are not used. On 26 titles checked 2026-12-24, older ones would cover up to 84% of the 0.5 to 0.82 length band (Custody 2023: six films of 1985 to 2018). Later ones added risk only on Beast. If every copy is short, nothing is flagged.

A file fits a runtime when it is within max(300 s, 8%) of it. Measured on Leo (949229): the animated namesake files run 6407 s against its TMDB 102 min (+4.7%). Vijay's Leo files run 9687 to 9695 s against 163 min (about −1%).

A short file that fits no namesake is a possible cut, not a wrong film. It gets no flag.

Last-known-good rows are kept without `durationSec` or `lengthSuspect` (the store keeps rows as JSON), and rows stored by older code have both dropped on read. The answer that serves them reads the length from `media_length` again.

A stored length shown on a row stays a stored length when the answer is sorted again (memo hit, late rows): it never counts as a new measurement and is never written back with a new time.

A client "runtime mismatch" report alone can flag a row only when the reported length fits a namesake that a server-measured row of the same answer also fits. It never becomes `durationSec`. A stored length is ignored once the file has played without a failure after it was measured.

Castle's catalogue `duration` is not a row length: each language file is its own cut. Measured 2026-12-24: Krack catalogue 9051 s, Telugu file 6150 s. Leo catalogue 9688 s, Telugu file 8125.8 s. Castle uses the catalogue length only to pick between same-name titles.

Rows with `lengthSuspect` sort below every other row, across language groups. They are never dropped. They do not count as Telugu evidence: they do not end the Telugu wait and do not let Castle skip NetMirror.

Unknown length stays unknown: no flag without evidence.

## Length order

Films only. A row's known `durationSec` moves it only inside its language group, never across groups. Nothing is dropped.

| Known length, against our TMDB runtime | Place |
|---|---|
| under 40 min (under 0.6 for a film shorter than 40 min), or under 0.6 | below every other row of its group |
| 0.6 to 0.82 | below the rows of its group known to be at least 0.82 |
| 0.82 or more, or unknown | keeps its place |

The two ratio rules apply only when some row of the answer is known to be at least 0.82. A title whose every copy is short (Naa Wife Missing 1793054) keeps its order. Measured 2026-12-24: Krack's Castle Telugu file is 6150 s of 154 min; Maharaja had a 600.7 s fragment at #1.

Groups are the ranking tiers: the preferred language, untagged rows that played, failed language guesses, all other languages, then `lengthSuspect` rows. Inside a group the length rule comes before proven-dead bytes and the learned play score, so a known fragment sinks even after a good play. A stored length is dropped once the file played without failure after it was measured, so a replaced file is unknown again and keeps its place.

## Memory: `media_length`

SQLite table in the learning store, keyed by provider and media identity (host and path, query dropped). It keeps the length, its source, the TMDB id and the verdict. Rows older than 30 days are pruned. The cap is 50000 rows. The migration only adds the table.

VidBolt `proxy.vidbolt.xyz/m/<token>` paths may change on every resolve, so those files are measured again each time.
