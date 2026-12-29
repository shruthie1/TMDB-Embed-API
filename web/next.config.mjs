import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * WEB_OWN_STREAMS=1 (read at build time): /api/streams is answered by this
 * app's own route (app/api/streams/[...path]/route.js, lib/web/ownStreams.js in
 * the repo root) with the VM as fallback. Off (default): nothing changes, the
 * rewrites array below is returned as it is.
 */
const OWN_STREAMS = process.env.WEB_OWN_STREAMS === '1';
const STREAMS_SOURCE = '/api/streams/:path*';
// Seek-bar thumbnails of own rows (recheck N7): the VM refuses urls it did not
// answer with, so with the switch on app/api/thumbs answers and asks the VM for the rest.
const OWN_SOURCES = [STREAMS_SOURCE, '/api/thumbs/:path*'];

/**
 * The build snapshot (recheck N4): a switch-on `next build` reads
 * API_ORIGIN/api/resolve-config once and writes it here (web/.next-own/, git
 * ignored, outside distDir, which the build clears). lib/web/hostConfig.js
 * starts from it on a cold instance with the VM down and no data cache entry.
 * The own routes pack it. A build that cannot read it fails.
 */
export const SNAPSHOT_REL = '.next-own/served-config.json';
export async function snapshotServedConfig({ origin = process.env.API_ORIGIN, file, fetchImpl = (...a) => fetch(...a), timeoutMs = 15000 } = {}) {
  if (!origin) throw new Error('WEB_OWN_STREAMS=1 build snapshot: API_ORIGIN is not set');
  const url = `${String(origin).replace(/\/+$/, '')}/api/resolve-config`;
  let doc;
  try {
    const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`status ${res.status}`);
    doc = await res.json();
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.providers)) throw new Error('no providers list');
  } catch (e) {
    throw new Error(`WEB_OWN_STREAMS=1 build snapshot: cannot read ${url} (${e.message}). Fix API_ORIGIN or the VM; the switch-on build never ships without it.`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(doc));
  fs.renameSync(`${file}.tmp`, file);
}
// Only `next build` takes the snapshot; `next start`, `next dev` and tests only read the config.
if (OWN_STREAMS && process.argv.slice(2).includes('build')) {
  await snapshotServedConfig({ file: path.join(fileURLToPath(new URL('.', import.meta.url)), SNAPSHOT_REL) });
}

/**
 * What a switch-on build packs into the /api/streams and /api/thumbs functions (review F9, L7).
 * The route loads the repo root's engine at run time (lib/web/ownHost.js), so
 * Next cannot trace it: these globs list it, relative to web/. Code and data
 * files only, production dependencies only (root package.json dependencies and
 * optionalDependencies, followed through each package's own), never a
 * devDependency. Private files are excluded here, by config, whatever exists on
 * the build machine: .env*, the user and admin files, the private-config file,
 * data/, session secrets, ADMIN_PASSWORD, and the code files of every record
 * with source.privateFields (they hold its "this server only" value; the
 * engine checks those files exist before loading them). These excludes are the
 * only guard: there is no root .vercelignore. test/packTrace.test.js checks them.
 */
