#!/usr/bin/env node
// Resolve + play check of stream rows as each client really asks for them.
//   node check.mjs --surface web|apk|vm --id 579974 [--provider vidout]
//        [--type movie|series --season 1 --episode 1] [--api URL] [--max 6] [--budget 45] [--json]
//        [--file providers/x.js]  a provider file, not the API: disabled or unshipped code (apk, vm)
// vm: run it ON the VM (stdin over ssh, see SKILL.md); it plays from the VM's IP.
// Read-only: GETs only, no playback report. Never prints a full url (signed).
import { spawn } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

const a = {};
for (let i = 2; i < process.argv.length; i++) {
  const m = /^--([a-z]+)$/.exec(process.argv[i]);
  if (!m) continue;
  const next = process.argv[i + 1];
  a[m[1]] = next === undefined || next.startsWith('--') ? true : process.argv[++i];
}
const surface = a.surface;
if (!['web', 'apk', 'vm'].includes(surface) || !a.id) { console.error('need --surface web|apk|vm and --id <tmdbId>'); process.exit(2); }
const WEB = 'https://chtrm2.vercel.app';
const API = a.api || { web: WEB, apk: 'https://tmdb-187-127-137-163.sslip.io', vm: 'http://127.0.0.1:8787' }[surface];
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const CLIENT_UA = surface === 'web' ? CHROME : 'okhttp/4.12.0';
const MAX = Number(a.max) || 6;
const host = (u) => { try { return new URL(u).host; } catch { return '?'; } };

async function get(url, headers, { range, ms = 12000, cap = 262144 } = {}) {
  const t0 = Date.now();
  const r = await fetch(url, { headers: { ...headers, ...(range ? { Range: range } : {}) }, signal: AbortSignal.timeout(ms) });
  const chunks = []; let n = 0;
  for await (const c of r.body || []) { chunks.push(c); n += c.length; if (n >= cap) break; }
  return { status: r.status, ok: r.ok, ms: Date.now() - t0, buf: Buffer.concat(chunks), url: r.url || url,
    type: r.headers.get('content-type') || '', acao: r.headers.get('access-control-allow-origin') };
}
// What the bytes are, not what the content-type says (hosts label TS as image/js).
function media(b) {
  if (b.length < 188) return null;
  const box = b.subarray(4, 8).toString('latin1');
  if (/^(ftyp|styp|moof|sidx|moov|emsg)$/.test(box)) return 'mp4';
  if (b[0] === 0x47 && b[188] === 0x47) return 'ts';
  if (b.subarray(0, 4).toString('hex') === '1a45dfa3') return 'mkv';
  if (b.subarray(0, 3).toString() === 'ID3' || (b[0] === 0xff && (b[1] & 0xf0) === 0xf0)) return 'aac';
  // TS behind a fake image header: look for sync bytes 188 apart.
  for (let i = 0; i < Math.min(b.length - 564, 4096); i++) if (b[i] === 0x47 && b[i + 188] === 0x47 && b[i + 376] === 0x47) return 'ts(offset)';
  return null;
}
const attr = (l, k) => (new RegExp(`${k}=(?:"([^"]*)"|([^,]*))`).exec(l) || []).slice(1).find((x) => x !== undefined);

