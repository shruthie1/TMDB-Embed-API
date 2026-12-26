/**
 * Provider admin (/admin/providers): the API calls and the pure rules the
 * page uses. Routes: routes/providerAdmin.js, all under /api/admin/providers,
 * behind the session login. Every write sends `revision` (the one the page
 * read) and `reason`; the server answers 409 REVISION_CONFLICT when someone
 * changed the record in between.
 *
 * Favourites are an admin-only setting: nothing here is shown to viewers.
 */
import { AdminAuthError, isAuthError, toLogin } from './adminApi';

/** An admin API refusal, with the server's code and the fields it named. */
export class ProviderApiError extends Error {
  constructor(status, body) {
    super((body && (body.message || body.error)) || `HTTP ${status}`);
    this.name = 'ProviderApiError';
    this.status = status;
    this.code = (body && body.error) || null;
    this.errors = Array.isArray(body?.errors) ? body.errors : [];
    this.revision = body?.revision;
  }
}

const BASE = '/api/admin/providers';

async function send(method, path, body) {
  const init = { method, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(`${BASE}${path}`, init);
  if (r.status === 401) { toLogin(); throw new AdminAuthError(); }
  const j = await r.json().catch(() => null);
  if (isAuthError(j)) { toLogin(); throw new AdminAuthError(); }
  if (!r.ok || !j || j.success === false) throw new ProviderApiError(r.status, j);
  return j;
}

const enc = encodeURIComponent;
export const providerApi = {
  list: () => send('GET', ''),
  create: (input, reason) => send('POST', '', { ...input, revision: 0, reason }),
  testDraft: (draft, title) => send('POST', '/test', { draft, ...(title ? { title } : {}) }),
  testChanges: (id, changes, title) => send('POST', '/test', { id, changes, ...(title ? { title } : {}) }),
  testSaved: (id, title) => send('POST', `/${enc(id)}/test`, title ? { title } : {}),
  patch: (id, revision, changes, reason) => send('PATCH', `/${enc(id)}`, { revision, reason, changes }),
  remove: (id, revision, reason) => send('DELETE', `/${enc(id)}`, { revision, reason }),
  undo: (id, revision, reason) => send('POST', `/${enc(id)}/undo`, { revision, reason }),
  history: (id) => send('GET', `/${enc(id)}/history`),
};

/** The server's error codes in words. Server text is shown as text, never as HTML. */
export function errorText(e) {
  if (!e) return null;
  const words = {
    REASON_REQUIRED: 'Write a reason (1 to 300 characters).',
    REVISION_CONFLICT: 'Someone changed this provider while you were working. The list is reloaded: check it and try again.',
    INVALID: 'Some fields are not valid. Fix the fields named below.',
    ID_TAKEN: 'This id is in use, or was used before. Pick another id, or undo the delete of the old one.',
    TEST_REQUIRED: 'Run a test first. Turning on needs a passing test of this exact content, less than 24 hours old.',
    SHIPPED_PROVIDER: 'A shipped provider cannot be deleted. Turn it off instead.',
    DELETED: 'This provider is deleted. Undo the delete to change it.',
    NOTHING_TO_UNDO: 'There is no change to undo.',
    PROVIDER_NOT_FOUND: 'The server does not know this provider. Reload the list.',
    BAD_TITLE: 'The test title is not valid.',
    STORE_UNAVAILABLE: 'The database write failed. Nothing was saved. Try again.',
    SAVE_UNKNOWN: 'The database did not answer, so this change may or may not be saved. The list is reloaded: check it before you change anything again.',
    JSON_REQUIRED: 'The request was refused (JSON only).',
    INTERNAL_ERROR: 'The server failed. Nothing may have been saved: reload the list.',
  };
  if (e instanceof ProviderApiError) {
    const w = words[e.code];
    if (w && e.code === 'BAD_TITLE' && e.message && e.message !== e.code) return `${w} ${e.message}`;
    return w || (e.code ? `${e.code} (HTTP ${e.status})` : `HTTP ${e.status}`);
  }
  return e.message || String(e);
}

/** What the storage answer means for the owner, or null when changes are shared. */
export function storageWarning(storage) {
  if (!storage || storage.supabase === 'on') return null;
  if (storage.supabase === 'missing') {
    return 'Changes are saved only on this server: the database tables are missing (the migration is not applied). Other servers do not see them.';
  }
  if (storage.supabase === 'down') return 'The database is not reachable. Changes are saved on this server and sent when it is back.';
  if (storage.supabase === 'unconfigured') return 'The database is not configured. Changes are saved only on this server.';
  return storage.note || 'Changes are saved only on this server.';
}

// ---- turning on -------------------------------------------------------------

/** The undo notice in words, or null. RESTORED_OFF: the content is back, off until a test passes. */
export function undoNoticeText(notice) {
  if (!notice) return null;
  if (notice.code === 'RESTORED_OFF') return 'Restored, but off: this content has no passing test less than 24 hours old. Test it, then turn it on.';
  return notice.message || notice.code || null;
}

/** NetMirror blocks repeated requests: the page warns before its test. */
export const ONE_TEST_ONLY = { netmirror: 'One test only. Repeated requests make NetMirror block us.' };

/**
 * The limits a provider reads (lib/providers/schema.js): data types read
 * budgetMs, stepTimeoutMs and segmentTimeoutMs; code providers read only
 * segmentTimeoutMs. `why` is free text for both.
 */
export function limitKeys(type) {
  return ['embed-hls', 'catalogue-hls', 'linked', 'json-source'].includes(type) ? ['budgetMs', 'stepTimeoutMs', 'segmentTimeoutMs'] : ['segmentTimeoutMs'];
}
export function limitsExample(type) {
  return limitKeys(type).includes('budgetMs') ? '{"budgetMs": 12000, "stepTimeoutMs": 6000, "why": "slow host"}' : '{"segmentTimeoutMs": 20000, "why": "slow segments"}';
}

/** Why "Turn on" is disabled, or null when it may be pressed. */
export function turnOnBlock(p) {
  if (!p || p.deleted) return 'Deleted. Undo the delete first.';
  if (p.state === 'on') return 'Already on.';
  const t = p.lastTest;
  if (!t) return 'Test it first: no test of this exact content yet.';
  if (!t.passed) return 'The last test of this content failed. Fix it and test again.';
  if (!t.videoBytes) return 'The last test read no real video. Test again.';
  if (!t.fresh) return 'The last passing test is older than 24 hours. Test again.';
  return null;
}

// ---- rows -------------------------------------------------------------------

export const STEP_NAME = { resolve: 'Find links', master: 'Master playlist', variant: 'Quality playlist', title: 'Right film', segment: 'Video segment' };

export function healthOf(p) {
  const h = p?.health;
  if (p?.deleted) return { tone: 'off', label: 'Deleted' };
  if (!h) return { tone: 'off', label: 'No data' };
  if (h.quarantined) return { tone: 'bad', label: 'Quarantined' };
  if (h.breakerOpen) return { tone: 'warn', label: 'Breaker open' };
  if (h.misses > 0) return { tone: 'warn', label: `${h.misses} misses in a row` };
  if (h.serving) return { tone: 'ok', label: 'Serving' };
  return { tone: 'off', label: 'Not serving' };
}

export function stateOf(p) {
  if (p?.deleted) return { tone: 'off', label: 'Deleted' };
  if (p?.state === 'on') return { tone: 'ok', label: 'On' };
  if (p?.state === 'testing') return { tone: 'info', label: 'Testing' };
  return { tone: 'off', label: 'Off' };
}

/** Last test in a few words: { tone, label }. */
export function lastTestOf(p, now = Date.now(), rel = (t) => t) {
  const t = p?.lastTest;
  if (!t) return { tone: 'off', label: 'Not tested' };
  const when = t.at ? rel(t.at, now) : '';
  if (t.passed && t.fresh) return { tone: 'ok', label: `Passed ${when}`.trim() };
  if (t.passed) return { tone: 'warn', label: `Passed ${when}, now too old`.trim() };
  const failed = (t.steps || []).find((s) => !s.ok);
  return { tone: 'bad', label: `Failed${failed ? ` at ${(STEP_NAME[failed.step] || failed.step).toLowerCase()}` : ''} ${when}`.trim() };
}

/** Sort: order first (empty last), then label. */
export function sortProviders(list) {
  return [...(list || [])].sort((a, b) => {
    const oa = a.record?.order ?? Infinity;
    const ob = b.record?.order ?? Infinity;
    if (oa !== ob) return oa - ob;
    return String(a.record?.label || a.id).localeCompare(String(b.record?.label || b.id));
  });
}

// ---- test steps in plain words ----------------------------------------------


/** One test step as a sentence. */
export function stepText(s) {
  if (!s) return '';
  const at = s.at ? ` at ${s.at}` : '';
  const status = s.status ? ` (HTTP ${s.status})` : '';
  const err = s.error ? `: ${s.error}` : '';
  switch (s.step) {
    case 'resolve':
      return s.ok
        ? `Found ${s.rows} playable link${s.rows === 1 ? '' : 's'}${s.ms != null ? ` in ${(s.ms / 1000).toFixed(1)} s` : ''}.`
        : `Found no playable link${err || '.'}`;
    case 'master':
      if (!s.ok) return `Could not read the master playlist${at}${status}${err}.`;
      if (s.note) return `Read the link${at}: ${s.note}.`;
      return `Read the master playlist${at}: ${s.variants ?? 0} qualit${s.variants === 1 ? 'y' : 'ies'}${s.languages?.length ? `, audio ${s.languages.join(', ')}` : ', no audio languages named'}.`;
    case 'variant':
      if (s.note) return `Quality playlist: ${s.note}.`;
      return s.ok
        ? `Read the quality playlist${at}${s.seconds ? `: ${Math.round(s.seconds / 60)} min listed` : ''}.`
        : `Could not read the quality playlist${at}${status}${err || ': no segment listed'}.`;
    case 'title':
      if (s.verdict === 'mismatch') return `Wrong film: the playlist runs ${s.rowMinutes} min, TMDB says ${s.tmdbMinutes} min.`;
      if (s.verdict === 'unknown') return `Right film not checked${s.note ? `: ${s.note}` : s.error ? `: ${s.error}` : ''}.`;
      return `Right film: the playlist runs ${s.rowMinutes ?? '?'} min, TMDB says ${s.tmdbMinutes ?? '?'} min.`;
    case 'segment':
      return s.video
        ? `Read one segment${at}: ${s.bytes} bytes of real video.`
        : `One segment${at} is not video${status}${err}${s.bytes != null ? ` (${s.bytes} bytes)` : ''}.`;
    default:
      return `${s.step}: ${s.ok ? 'ok' : 'failed'}${err}`;
  }
}

/** The test advice in words, or null. */
export function adviceText(a) {
  if (!a) return null;
  if (typeof a === 'string') return a;
  if (a.needsProxy) return `Needs the proxy on the web: ${a.note || 'a browser cannot send the headers'}${a.reason ? ` (reason: ${a.reason})` : ''}.`;
  return `Plays direct: ${a.note || 'no headers needed'}.`;
}

// ---- the form ---------------------------------------------------------------

export const TYPE_INFO = {
  'embed-hls': 'One embed page holds the playlist address. A pattern finds it in the page.',
  'catalogue-hls': 'A catalogue keyed on the TMDB id gives the playlist address directly.',
  linked: 'A page lists other servers; one of them, found by name, gives the link.',
  'json-source': 'The answer is JSON (or JSON inside a page). The record names where the links, languages and subtitles are.',
};

/**
 * Source fields per data type (lib/providers/schema.js SOURCE). `example` is
 * the filled example shown when the type is picked. Fields not listed here go
 * in "More source fields" as JSON.
 */
export const SOURCE_FIELDS = {
  'embed-hls': [
    { key: 'base', kind: 'url', label: 'Site address', required: true, hint: 'https only. Templates use it as {base}.', example: 'https://embed.example.com' },
    { key: 'pageUrls', kind: 'templates', label: 'Embed page', required: true, hint: 'Placeholders: {base} {tmdb} {imdb} {season} {episode} {key}.',
      example: { movie: '{base}/embed/movie/{tmdb}', tv: '{base}/embed/tv/{tmdb}/{season}/{episode}' } },
    { key: 'hlsPatterns', kind: 'patterns', label: 'Playlist patterns', hint: 'One per line. Group 1 is the playlist address.',
      example: ['file:\\s*"(https:[^"]+\\.m3u8[^"]*)"'] },
    { key: 'userAgent', kind: 'text', label: 'User-Agent', hint: 'Optional. The links are bound to it.', example: '' },
  ],
  'catalogue-hls': [
    { key: 'catalogue', kind: 'url', label: 'Catalogue address', required: true, hint: 'https only. Entry templates use it as {base}.', example: 'https://catalogue.example.com/api' },
    { key: 'base', kind: 'url', label: 'Player site', required: true, hint: 'Headers use it as {base}.', example: 'https://player.example.com' },
    { key: 'entryUrls', kind: 'templates', label: 'Entry', required: true, hint: 'Placeholders: {base} {tmdb} {imdb} {season} {episode}.',
      example: { movie: '{base}/movie/{tmdb}', tv: '{base}/tv/{tmdb}/{season}/{episode}' } },
    { key: 'masterHeaders', kind: 'headers', label: 'Playlist headers', hint: 'One per line, "Name: value". No Cookie or Authorization.',
      example: { Referer: '{base}/' } },
    { key: 'rejectLinkPatterns', kind: 'patterns', label: 'Reject link patterns', hint: 'One per line. A matching link is not a playlist.', example: [] },
    { key: 'userAgent', kind: 'text', label: 'User-Agent', hint: 'Optional.', example: '' },
  ],
  linked: [
    { key: 'base', kind: 'url', label: 'Embed site address', required: true, hint: 'https only. Templates use it as {base}.', example: 'https://links.example.com' },
    { key: 'directUrls', kind: 'templates', label: 'Direct link', required: true, hint: 'Placeholders: {base} {tmdb} {imdb} {season} {episode} {key}.',
      example: { movie: '{base}/embed/movie/{imdb}', tv: '{base}/embed/tv/{tmdb}/{season}/{episode}' } },
    { key: 'linkFinderServer', kind: 'pattern', label: 'Server name on the listing page', required: true, hint: 'A pattern, any case.', example: '^example mirror$' },
    { key: 'keyParam', kind: 'text', label: 'Key field', hint: 'Optional. The query field that holds {key}.', example: '' },
    { key: 'listedPattern', kind: 'pattern', label: 'Listed pattern', hint: 'Optional. Matches only when the site lists the title.', example: '' },
  ],
  'json-source': [
    { key: 'base', kind: 'url', label: 'Site address', required: true, hint: 'https only. Templates use it as {base}.', example: 'https://api.example.com' },
    { key: 'requestUrls', kind: 'templates', label: 'Request', required: true, hint: 'Placeholders: {base} {tmdb} {imdb} {season} {episode} {timestamp}.',
      example: { movie: '{base}/movie?tmdb={tmdb}', tv: '{base}/tv?tmdb={tmdb}&s={season}&e={episode}' } },
    { key: 'requestHeaders', kind: 'headers', label: 'Request headers', hint: 'One per line, "Name: value". No Cookie or Authorization.', example: { Accept: 'application/json' } },
    { key: 'playbackHeaders', kind: 'headers', label: 'Playback headers', hint: 'Optional. Empty means the player sends none.', example: {} },
  ],
};

/**
 * The rest of a new record for a type, shown in "More source fields" as JSON
 * (lib/providers/schema.js and providers/types/json-source.js check it).
 */
const SOURCE_EXTRA_EXAMPLE = {
  'json-source': {
    engine: 1,
    accepts: { movie: true, tv: true, id: 'tmdb' },
    extract: { from: 'json' },
    pick: { item: '' },
    output: 'files',
    fields: { list: 'files', url: 'url', quality: 'quality', language: 'lang' },
    statuses: { notListed: [404], throttled: [429], expired: [] },
  },
};

export const PROXY_REASON_WORDS = {
  referer_required: 'Needs a Referer header',
  user_agent_bound: 'Bound to a User-Agent',
  cors_blocked: 'No CORS header',
  ip_bound: 'Bound to the server address',
  needs_repackaging: 'Needs repackaging',
};

/** Form values (all strings and booleans) from a source object. */
export function sourceToForm(type, source = {}) {
  const fields = SOURCE_FIELDS[type] || [];
  const out = {};
  const rest = { ...(source || {}) };
  for (const f of fields) {
    const v = source?.[f.key];
    delete rest[f.key];
    if (f.kind === 'templates') { out[`${f.key}.movie`] = v?.movie || ''; out[`${f.key}.tv`] = v?.tv || ''; }
    else if (f.kind === 'patterns') out[f.key] = Array.isArray(v) ? v.join('\n') : '';
    else if (f.kind === 'headers') out[f.key] = v ? Object.entries(v).map(([k, x]) => `${k}: ${x}`).join('\n') : '';
    else out[f.key] = v == null ? '' : String(v);
  }
  out.extra = Object.keys(rest).length ? JSON.stringify(rest, null, 2) : '';
  return out;
}

/** A form error the page found itself, shaped like a server field error. */
export class FormError extends Error {
  constructor(field, error) { super(error); this.name = 'FormError'; this.field = field; this.error = error; }
}

export const exampleSource = (type) => ({
  ...Object.fromEntries((SOURCE_FIELDS[type] || []).map((f) => [f.key, f.example])),
  ...(SOURCE_EXTRA_EXAMPLE[type] || {}),
});

/**
 * The source object from form values. Empty optional fields are left out.
 * Throws { field, error } for text the page can check itself (bad JSON, a
 * header line without a colon); the server checks everything else.
 */
export function formToSource(type, form) {
  const out = {};
  for (const f of SOURCE_FIELDS[type] || []) {
    if (f.kind === 'templates') {
      const movie = (form[`${f.key}.movie`] || '').trim();
      const tv = (form[`${f.key}.tv`] || '').trim();
      if (movie || tv) out[f.key] = { ...(movie ? { movie } : {}), ...(tv ? { tv } : {}) };
    } else if (f.kind === 'patterns') {
      const lines = String(form[f.key] || '').split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length) out[f.key] = lines;
    } else if (f.kind === 'headers') {
      const lines = String(form[f.key] || '').split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length) {
        const h = {};
        for (const l of lines) {
          const i = l.indexOf(':');
          if (i < 1) throw new FormError(`source.${f.key}`, `"${l}" needs the form Name: value`);
          h[l.slice(0, i).trim()] = l.slice(i + 1).trim();
        }
        out[f.key] = h;
      }
    } else {
      const v = String(form[f.key] || '').trim();
      if (v) out[f.key] = v;
    }
  }
  const extra = String(form.extra || '').trim();
  if (extra) {
    let x;
    try { x = JSON.parse(extra); } catch { x = null; }
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new FormError('source.extra', 'More source fields must be a JSON object');
    Object.assign(out, x);
  }
  return out;
}

