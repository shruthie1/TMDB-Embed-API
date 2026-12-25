# Player architecture

When `Player.jsx` had 887 lines, 26 state variables and 17 effects, every
player regression had the same shape: two effects wrote the same state from
different events, and whichever ran last won. So each behaviour got a single
owner. The rules stayed the same.

## Ownership

| Hook | Owns | Nothing else may write |
|---|---|---|
| `useResolve` | the resolve: `stream`, `sources`, `error` | `stream`, `sources` |
| `useHls` | attaching hls.js: `levels`, `currentLevel`, `autoLevel`, `audioTracks` | `levels`, `currentLevel` |
| `useRecovery` | the stall ladder: `stallStage`, `recovery` | `stallStage`, `recovery` |
| `useControlVisibility` | `visible` and the hide timer | `visible` |
| `useSubtitles` | `subs`, `currentSub`, `subUrl`, `subPrefs` | all of them |
| `useEpisodeProgress` | saving position, next-episode lookup | none |

`Player.jsx` composes them and renders. It is large again (about 2,800 lines,
48 effects, 2026-12-26) and holds its own timers for failover and source
switching. New state goes in a hook with one owner.

## Rules that came from real defects

Each of these cost a user-visible bug; they are requirements, not preferences.

1. **One writer per value.** A second writer is how "controls flash", "sheet
   auto-hides" and "tap does not toggle" all happened.
2. **No `mousemove` wake-up.** Touch devices synthesise one alongside every
   tap, which raced the tap handler.
3. **Control visibility moves one way on tap.** Tap shows, timeout hides.
   A toggle can be raced; a one-way function cannot.
4. **The gesture surface keeps pointer-events while the bar is faded**, or a
   tap on hidden controls reaches the `<video>` and nothing happens.
5. **Recovery gates on fragment PROGRESS, not elapsed time.** An 8s timer
   aborted healthy 6-10s segment fetches and made playback impossible.
6. **A stream ending after `done` is not a failure.** It is the signal that
   no more alternates are coming.
7. **Quality is a property OF a source.** Switching source replaces the
   ladder; it must not be carried over.
8. **Never infer a URL's type from its path.** Provider URLs are opaque
   signed tokens; the HLS tag declares the type.
