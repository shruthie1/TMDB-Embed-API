#!/usr/bin/env node
/**
 * Mock of the admin API contract, for developing app/admin without the VM.
 *
 *   node mocks/admin-mock.mjs                 # listens on :8791
 *   API_ORIGIN=http://localhost:8791 npx next dev -p 3201
 *
 * Sign in with the fake credentials in admin-fixtures.json. MOCK_SSE=silent
 * keeps /api/admin/live open without sending events, which is what a
 * buffering proxy looks like to the browser; the page should switch to
 * polling within 8 s. No real credentials or data are used here.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const FX = JSON.parse(readFileSync(new URL('./admin-fixtures.json', import.meta.url), 'utf8'));
const PORT = Number(process.env.MOCK_PORT || 8791);
const SSE_MODE = process.env.MOCK_SSE || 'on';
const sessions = new Set();

const TS_KEYS = new Set(['ts', 'lastRun', 'lastOk', 'lastAt', 'nextAllowedAt', 'quarantinedAt', 'now']);
/** Move fixture timestamps onto the real clock so "12m ago" stays true. */
function shift(v, d) {
  if (Array.isArray(v)) return v.map(x => shift(x, d));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, TS_KEYS.has(k) && typeof x === 'number' ? x + d : shift(x, d)]));
  }
  return v;
}
const delta = () => Date.now() - FX.now;
const overview = () => ({ ...shift(FX.overview, delta()), now: Date.now() });
/** The SSE event's compact shape (routes/admin.js compactOverview). */
function compactOverview() {
  const o = overview();
  return {
    now: o.now, uptimeSec: o.uptimeSec, memory: o.memory, totals: o.totals,
    providers: o.providers.map(p => ({
      name: p.name, enabled: p.enabled, quarantined: p.quarantined, breakerOpen: p.breaker.open,
      canaryState: p.canary.state, healState: p.heal.state,
      window24h: { calls: p.window24h.calls, ok: p.window24h.ok, error: p.window24h.error,
        timeout: p.window24h.timeout, teluguRows: p.window24h.teluguRows, p95Ms: p.window24h.p95Ms },
    })),
  };
}

const STEPS = { '1h': [60e3, 60], '24h': [300e3, 288], '7d': [3600e3, 168], '30d': [6 * 3600e3, 120] };
function series(name, range) {
  const [step, n] = STEPS[range] || STEPS['24h'];
  const p = FX.overview.providers.find(x => x.name === name);
  const scale = name === 'all' ? 8 : Math.max(0.2, (p?.window24h?.calls || 0) / 288);
  const errShare = p ? (p.window24h.error || 0) / Math.max(1, p.window24h.calls) : 0.08;
  const end = Math.floor(Date.now() / step) * step;
  const points = Array.from({ length: n }, (_, i) => {
    const calls = Math.max(0, Math.round(scale * (2 + Math.sin(i / 9) + Math.cos(i / 4) * 0.5)));
    const error = Math.round(calls * errShare);
    const timeout = Math.round(calls * 0.03);
    const empty = Math.round(calls * 0.05);
    const ok = Math.max(0, calls - error - timeout - empty);
    // Empty slots are zero with null percentiles, as on the server.
    return { ts: end - (n - 1 - i) * step, calls, ok, empty, error, timeout, streams: ok * 3,
      teluguRows: Math.round(ok * 0.4),
      p50Ms: calls ? 1500 + Math.round(400 * Math.sin(i / 7)) : null,
      p95Ms: calls ? 6000 + Math.round(1500 * Math.cos(i / 5)) : null };
  });
  return { step: step / 1000, points };
}

function cookieSession(req) {
  const m = /(?:^|;\s*)session=([^;]+)/.exec(req.headers.cookie || '');
  return m && sessions.has(m[1]) ? m[1] : null;
}
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}

function live(req, res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  const timers = [];
  if (SSE_MODE !== 'silent') {
    const push = () => res.write(`event: overview\ndata: ${JSON.stringify(compactOverview())}\n\n`);
    push();
    timers.push(setInterval(push, 5000));
    let i = 0;
    timers.push(setInterval(() => {
      const p = FX.overview.providers.filter(x => x.enabled)[i++ % 6];
      const outcome = ['ok', 'ok', 'ok', 'empty', 'error', 'timeout'][i % 6];
      const call = { ts: Date.now(), provider: p.name, outcome, ms: 800 + (i * 137) % 9000,
        streams: outcome === 'ok' ? 1 + (i % 4) : 0, telugu: outcome === 'ok' ? i % 3 : 0,
        origin: i % 5 === 0 ? 'canary' : 'request' };
      res.write(`event: call\ndata: ${JSON.stringify(call)}\n\n`);
    }, 1500));
  }
  timers.push(setInterval(() => res.write(': hb\n\n'), 15000));
  req.on('close', () => timers.forEach(clearInterval));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://mock');
  const path = url.pathname;

  if (path === '/auth/login' && req.method === 'POST') {
    const { username, password } = await readBody(req);
    if (!username || !password) return send(res, 400, { success: false, error: 'MISSING_CREDENTIALS' });
    if (username !== FX.credentials.username || password !== FX.credentials.password) {
      return send(res, 401, { success: false, error: 'INVALID_CREDENTIALS', remaining: 4 });
    }
    const token = crypto.randomBytes(16).toString('hex');
    sessions.add(token);
    return send(res, 200, { success: true, username }, {
      'set-cookie': `session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`,
    });
  }
  if (path === '/auth/logout' && req.method === 'POST') {
    const s = cookieSession(req);
    if (s) sessions.delete(s);
    return send(res, 200, { success: true }, { 'set-cookie': 'session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
  }
  if (path === '/auth/session') {
    return send(res, 200, cookieSession(req) ? { authenticated: true, username: FX.credentials.username } : { authenticated: false });
  }

  if (path.startsWith('/api/admin/')) {
    if (!cookieSession(req)) return send(res, 401, { success: false, error: 'AUTH_REQUIRED' });
    if (path === '/api/admin/overview') return send(res, 200, overview());
    if (path === '/api/admin/system') return send(res, 200, FX.system);
    if (path === '/api/admin/analytics') {
      const range = url.searchParams.get('range') || '24h';
      if (!['24h', '7d', '30d'].includes(range)) return send(res, 400, { success: false, error: 'BAD_RANGE' });
      return send(res, 200, { ...FX.analytics, range });
    }
    if (path === '/api/admin/timeseries') {
      return send(res, 200, series(url.searchParams.get('provider') || 'all', url.searchParams.get('range') || '24h'));
    }
    if (path === '/api/admin/live') return live(req, res);
    const m = /^\/api\/admin\/providers\/([^/]+)$/.exec(path);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const p = overview().providers.find(x => x.name === name);
      if (!p) return send(res, 404, { success: false, error: 'PROVIDER_NOT_FOUND' });
      return send(res, 200, { ...p, recentErrors: shift(FX.recentErrors[name] || [], delta()), timeseries: series(name, '24h') });
    }
  }
  return send(res, 404, { error: 'NOT_IN_MOCK', path });
});

server.listen(PORT, () => {
  process.stdout.write(`admin mock on http://localhost:${PORT} (sse=${SSE_MODE})\n`);
});
