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
    return [
      { source: '/api/streams/:path*',      destination: `${origin}/api/streams/:path*` },
      { source: '/api/capabilities',        destination: `${origin}/api/capabilities` },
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
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'image.tmdb.org' },
      { protocol: 'https', hostname: 'images.metahub.space' },
      { protocol: 'https', hostname: 'm.media-amazon.com' },
    ],
  },
};