export function streamsTracing(root) {
  const fromWeb = (rel) => `../${rel}`;
  const read = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  const deps = (pkg) => Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) });
  // Node's lookup: <dir>/node_modules/<name>, then each parent up to the root.
  const packages = new Set();
  const visit = (name, fromDir) => {
    for (let dir = fromDir; ; dir = path.dirname(dir)) {
      const at = path.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(at, 'package.json'))) {
        if (packages.has(at)) return;
        packages.add(at);
        for (const d of deps(JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8')))) visit(d, at);
        return;
      }
      if (dir === root || dir === path.dirname(dir)) return; // not installed (optional)
    }
  };
  for (const d of deps(read('package.json'))) visit(d, root);
  let records = [];
  try { records = read('lib/providers/records.json').providers || []; } catch { records = []; }
  const keyed = records.filter((r) => r && r.source && Array.isArray(r.source.privateFields) && r.source.privateFields.length)
    .map((r) => String(r.id));
  return {
    includes: [
      fromWeb('package.json'), `./${SNAPSHOT_REL}`,
      fromWeb('{lib,providers,proxy,utils,routes}/**/*.{js,json}'),
      ...[...packages].map((p) => `${fromWeb(path.relative(root, p).split(path.sep).join('/'))}/**`),
    ],
    excludes: [
      fromWeb('.env*'), fromWeb('**/.env*'),
      fromWeb('utils/user-config.json'), fromWeb('user-config.json'), fromWeb('utils/auth-users.json'),
      fromWeb('lib/providers/private-config.json'),
      fromWeb('data/**'), fromWeb('**/session.secret'), fromWeb('ADMIN_PASSWORD'),
      ...keyed.flatMap((id) => [fromWeb(`providers/${id}.js`), fromWeb(`providers/legacy/${id}.js`)]),
    ],
  };
}

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  // A verification build writes to its own dist dir so it can never invalidate
  // the chunks a running `next dev` session is serving.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  /**
   * Browse is gone (2026-12-25). Old links and bookmarks (/browse?lang=te,
   * /browse?row=...) land on Search. Temporary, so a browser does not cache it
   * forever. The server route /api/discover stays: published APKs call it.
   */
  async redirects() {
    return [
      { source: '/browse', destination: '/search', permanent: false },
      { source: '/browse/:path*', destination: '/search', permanent: false },
    ];
  },
  /**
   * Send the backend's own routes to the Express API in the repo root.
   *
   * This keeps every browser call same-origin, which matters for two reasons:
   * the stream urls the API returns are already rewritten to ITS origin
   * (/m3u8-proxy?url=...), and a cross-origin player fetch would need CORS on
   * every segment. In development API_ORIGIN points at localhost:8790; in
   * production both are served from the same deployment.
   *
   * Only the paths Express actually owns are listed. A catch-all would
   * swallow this app's own /api/* routes (search, rows, title), which are
   * separate and stay in Next.
   */
  async rewrites() {
    const origin = process.env.API_ORIGIN || 'http://localhost:8790';
    const list = [
      { source: '/api/streams/:path*',      destination: `${origin}/api/streams/:path*` },
      { source: '/api/providers/:path*',    destination: `${origin}/api/providers/:path*` },
      { source: '/api/status',              destination: `${origin}/api/status` },
      // Liveness probe for the player (lib/backend.js SERVICE_PROBE): says
      // "streams service is down" in seconds instead of a 120 s wait.
      { source: '/api/health',              destination: `${origin}/api/health` },
      // Playback outcomes from the player feed the learned ranking.
      { source: '/api/playback-report',     destination: `${origin}/api/playback-report` },
      // Batched device events v1 (docs/api/events.md). Without this a client
      // posting via Vercel got a 404 and fell back to /api/playback-report.
      { source: '/api/events',              destination: `${origin}/api/events` },
      { source: '/castle-demux/:path*',     destination: `${origin}/castle-demux/:path*` },
      // Seek-bar thumbnails (docs/api/thumbnails.md): the VTT and its sprite
      // with the Referer the video host needs. The VTT points at /api/thumbs/sprite.
      { source: '/api/thumbs/:path*',       destination: `${origin}/api/thumbs/:path*` },
      { source: '/m3u8-proxy',              destination: `${origin}/m3u8-proxy` },
      { source: '/ts-proxy',                destination: `${origin}/ts-proxy` },
      // A provider's own subtitle file whose host sends no CORS header
      // (lib/rowSubtitles.js, loadTrack `proxy`).
      { source: '/sub-proxy',               destination: `${origin}/sub-proxy` },
      // Viewer-chosen pairing: POST /hybrid/pair fuses a video source with an
      // audio source, and the master it returns is served from /hybrid/:id/.
      // Without these the browser posted to NEXT and got a 404, so picking a
      // language from another provider silently fell back to the one already
      // playing. Measured 2026-09-22 on movie/1408162.
      { source: '/hybrid/:path*',           destination: `${origin}/hybrid/:path*` },
      // Segment timestamp shifting, used by a pairing whose two halves
      // disagree on where zero is. The master references it directly.
      { source: '/pts-rebase',              destination: `${origin}/pts-rebase` },
      // Cast to TV (lib/cast.js): POST /cast mints a long-lived cast master.
      { source: '/cast',                    destination: `${origin}/cast` },
      { source: '/cast/:path*',             destination: `${origin}/cast/:path*` },
      // The Android app reads its resolver config from chtrm2.vercel.app.
      { source: '/api/resolve-config',      destination: `${origin}/api/resolve-config` },
      // In-app updates (routes/appUpdate.js): the APK manifest and the file,
      // linked from the languages dialog on Android (PrefsPicker.jsx).
      { source: '/api/app/:path*',          destination: `${origin}/api/app/:path*` },
      // Admin dashboard (app/admin): the Express session login and the admin
      // API, same-origin so the HttpOnly `session` cookie is sent. The live
      // feed /api/admin/live is SSE through this rewrite; if a proxy buffers
      // it, lib/adminLive.js falls back to polling /api/admin/overview.
      { source: '/auth/:path*',             destination: `${origin}/auth/:path*` },
      { source: '/api/admin/:path*',        destination: `${origin}/api/admin/:path*` },
    ];
    if (!OWN_STREAMS) return list;
    // Array rewrites run before dynamic routes (afterFiles), so the streams
    // rewrite moves to `fallback`: the own route answers it, and the route
    // asks the VM itself when it must. Every other path stays on the VM.
    // Rows the own host finds carry its address for our routes that hold their whole state in the url
    // (lib/web/ownStreams.js STATELESS_OWN_PATHS): the VM serves them, as it serves its own rows' urls.
    const stateless = [{ source: '/mm/hls/:path*', destination: `${origin}/mm/hls/:path*` }];
    return {
      beforeFiles: [],
      afterFiles: [...list.filter((r) => !OWN_SOURCES.includes(r.source)), ...stateless],
      fallback: list.filter((r) => OWN_SOURCES.includes(r.source)),
    };
  },
  // The own route loads the repo root's engine at run time (spike build C);
  // these make `next build` pack those files (streamsTracing above). Only with the switch on.
  ...(OWN_STREAMS ? (() => {
    const { includes, excludes } = streamsTracing(REPO_ROOT);
    return {
      experimental: {
        outputFileTracingRoot: REPO_ROOT,
        // A glob key: '[...path]' would read as a character class.
        outputFileTracingIncludes: { '/api/streams/**': includes, '/api/thumbs/**': includes },
        // Every route: no private file is packed anywhere.
        outputFileTracingExcludes: { '**': excludes },
      },
    };
  })() : {}),
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'image.tmdb.org' },
      { protocol: 'https', hostname: 'images.metahub.space' },
      { protocol: 'https', hostname: 'm.media-amazon.com' },
    ],
  },
};
