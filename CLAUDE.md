# CLAUDE.md

**Read `AGENTS.md` first.** It holds the measured operational context for this
repo — how to run it, what has already been ruled out, and the numbers behind
each decision. This file carries only the things that must not be re-litigated.

Do not duplicate `AGENTS.md` content here; update it there instead.

## Owner requirements

Read this before any plan, brief or design. Copy the rules that apply into every
subagent brief. If code or a doc says the opposite, this list wins: fix the code
or the doc, and tell the owner. Only the owner changes this list.

**Where streams come from**

- **R1. The app stands alone.** It finds and plays streams itself, with our
  server down, also on the first start after install.
- **R2. The web stands alone.** It finds streams through its own host. A browser
  cannot read the source sites, so the web's host does it.
- **R3. Our server is only the fallback** for both, used when they fail or find
  nothing.
- **R4. Play direct from the source.** Use a proxy only for a server proven to
  need it. `needsProxy` is set by hand. No automatic retry through our server.

**How servers are built**

- **R5. One engine design, one set of records.** Server, web and app follow the
  same records and give the same rows. No second engine and no old versions kept
  beside it once the new one is proven.
- **R6. A server is data.** A new server, address or setting is a record, not an
  app update. Records ship inside the app and refresh from the network. Never
  download code at run time.
- **R7. Generic steps only.** A difference between servers is a setting or an
  opt-in step. No server names in engine code.
- **R8. NetMirror stays separate** and runs only from the app.

**What viewers get**

- **R9. No working server may break.** Never lose a stream, language, subtitle,
  quality or header. Move one server at a time, with a way back.
- **R10. Telugu first,** then favourites, then admin order, then ranking.
  Favourites are set in admin, never by viewers.
- **R11. A failed server falls through to the next one.**
- **R12. Web and app change together.** Installed apps keep working.

**Before you say a server is done,** answer each one with evidence, or write
`unverified` and why:

1. Does the app find and play it with our server blocked?
2. Does the web find it with our server blocked?
3. Does our server still give it as the fallback?
4. Are languages, subtitles, quality and headers the same or better?
5. Is it only a record, with no server name in engine code?

A server that needs our server is not done. List it as a gap.

## Non-negotiables

1. **Never lose audio or video information to save latency.**
   An unlabelled stream is invisible to the language-first ranking, so dropping
   a language tag does not give a slower Telugu result — it gives no Telugu
   result. Blocking work is acceptable; silent information loss is not.
   (Stated by the user after a non-blocking ffprobe change was reverted.)

2. **The standing requirement is Telugu.** Telugu-first ranking is the point of
   the language work, not an incidental feature.

3. **Never claim fixed / verified / working from reading code.** Exercise the
   surface the user actually looks at and paste the output. If the stronger
   check is unavailable, say why and label the result `unverified`.
   An honest "unverified" beats a confident wrong.

4. **Do not disable `masterMatchesTitle`** (`providers/netmirror.js`, called from `resolvePlayer`). It
   catches NetMirror's rate-limit response, which arrives as HTTP 200 with a
   shared 600s clip in place of the film. Upstream has no such guard.
   But note the title IS really there — a throttle wants backoff, not
   permanent rejection. See `AGENTS.md`.

5. **Do not sweep or benchmark newtv.** Each burst of requests poisons every
   later measurement for an unknown window; that is how this session wrongly
   concluded the path was dead. Test with ONE request and say it was one.

6. **`/tmp/api8790.log` uses carriage returns.** Read it as
   `tr '\r' '\n' < /tmp/api8790.log | grep -a ...`.

7. **Git:** work on `main`. No commits, branches, pushes or merges unless the
   user asks for them.

8. **Web and APK change together.** Any UI, style, search, home or player
   change lands on web (desktop, phone, TV) and the APK (phone, TV) in the
   same piece of work, with mirrored tokens and guard tests. Use the
   `chitram-ui-change` skill. One surface only = not done.

9. **A provider or playback fix is checked from the VM, the web and the APK,**
   and played. Use the `chitram-provider-check` skill.

## Working style

- Measure before deciding, and put the numbers in the answer.
- Finish the whole ask, including adjacent call sites. Narrow scope only if the
  user narrows it — and say so explicitly if something is left out.
- Proceed without checking in for reversible development work. Ask once before
  anything irreversible.
- Prefer the smallest root-cause change. No unrelated cleanup or refactors.
- When a claim of mine turns out wrong, correct it plainly and move on.