// Checks init, first and middle segment, then decodes init + first segment.
async function mediaPlaylist(url, headers, what) {
  const p = await get(url, headers, { cap: 4e6 });
  const text = p.buf.toString();
  if (!p.ok || !text.includes('#EXTINF')) throw new Error(`${what} playlist HTTP ${p.status}`);
  const abs = (u) => new URL(u, p.url).href;
  const segs = []; let key = null; let map = null; let br = null; let end = 0;
  let seq = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)?.[1] || 0);
  const range = (v, from) => { const [n, o] = v.split('@').map(Number); const at = Number.isFinite(o) ? o : from; end = at + n; return `bytes=${at}-${end - 1}`; };
  for (const l of text.split(/\r?\n/)) {
    if (l.startsWith('#EXT-X-KEY')) key = attr(l, 'METHOD') === 'NONE' ? null : { method: attr(l, 'METHOD'), uri: attr(l, 'URI'), iv: attr(l, 'IV') };
    else if (l.startsWith('#EXT-X-MAP')) { const b = attr(l, 'BYTERANGE'); map = { url: abs(attr(l, 'URI')), range: b && range(b, 0) }; }
    else if (l.startsWith('#EXT-X-BYTERANGE:')) br = range(l.slice(17), end);
    else if (l && !l.startsWith('#')) { segs.push({ url: abs(l), range: br, key, map, seq: seq++ }); br = null; }
  }
  if (!segs.length) throw new Error(`${what} playlist has no segments`);
  const fetchSeg = async (s, tag) => {
    const r = await get(s.url, headers, { range: s.range, cap: tag === 'first' ? 1.5e6 : 131072 });
    if (!r.ok) throw new Error(`${what} ${tag} segment HTTP ${r.status} (${host(s.url)})`);
    if (surface === 'web' && !r.acao) throw new Error(`${what} ${tag} segment has no CORS header (${host(s.url)})`);
    let b = r.buf;
    if (s.key) {
      if (s.key.method !== 'AES-128') return { b: null, drm: s.key.method };
      const k = await get(abs(s.key.uri), headers);
      if (k.buf.length !== 16) throw new Error(`${what} key HTTP ${k.status} ${k.buf.length}B`);
      const iv = s.key.iv ? Buffer.from(s.key.iv.slice(2).padStart(32, '0'), 'hex') : Buffer.from(s.seq.toString(16).padStart(32, '0'), 'hex');
      const dc = createDecipheriv('aes-128-cbc', k.buf, iv); dc.setAutoPadding(false);
      b = dc.update(b.subarray(0, b.length - (b.length % 16)));
    }
    if (!media(b)) throw new Error(`${what} ${tag} segment is not media: ${r.type} ${b.length}B`);
    return { b };
  };
  // First and middle: some hosts serve segment 1 and refuse the rest.
  const [init, first] = await Promise.all([
    segs[0].map ? get(segs[0].map.url, headers, { range: segs[0].map.range }) : null,
    fetchSeg(segs[0], 'first'), fetchSeg(segs[Math.floor(segs.length / 2)], 'middle')]);
  if (init && !init.ok) throw new Error(`${what} init HTTP ${init.status}`);
  const dec = first.drm ? { state: 'no-decode', note: `encrypted ${first.drm}` }
    : await decode(['-i', 'pipe:0'], init ? Buffer.concat([init.buf, first.b]) : first.b);
  return { n: segs.length, dec };
}
async function walk(url, headers) {
  const m = await get(url, headers, { range: undefined });
  if (!m.ok) throw new Error(`HTTP ${m.status} (${host(url)})`);
  if (surface === 'web' && !m.acao && host(url) !== host(WEB)) throw new Error(`no CORS header (${host(url)})`);
  const text = m.buf.toString();
  if (!text.trimStart().startsWith('#EXTM3U')) {
    const kind = media(m.buf);
    if (!kind) throw new Error(`not media: ${m.type} ${m.buf.length}B`);
    const mid = await get(url, headers, { range: 'bytes=5000000-5200000' });
    if (mid.status !== 206) throw new Error(`no byte range, seek fails: HTTP ${mid.status}`);
    return { note: `${kind} file, range ok`, decs: [await decode(['-headers', Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join(''), '-i', url])] };
  }
  const lines = text.split(/\r?\n/);
  const variants = lines.map((l, i) => (l.startsWith('#EXT-X-STREAM-INF')
    ? { bw: Number(attr(l, 'BANDWIDTH')) || 0, url: lines.slice(i + 1).find((x) => x && !x.startsWith('#')) } : null)).filter((v) => v && v.url);
  if (!variants.length) { const v = await mediaPlaylist(url, headers, 'video'); return { note: `media playlist, ${v.n} segments`, decs: [v.dec] }; }
  variants.sort((x, y) => y.bw - x.bw);
  const audio = lines.filter((l) => l.startsWith('#EXT-X-MEDIA') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'URI'));
  const te = audio.find((l) => /^te/i.test(attr(l, 'LANGUAGE') || '') || /telugu/i.test(attr(l, 'NAME') || ''));
  const pick = te || audio.find((l) => attr(l, 'DEFAULT') === 'YES') || audio[0];
  const name = te ? 'Telugu audio' : 'audio';
  const [v, au] = await Promise.all([mediaPlaylist(new URL(variants[0].url, m.url).href, headers, 'video'),
    pick ? mediaPlaylist(new URL(attr(pick, 'URI'), m.url).href, headers, name) : null]);
  return { note: `${v.n} segments${au ? `, ${name} ok (${audio.length} tracks)` : ''}`, decs: [v.dec, ...(au ? [au.dec] : [])] };
}
// Real decode. Missing ffmpeg is reported, never counted as a pass.
function decode(input, bytes) {
  return new Promise((res) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-nostdin', ...input, '-t', '4', '-f', 'null', '-']);
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), 25000);
    p.stdin.on('error', () => {}); p.stdin.end(bytes);
    p.on('error', () => { clearTimeout(timer); res({ state: 'no-ffmpeg' }); });
    p.on('close', (code, sig) => {
      clearTimeout(timer);
      const v = /Stream.*Video: (\w+)/.exec(err)?.[1]; const au = /Stream.*Audio: (\w+)/.exec(err)?.[1];
      const time = [...err.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
      const sec = time ? time[1] * 3600 + time[2] * 60 + Number(time[3]) : 0;
      res({ state: sec > 0 && (v || au) ? 'decoded' : 'no-decode', v, au, note: sec > 0 ? `${sec.toFixed(1)}s ${[v, au].filter(Boolean).join('+')}` : sig ? 'timeout 25 s' : `exit ${code}`, slow: Boolean(sig) });
    });
  });
}
// The url and headers this client would play, in the order it tries them.
function routes(s) {
  if (surface === 'web') {
    const h = { 'User-Agent': CHROME, Origin: WEB };
    const direct = s.route && s.route.web === 'direct' && s.directUrl;
    return [...(direct ? [['direct', s.directUrl, { ...h, ...(s.route.webReferrer ? { Referer: `${WEB}/` } : {}) }]] : []), ['proxy', s.url, h]];
  }
  const own = s.directHeaders || s.headers || {};
  return [...(s.directUrl ? [['direct', s.directUrl, own]] : []), [s.directUrl || /-proxy\?/.test(s.url) ? 'proxy' : 'url', s.url, s.directUrl ? { 'User-Agent': CLIENT_UA } : { 'User-Agent': CLIENT_UA, ...own }]];
}