/** Common editable fields from a record, as form values. */
export function commonToForm(r = {}) {
  return {
    label: r.label || '',
    group: r.group || '',
    order: r.order == null ? '' : String(r.order),
    favourite: Boolean(r.favourite),
    proxyWeb: Boolean(r.needsProxy?.web),
    proxyApk: Boolean(r.needsProxy?.apk),
    proxyCode: r.proxyReason?.code || '',
    proxyNote: r.proxyReason?.note || '',
    surfServer: r.surfaces?.server !== false,
    surfWeb: r.surfaces?.web !== false,
    surfApk: r.surfaces?.apk !== false,
    limits: r.limits ? JSON.stringify(r.limits) : '',
  };
}

/** The common fields as the API wants them. `order` text that is not a number goes through, so the server names it. */
export function formToCommon(f) {
  const order = String(f.order ?? '').trim();
  const proxied = f.proxyWeb || f.proxyApk;
  const lt = String(f.limits || '').trim();
  let limits = null;
  if (lt) {
    try { limits = JSON.parse(lt); } catch { limits = undefined; }
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new FormError('limits', 'Limits must be a JSON object, for example {"segmentTimeoutMs": 20000}');
  }
  return {
    label: String(f.label || '').trim(),
    group: String(f.group || '').trim() || null,
    order: order === '' ? null : (/^\d+$/.test(order) ? Number(order) : order),
    favourite: Boolean(f.favourite),
    needsProxy: { web: Boolean(f.proxyWeb), apk: Boolean(f.proxyApk) },
    proxyReason: proxied && f.proxyCode ? { code: f.proxyCode, ...(String(f.proxyNote || '').trim() ? { note: String(f.proxyNote).trim() } : {}) } : null,
    surfaces: { server: Boolean(f.surfServer), web: Boolean(f.surfWeb), apk: Boolean(f.surfApk) },
    limits,
  };
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Only the fields that differ from the record: the PATCH `changes`. */
export function diffChanges(record, next) {
  const out = {};
  for (const [k, v] of Object.entries(next)) {
    if (k === 'surfaces') {
      const cur = { server: record.surfaces?.server !== false, web: record.surfaces?.web !== false, apk: record.surfaces?.apk !== false };
      if (!same(cur, v)) out[k] = v;
    } else if (k === 'needsProxy') {
      const cur = { web: Boolean(record.needsProxy?.web), apk: Boolean(record.needsProxy?.apk) };
      if (!same(cur, v)) out[k] = v;
    } else if (k === 'favourite') {
      if (Boolean(record.favourite) !== v) out[k] = v;
    } else if (k === 'proxyReason') {
      const cur = record.proxyReason ? { code: record.proxyReason.code, ...(record.proxyReason.note ? { note: record.proxyReason.note } : {}) } : null;
      if (!same(cur, v)) out[k] = v;
    } else if (!same(record[k] ?? null, v)) out[k] = v;
  }
  return out;
}

/** Which fields a history row changed, as names. */
export function changedFields(row) {
  const a = row?.before?.changes || {};
  const b = row?.after?.changes || {};
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !same(a[k], b[k]));
  if (Boolean(row?.before?.deletedAt) !== Boolean(row?.after?.deletedAt)) keys.push(row?.after?.deletedAt ? 'deleted' : 'restored');
  return keys;
}

