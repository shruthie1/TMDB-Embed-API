# Chitram

Chitram is a Telugu-first film and series player. It has three parts:

- An Express API that finds streams for a TMDB title and ranks them by language.
- A Next.js web app for desktop, phone and TV browsers.
- An Android app for phones and Fire TV.

Telugu comes first when the viewer picks no language. Working notes, measured numbers and ruled-out ideas are in [AGENTS.md](AGENTS.md). Rules that must not change are in [CLAUDE.md](CLAUDE.md).

## Folders

| Folder | What it holds |
|---|---|
| `apiServer.js`, `lib/`, `routes/`, `utils/`, `proxy/` | The API server |
| `providers/` | Stream provider code. `lib/providers/records.json` lists every provider |
| `web/` | The Next.js web app and its tests |
| `android/` | The Android app (phone and Fire TV) and its tests |
| `test/` | API tests (`node --test`) |
| `scripts/`, `tools/` | Deploy, release and provider tools |
| `docs/` | Design notes, API notes and [diagnostics](docs/diagnostics/README.md) |
| `migrations/` | Supabase schema history |
| `releases/android/` | Published APKs |
| `api/`, `vercel.json` | The Vercel API entry, kept as a rollback path |

## Run

API, on port 8790 so the web app finds it:

```sh
cp .env.example .env        # set TMDB_API_KEY
npm ci
API_PORT=8790 node apiServer.js
```

Web app, on port 3200:

```sh
cd web
npm ci
npm run dev
```

Android: open `android/` in Android Studio, or build with `./gradlew assembleDebug` (JDK 17).

## Test

```sh
npm test                                   # API
cd web && npx vitest run                   # web
cd android && ./gradlew testReleaseUnitTest  # Android, JDK 17
```

## Change, check and release

The repo skills in `.claude/skills/` hold the steps:

- `chitram-ui-change`: any UI change ships on web and Android together.
- `chitram-provider-check`: check a provider or a playback fix on the VM, web and APK.
- `chitram-diagnose`: slow starts, freezes, wrong films, missing analytics.
- `chitram-release`: deploy the API and web, build and publish the APK, roll back.

## Licence and credit

MIT. See [LICENSE.md](LICENSE.md).

This project started as a fork of [Inside4ndroid/TMDB-Embed-API](https://github.com/Inside4ndroid/TMDB-Embed-API) by Inside4ndroid. The original licence and copyright stay in place. Thanks also to the NuvioStreamsAddon work credited upstream.