const q = new URLSearchParams();
if (a.season) q.set('season', a.season);
if (a.episode) q.set('episode', a.episode);
if (surface === 'web') q.set('client', 'web');
const type = a.type || 'movie';
// First answer, then ?full=1 when it is partial, as both clients do.
async function resolve(full) {
  if (full) q.set('full', '1');
  const t0 = Date.now();
  const r = await fetch(`${API}/api/streams/${a.provider ? `${a.provider}/` : ''}${type}/${a.id}?${q}`,
    { headers: { 'User-Agent': CLIENT_UA }, signal: AbortSignal.timeout(60000) });
  const text = await r.text();
  let d; try { d = JSON.parse(text); } catch { d = { error: `not JSON: ${text.slice(0, 80)}` }; }
  return { status: r.status, ms: Date.now() - t0, d };
}
// Runs one provider file from the current folder (repo root, or the app folder on the VM).
async function fromFile() {
  const mod = createRequire(path.resolve('package.json'))(path.resolve(a.file));
  const fn = Object.keys(mod).find((k) => /^get\w*Streams$/.test(k));
  if (!fn) throw new Error(`${a.file} exports no get...Streams`);
  const t0 = Date.now();
  const rows = await mod[fn](a.id, type, a.season ? Number(a.season) : null, a.episode ? Number(a.episode) : null).catch((e) => ({ error: e.message }));
  const streams = (Array.isArray(rows) ? rows : []).map((s) => ({ provider: path.basename(a.file, '.js'), ...s }));
  return { status: 'file', ms: Date.now() - t0, d: { streams, error: rows && rows.error } };
}
if (a.file && surface === 'web') { console.error('--file: web needs the API routes, use --api with a local API'); process.exit(2); }
let out = a.file ? await fromFile() : await resolve(false);
const firstMs = out.ms; const firstN = (out.d.streams || []).length;
if (!a.provider && out.status === 200 && (out.d.partial || (out.d.providerErrors || []).length)) out = await resolve(true);
const { d } = out;
const all = d.streams || [];
const rows = [];
const seen = new Map();
for (const s of all) { // up to 2 rows per provider, every provider before a second row
  const n = seen.get(s.provider) || 0;
  if (n < 2) { seen.set(s.provider, n + 1); rows.push({ s, n }); }
}
rows.sort((x, y) => x.n - y.n);
const picked = rows.slice(0, MAX).map((x) => x.s);
async function check(s) {
  const r = { surface, provider: s.provider, title: String(s.title || '').replace(/\s+/g, ' ').slice(0, 48), langs: (s.languages || []).join('/') || 'untagged', tries: [] };
  for (const [via, url, headers] of routes(s)) {
    const t0 = Date.now();
    try {
      const { note, decs } = await walk(url, headers);
      const st = (x) => decs.some((k) => k.state === x);
      const silent = !st('no-ffmpeg') && !decs.some((k) => k.au);
      const state = st('no-ffmpeg') ? 'BYTES-ONLY' : decs.some((k) => k.slow) ? 'TIMEOUT' : st('no-decode') || !decs.some((k) => k.v) ? 'NO-DECODE' : silent ? 'NO-AUDIO' : 'PLAYS';
      r.tries.push(`${via}: ${state} ${Date.now() - t0}ms ${note}, decoded ${decs.map((k) => k.note).join(' and ')}`);
      r.state = state; r.via = via;
      if (state === 'PLAYS' || state === 'BYTES-ONLY') break;
    } catch (e) { r.tries.push(`${via}: FAIL ${Date.now() - t0}ms ${String(e.message).slice(0, 110)}${e.cause ? ` (${e.cause.code || e.cause.message}${e.cause.hostname ? ` ${e.cause.hostname}` : ''})` : ''}`); r.state = e.name === 'TimeoutError' ? 'TIMEOUT' : 'FAIL'; }
  }
  return r;
}
const results = [];
// Few rows at a time: parallel rows starve each other on a slow line.
const STOP_AT = Date.now() + (Number(a.budget) || 45) * 1000;
const queue = picked.map((s, i) => [s, i]);
await Promise.all((surface === 'vm' ? [0, 1, 2, 3] : [0, 1]).map(async () => {
  for (let x; (x = queue.shift());) {
    results[x[1]] = Date.now() < STOP_AT ? await check(x[0])
      : { surface, provider: x[0].provider, title: '', langs: (x[0].languages || []).join('/') || 'untagged', state: 'NOT-RUN', tries: ['time budget used: rerun with --provider or --budget'] };
  }
}));
const summary = { surface, api: host(API), id: a.id, provider: a.provider || 'all', http: out.status, firstMs, firstRows: firstN, rows: all.length, checked: picked.length,
  providerErrors: d.providerErrors || [], error: d.error || d.providerError || null, count: Object.fromEntries(['PLAYS', 'BYTES-ONLY', 'NO-AUDIO', 'NO-DECODE', 'FAIL', 'TIMEOUT', 'NOT-RUN'].map((k) => [k, results.filter((r) => r.state === k).length])) };
if (a.json) console.log(JSON.stringify({ summary, results }));
else {
  console.log(`[${surface}] ${JSON.stringify(summary)}`);
  for (const r of results) console.log(`[${surface}] ${r.state.padEnd(10)} ${r.provider} | ${r.langs} | ${r.title}\n      ${r.tries.join('\n      ')}`);
}
process.exit(results.some((r) => r.state === 'PLAYS') ? 0 : 1);