export const ACTION_WORDS = { create: 'Created', update: 'Changed', delete: 'Deleted', undo: 'Undone' };

/** Default test title: RRR (579974), the server's default too. */
export const DEFAULT_TEST_TITLE = { tmdbId: '579974', type: 'movie', season: '', episode: '' };

/** The test title for the API, or null for the server default. */
export function titleForApi(t) {
  if (!t) return null;
  const out = { tmdbId: String(t.tmdbId || '').trim(), type: t.type === 'tv' ? 'tv' : 'movie' };
  if (out.type === 'tv') { out.season = Number(t.season); out.episode = Number(t.episode); }
  if (!out.tmdbId) return null;
  return out;
}

// ---- settings of a shipped provider (lib/providers/configFields.js) -----------

/** A setting's value as form state: lists as arrays of text, numbers as text. */
export function settingToForm(s, v = s.value) {
  if (s.kind === 'mirrors') return (Array.isArray(v) ? v : []).map((m) => ({ api: m?.api || '', player: m?.player || '' }));
  if (s.kind === 'origins' && !s.single) return (Array.isArray(v) ? v : []).map(String);
  if (s.kind === 'ms') return v === undefined || v === null ? '' : String(v);
  return v === undefined || v === null ? '' : String(v);
}

/** Form state back to the value the server checks. Empty list rows are dropped. */
export function formToSetting(s, f) {
  if (s.kind === 'mirrors') return f.map((m) => ({ api: m.api.trim(), player: m.player.trim() })).filter((m) => m.api || m.player);
  if (s.kind === 'origins' && !s.single) return f.map((x) => x.trim()).filter(Boolean);
  if (s.kind === 'ms') return /^\d+$/.test(String(f).trim()) ? Number(String(f).trim()) : String(f).trim();
  return String(f).trim();
}

/** The form state of every editable part of a shipped provider. */
export function shippedToForm(p) {
  const r = p?.record || {};
  const settings = {};
  for (const s of p?.settings || []) settings[s.key] = { value: settingToForm(s), reset: false };
  return {
    label: r.label || '', group: r.group || '', order: r.order ?? '', favourite: Boolean(r.favourite),
    needsProxy: { web: Boolean(r.needsProxy?.web), apk: Boolean(r.needsProxy?.apk) },
    proxyCode: r.proxyReason?.code || '', proxyNote: r.proxyReason?.note || '',
    limits: Object.fromEntries(limitKeys(r.type).map((k) => [k, r.limits?.[k] ?? ''])),
    limitsWhy: r.limits?.why || '',
    hostRoutes: (r.hostRoutes || []).map((e) => (e.host ? { host: e.host, web: Boolean(e.needsProxy?.web), apk: Boolean(e.needsProxy?.apk), why: e.why || '', webReferrer: e.webReferrer || '', fixed: null } : { fixed: e })),
    settings,
  };
}

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The PATCH body of a shipped provider: only what differs from the live record.
 * A setting put back to shipped is sent as null; the server keeps no copy of it.
 */
export function shippedChanges(p, f) {
  const r = p?.record || {};
  const out = {};
  if (f.label.trim() !== (r.label || '')) out.label = f.label.trim();
  const group = f.group.trim() || null;
  if (group !== (r.group ?? null)) out.group = group;
  const order = String(f.order).trim() === '' ? null : Number(f.order);
  if (order !== (r.order ?? null)) out.order = order;
  if (f.favourite !== Boolean(r.favourite)) out.favourite = f.favourite;
  if (f.needsProxy.web !== Boolean(r.needsProxy?.web) || f.needsProxy.apk !== Boolean(r.needsProxy?.apk)) out.needsProxy = { ...f.needsProxy };
  const reason = f.proxyCode ? { code: f.proxyCode, note: f.proxyNote.trim() || f.proxyCode } : null;
  if ((f.needsProxy.web || f.needsProxy.apk) && !sameJson(reason, r.proxyReason ? { code: r.proxyReason.code, note: r.proxyReason.note || r.proxyReason.code } : null)) out.proxyReason = reason;
  const limits = {};
  for (const [k, v] of Object.entries(f.limits)) if (String(v).trim() !== '') limits[k] = Number(v);
  if (Object.keys(limits).length && f.limitsWhy.trim()) limits.why = f.limitsWhy.trim();
  const nextLimits = Object.keys(limits).length ? limits : null;
  if (!sameJson(nextLimits, r.limits ?? null)) out.limits = nextLimits;
  const routes = f.hostRoutes.map((e) => (e.fixed ? e.fixed : { host: e.host.trim().toLowerCase(), needsProxy: { web: e.web, apk: e.apk },
    ...(e.webReferrer ? { webReferrer: e.webReferrer } : {}), ...(e.why.trim() ? { why: e.why.trim() } : {}) })).filter((e) => e.host !== '' || e.hostPattern || e.pathPattern);
  if (!sameJson(routes, r.hostRoutes || [])) out.hostRoutes = routes;
  for (const s of p?.settings || []) {
    const st = f.settings[s.key];
    if (!st) continue;
    if (st.reset) { if (s.edited) (out[s.in] ||= {})[s.key] = null; continue; }
    const v = formToSetting(s, st.value);
    if (!sameJson(v, s.value)) (out[s.in] ||= {})[s.key] = v;
  }
  return out;
}

/** True when a change needs a passing test before it reaches viewers of a running provider. */
export function changesContent(changes) {
  return Object.keys(changes || {}).some((k) => !['label', 'group', 'order', 'favourite', 'state'].includes(k));
}

/** The address a provider uses now: a self-heal value first, then the saved one. */
export function inUseOf(p) {
  const s = (p?.settings || []).find((x) => ['origins', 'endpoint', 'mirrors'].includes(x.kind));
  if (!s) return null;
  const pickOne = (v) => (Array.isArray(v) ? (typeof v[0] === 'string' ? v[0] : v[0]?.api) : v);
  const healed = s.healed ? pickOne(s.healed.value) : null;
  const v = healed || pickOne(s.value);
  if (!v) return null;
  let host = String(v);
  try { host = new URL(String(v)).host; } catch { /* keep the text */ }
  return { host, healed: Boolean(healed), label: s.label };
}

/** Health in words from what the server keeps: last good answer, last error, breaker. */
export function healthLines(p, now = Date.now(), rel = (t) => String(t)) {
  const h = p?.health;
  if (!h || p?.deleted) return [];
  const out = [];
  out.push(h.lastOkAt ? `Last good answer ${rel(h.lastOkAt, now)}` : 'No good answer on record');
  if (h.lastError && (!h.lastOkAt || h.misses > 0)) out.push(`Last error: ${h.lastError}`);
  if (h.breakerOpen && h.breakerUntil) out.push(`Skipped until ${new Date(h.breakerUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} after ${h.misses} misses`);
  return out;
}
