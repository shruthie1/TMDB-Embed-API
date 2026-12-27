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
import { languageKey, languageName } from './subtitles';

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
    if (w && ['BAD_TITLE', 'TEST_REQUIRED'].includes(e.code) && e.message && e.message !== e.code) return `${w} ${e.message}`;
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
  if (t.film !== undefined) return testGate(t, { acceptsTv: p.record?.source?.accepts?.tv, checkFresh: true });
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
  if (t.film !== undefined) {
    const part = !t.film?.passed ? 'film' : t.series && !t.series.passed ? 'series' : null;
    return { tone: 'bad', label: `Failed${part ? ` (${part})` : ''} ${when}`.trim() };
  }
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


/** A step's name; the title check of a series is about the episode. */
export const stepName = (step, kind) => (step === 'title' && kind === 'tv' ? 'Right episode' : STEP_NAME[step] || step);

// Why the title check did not run, from the server's note (lib/providers/adminTest.js).
const TITLE_NOT_CHECKED = [
  [/^series\b/i, 'only films are compared with the TMDB length'],
  [/^single file\b/i, 'the link is one file, with no playlist length to compare'],
];

/**
 * One test step as a sentence. `kind`: 'movie' or 'tv', the title tested.
 *   stepText({ step: 'title', verdict: 'unknown', note: 'series: runtime not compared' }, { kind: 'tv' })
 *   -> 'Not checked: only films are compared with the TMDB length.'
 */
export function stepText(s, { kind } = {}) {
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
      return `Read the master playlist${at}: ${s.variants ?? 0} qualit${s.variants === 1 ? 'y' : 'ies'}${s.languages?.length ? `, audio ${audioLanguages(s.languages).join(', ')}` : ', no audio languages named'}.`;
    case 'variant':
      if (s.note) return `Quality playlist: ${s.note}.`;
      return s.ok
        ? `Read the quality playlist${at}${s.seconds ? `: ${Math.round(s.seconds / 60)} min listed` : ''}.`
        : `Could not read the quality playlist${at}${status}${err || ': no segment listed'}.`;
    case 'title':
      if (s.verdict === 'mismatch') return `Wrong film: the playlist runs ${s.rowMinutes} min, TMDB says ${s.tmdbMinutes} min.`;
      if (s.verdict === 'unknown') {
        const known = s.note && TITLE_NOT_CHECKED.find(([re]) => re.test(s.note));
        if (known) return `Not checked: ${known[1]}.`;
        if (s.error) return `Not checked: the length could not be read (${s.error}).`;
        return `Not checked${s.note ? `: ${s.note}` : kind === 'tv' ? ': only films are compared with the TMDB length' : ''}.`;
      }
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
 * Catalogue pages a linked record can name (lib/media/cataloguePage.js NAMES;
 * the server rejects any other value).
 */
export const CATALOGUE_PAGES = Object.freeze([{ value: 'multimovies', label: 'MultiMovies' }]);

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
    { key: 'cataloguePage', kind: 'choice', label: 'Listing page', required: true, hint: 'The catalogue page that lists the servers.',
      options: CATALOGUE_PAGES, example: 'multimovies' },
    { key: 'keyParam', kind: 'text', label: 'Key field', hint: 'Optional. The query field that holds {key}.', example: '' },
    { key: 'listedPattern', kind: 'pattern', label: 'Listed pattern', hint: 'Optional. Matches only when the site lists the title.', example: '' },
  ],
};


/** A new json-source record opens with engine 2 and one request (spec 7). */
export const JSON_SOURCE_EXAMPLE = Object.freeze({
  engine: 2,
  accepts: { movie: true, tv: true, id: 'tmdb' },
  base: 'https://api.example.com',
  requests: [{ name: 'main', method: 'GET', url: { movie: '{base}/movie?tmdb={tmdb}', tv: '{base}/tv?tmdb={tmdb}&s={season}&e={episode}' }, headers: { Accept: 'application/json' } }],
  pick: { item: '', titleId: 'tmdb_id' },
  output: 'files',
  fields: { list: 'files', url: 'url', quality: 'quality', language: 'lang' },
  statuses: { notListed: [404], throttled: [429], expired: [] },
});

export const PROXY_REASON_WORDS = {
  referer_required: 'Needs a Referer header',
  user_agent_bound: 'Bound to a User-Agent',
  cors_blocked: 'No CORS header',
  ip_bound: 'Bound to the server address',
  needs_repackaging: 'Needs repackaging',
};

/** Form values (all strings and booleans) from a source object. */
export function sourceToForm(type, source = {}) {
  if (type === 'json-source') return jsonSourceToForm(source);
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

export const exampleSource = (type) => (type === 'json-source' ? JSON_SOURCE_EXAMPLE
  : Object.fromEntries((SOURCE_FIELDS[type] || []).map((f) => [f.key, f.example])));

/**
 * The source object from form values. Empty optional fields are left out.
 * Throws { field, error } for text the page can check itself (bad JSON, a
 * header line without a colon); the server checks everything else.
 */
export function formToSource(type, form) {
  if (type === 'json-source') return formToJsonSource(form);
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
  // The untouched default goes as no title: the server then tests its default film and, for a
  // json-source that serves series, its series test title too (docs/provider-engine-spec.md section 7).
  if (['tmdbId', 'type', 'season', 'episode'].every((k) => String(t[k] ?? '') === String(DEFAULT_TEST_TITLE[k]))) return null;
  const out = { tmdbId: String(t.tmdbId || '').trim(), type: t.type === 'tv' ? 'tv' : 'movie' };
  if (out.type === 'tv') { out.season = Number(t.season); out.episode = Number(t.episode); }
  if (!out.tmdbId) return null;
  return out;
}

// ---- server field errors in the form's own words ------------------------------
//
// The server names a field by its path in the record ("source.requests.0.url.movie")
// and words the rule for a developer ("must match ^[a-z0-9]{2,30}$"). The owner
// reads neither: the form shows the field's own label and the rule in plain words.

const TOP_WORDS = {
  id: 'Id', label: 'Label', group: 'Group', order: 'Order', favourite: 'Favourite', surfaces: 'Runs on', state: 'State', type: 'Data type',
  needsProxy: 'Needs the proxy', proxyReason: 'Proxy reason', limits: 'Time limits', checks: 'Length check', hostRoutes: 'Host routes',
  source: 'Source', config: 'Settings', changes: 'Changes',
};
const LIMIT_WORDS = { budgetMs: 'Whole search', stepTimeoutMs: 'Each request', segmentTimeoutMs: 'Each video segment', cooldownMs: 'Wait after a failure', why: 'Why these limits' };
const STEP_PART_WORDS = { url: 'address', name: 'name', method: 'method', headers: 'headers', body: 'body', choose: 'conditions', take: 'values to take' };
const JS_SOURCE_WORDS = {
  engine: 'Engine', accepts: 'What it serves', base: 'Site address', requestUrls: 'Request', requestHeaders: 'Request headers', requests: 'Steps',
  pick: 'Pick', output: 'Answer gives', fields: 'Links', fileKind: 'File kind', originalAudio: 'Original audio words', playbackHeaders: 'Playback headers',
  subtitles: 'Subtitles', statuses: 'Answers', expiry: 'Link expiry', secrets: 'Secrets', hooks: 'Hooks', extract: 'Answer is',
};
const JS_SUB_WORDS = {
  pick: { item: 'Item path', titleId: 'Title id path', episodes: 'Episodes' },
  fields: { list: 'List of links', each: 'Inner list in each item', url: 'Link', quality: 'Quality', language: 'Language', codec: 'Codec', kind: 'Kind',
    mode: 'Audio mode', label: 'Label', languageValue: 'Fixed language', urlBase: 'Relative links resolve against', parent: 'From the outer item' },
  subtitles: { list: 'Subtitle list', idPrefix: 'Id prefix', urlBase: 'Relative subtitle links resolve against' },
  statuses: { notListed: 'Not listed (HTTP)', throttled: 'Too many requests (HTTP)', expired: 'Link expired (HTTP)' },
  expiry: { param: 'Expiry field', addSec: 'Seconds to add' },
  accepts: { movie: 'films', tv: 'series', id: 'Id it uses' },
};
const PART_WORDS = { movie: 'film', tv: 'series', web: 'web', apk: 'app', host: '', needsProxy: 'web or app route', why: 'why', webReferrer: 'referrer', note: 'note', code: '' };
const camelWords = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
const partWord = (k) => (/^\d+$/.test(k) ? `line ${Number(k) + 1}` : PART_WORDS[k] ?? camelWords(k));
const joinParts = (head, rest) => [head, ...rest.map(partWord).filter(Boolean)].filter(Boolean).join(', ');

/**
 * A server field path as the form names it.
 *   fieldName('source.requests.0.url.movie', 'json-source') -> 'Step 1 address, film'
 *   fieldName('source.pageUrls.tv', 'embed-hls')            -> 'Embed page, series'
 *   fieldName('hostRoutes.1.host')                          -> 'Host 2'
 */
export function fieldName(path, type) {
  const [top, ...rest] = String(path || '').split('.').filter((x) => x !== '');
  if (!top) return '';
  if (top === 'hostRoutes' && /^\d+$/.test(rest[0] || '')) return joinParts(`Host ${Number(rest[0]) + 1}`, rest.slice(1));
  if (top === 'limits' && rest.length) return joinParts(LIMIT_WORDS[rest[0]] || camelWords(rest[0]), rest.slice(1));
  if (top === 'proxyReason' && rest[0] === 'note') return 'Proxy note';
  if (top !== 'source' || !rest.length) return joinParts(TOP_WORDS[top] || camelWords(top), rest);
  const [k, ...more] = rest;
  if (type === 'json-source' || !SOURCE_FIELDS[type]) {
    if (k === 'requests' && /^\d+$/.test(more[0] || '')) {
      const step = `Step ${Number(more[0]) + 1}`;
      if (!more[1]) return step;
      return joinParts(`${step} ${STEP_PART_WORDS[more[1]] || camelWords(more[1])}`, more.slice(2));
    }
    if (k === 'requestUrls' && (more[0] === 'movie' || more[0] === 'tv')) return more[0] === 'movie' ? 'Film request' : 'Series request';
    const sub = JS_SUB_WORDS[k]?.[more[0]];
    if (sub) return joinParts(k === 'accepts' && more[0] !== 'id' ? `Serves ${sub}` : sub, more.slice(1));
    const head = JS_SOURCE_WORDS[k] || (SOURCE_FIELDS[type] || []).find((f) => f.key === k)?.label || camelWords(k);
    return joinParts(head, more);
  }
  const fd = SOURCE_FIELDS[type].find((f) => f.key === k);
  return joinParts(fd ? fd.label : k === 'extra' ? 'More source fields' : camelWords(k), more);
}

// Server rule texts (lib/providers/schema.js, providers/types/jsonSource2.js) in plain words.
const PLAIN_RULES = [
  [/^must match \^\[a-z0-9\]\{2,30\}\$$/, 'use 2 to 30 small letters (a to z) or digits, with no spaces'],
  [/^must start with \{base\}, \{v\.<name>\} or https:\/\/$/, 'start it with {base}, a value from an earlier step, or https://'],
  [/^must start with \{base\} or https:\/\/$/, 'start it with {base} or https://'],
  [/^required$/, 'fill this in'],
  [/^required: requests or requestUrls$/, 'add at least one request'],
  [/^required: accepts\.movie is true$/, 'fill this in: this provider serves films'],
  [/^required: accepts\.tv is true$/, 'fill this in: this provider serves series'],
  [/^required for POST$/, 'fill this in: a POST request needs a body'],
  [/^only with POST$/, 'only a POST request has a body'],
  [/^unknown field$/, 'this type has no such field'],
  [/^unknown or fixed field$/, 'this field cannot be changed'],
  [/^a shipped provider has this id$/, 'a shipped provider uses this id: pick another'],
  [/^one of: .*$/, 'pick one from the list'],
  [/^needsProxy true needs a reason.*$/, 'pick why the proxy is needed'],
  [/^web and apk, true or false$/, 'pick direct or the proxy for web and for the app'],
  [/^does not compile: (.*)$/, 'this pattern has a mistake ($1)'],
  [/^pattern is too slow on hostile text$/, 'this pattern can hang on some pages: make it simpler'],
  [/^looks like a secret.*$/, 'this looks like a secret: add it under Secrets and use {secret.name} here'],
  [/^looks like it holds a secret$/, 'this looks like a secret: add it under Secrets and use {secret.name} here'],
  [/^this name does not resolve \(no DNS answer\)$/, 'this site name does not exist (no DNS answer)'],
  [/^not a public address$/, 'this is a private or local address: use a public site'],
  [/^not with engine 2: set limits\.\w+.*$/, 'engine 2 does not read this here: use Time limits'],
  [/^a step before the last needs choose or take$/, 'a step before the last must pass a value on: fill in its conditions or values to take'],
  [/^'GET' or 'POST'$/, 'pick GET or POST'],
  [/^'files' or 'master'$/, 'pick files or master'],
  [/^'tmdb' or 'imdb'$/, 'pick TMDB or IMDb'],
  [/^unknown placeholder:? \{([^}]+)\} in template .*$/, 'there is no {$1} placeholder'],
  [/^a dotted path of field names, like data\.items$/, 'a path of field names joined by dots, like data.items'],
];

/** A server rule text in plain words, ending with a full stop. */
export function plainError(text) {
  let t = String(text || '').trim();
  for (const [re, words] of PLAIN_RULES) if (re.test(t)) { t = t.replace(re, words); break; }
  return t && !/[.!?]$/.test(t) ? `${t}.` : t;
}

/**
 * An error as the form shows it. Next to its field (`at` is that field's path):
 * the part of the path below the field, then the rule. In a list (no `at`): the
 * field's own name, then the rule.
 *   errorWords({ field: 'id', error: 'must match ^[a-z0-9]{2,30}$' })
 *     -> 'Id: use 2 to 30 small letters (a to z) or digits, with no spaces.'
 *   errorWords({ field: 'source.requests.0.url.movie', error: … }, { at: 'source.requests.0.url', type: 'json-source' }) -> 'Film: start it with …'
 */
export function errorWords(e, { at, type } = {}) {
  const rule = plainError(e?.error);
  const field = String(e?.field || '');
  // A list section (host routes) names each row the way the form does: "Host 2".
  if (at === undefined || (at === 'hostRoutes' && field !== at)) {
    const name = fieldName(field, type);
    return name ? `${name}: ${rule}` : rule;
  }
  const below = field.startsWith(`${at}.`) ? field.slice(at.length + 1).split('.') : [];
  const words = below.map(partWord).filter(Boolean).join(', ');
  const head = words ? `${words[0].toUpperCase()}${words.slice(1)}: ` : '';
  return `${head}${rule}`;
}

// ---- what a test plays --------------------------------------------------------

/** The server's series test title (lib/providers/adminTest.js DEFAULT_SERIES): Dhootha S1E1, a Telugu series. */
export const DEFAULT_SERIES_TITLE = Object.freeze({ tmdbId: '200946', type: 'tv', season: 1, episode: 1, name: 'Dhootha' });

/**
 * The titles a test with no title of its own plays, as the server picks them
 * (adminTest.js needFor): a custom json-source plays the film unless it serves
 * series only, and the series when it serves series. Others play the film.
 */
export function testParts(p) {
  const r = p?.record || {};
  if (p?.custom && r.type === 'json-source') {
    const acc = (r.source && r.source.accepts) || {};
    const series = acc.tv === true;
    return { film: acc.movie !== false || !series, series };
  }
  return { film: true, series: false };
}

/** The test drawer's first line: what the test plays and what it reads. */
export function testPlanText(p) {
  const { film, series } = testParts(p);
  const s = DEFAULT_SERIES_TITLE;
  const filmWords = `the film RRR (TMDB ${DEFAULT_TEST_TITLE.tmdbId})`;
  const seriesWords = `the series ${s.name} S${s.season}E${s.episode} (TMDB ${s.tmdbId})`;
  const reads = 'For each it finds links and reads the playlists and one video segment. For the film it also checks the length against TMDB. It saves nothing except the result.';
  if (film && series) return `With the title as it is, the test plays two titles through this provider: ${filmWords} and ${seriesWords}. Another title plays only that title. ${reads}`;
  if (series) return `With the title as it is, the test plays ${seriesWords}. Another title plays only that title. ${reads}`;
  return `The test plays one title through this provider: it finds links, reads the playlists, checks the film length and reads one video segment. It saves nothing except the result.`;
}

// ---- host routes: direct by default, the proxy only by choice --------------------

/** Text of a route field ('' for none). Declared here: `txt` below is a const. */
function routeText(v) { return v === undefined || v === null ? '' : String(v); }

/** A new host route row: direct on web and in the app. */
export const blankRoute = () => ({ host: '', web: false, apk: false, why: '', webReferrer: '', fixed: null });

/** Stored host routes as form rows; a pattern entry stays as stored. */
export const routesToForm = (list) => (Array.isArray(list) ? list : []).map((e) => (e && e.host !== undefined
  ? { host: routeText(e.host), web: Boolean(e.needsProxy?.web), apk: Boolean(e.needsProxy?.apk), why: routeText(e.why), webReferrer: routeText(e.webReferrer), fixed: null }
  : { fixed: e }));

/** Form rows back to host routes, blank hosts left out. */
export const formToRoutes = (rows) => (rows || []).map((e) => (e.fixed ? e.fixed : {
  host: routeText(e.host).trim().toLowerCase(), needsProxy: { web: Boolean(e.web), apk: Boolean(e.apk) },
  ...(routeText(e.webReferrer) ? { webReferrer: e.webReferrer } : {}), ...(routeText(e.why).trim() ? { why: routeText(e.why).trim() } : {}),
})).filter((e) => e.host !== '' || e.hostPattern || e.pathPattern);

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
  // A custom provider has no settings (the server lists them for shipped ones only):
  // its address is the site address in its own source, edited in its form.
  if (!s) return p?.custom ? sourceAddressOf(p.record) : null;
  const pickOne = (v) => (Array.isArray(v) ? (typeof v[0] === 'string' ? v[0] : v[0]?.api) : v);
  const healed = s.healed ? pickOne(s.healed.value) : null;
  const v = healed || pickOne(s.value);
  if (!v) return null;
  let host = String(v);
  try { host = new URL(String(v)).host; } catch { /* keep the text */ }
  return { host, healed: Boolean(healed), label: s.label };
}

/** The site address of a custom record's source as { host, healed: false, label }, or null. */
function sourceAddressOf(record) {
  const src = record?.source || {};
  const v = [src.base, src.catalogue].find((x) => typeof x === 'string' && x.trim());
  if (!v) return null;
  let host = v.trim();
  try { host = new URL(host).host; } catch { /* keep the text */ }
  return { host, healed: false, label: 'Site address' };
}

/** What the "In use" cell says when no address is shown. */
export function noAddressText(p) {
  if (p?.custom) return 'No site address';
  return p?.settingsLocked ? 'Fixed in code' : 'Set in code';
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

// ---- json-source form (engine 2: docs/provider-engine-spec.md sections 2 and 7) ---------------
//
// The form state is plain text, booleans and lists, never JSON to type. A
// path that may differ for film and series is a "spec": { split, both, movie, tv }.
// Path lists (subtitle paths, original audio words) are comma-separated text.
// `*Set` flags remember that the stored record held a key, so record -> form ->
// record gives the same record back.

export const JS_HOOK_POINTS = ['buildRequest', 'find', 'decode', 'extract', 'pick', 'label'];
export const JS_HOOK_WORDS = {
  buildRequest: 'Build each request', find: 'Find the answer (replaces the requests)', decode: 'Decode the answer text',
  extract: 'Turn the answer into JSON', pick: 'Pick the links', label: 'Name the audio of the links',
};
/** Status checkboxes (spec 2.6). `expired` takes 400 to 499, never one of the other two. */
export const JS_STATUS_OPTIONS = { notListed: [404, 410], throttled: [429, 503], expired: [400, 401, 403, 404, 410, 498] };
const JS_STATUS_DEFAULT = { notListed: [404], throttled: [429], expired: [] };
export const JS_FIELD_KEYS = { files: ['list', 'each', 'url', 'quality', 'language', 'codec', 'kind', 'mode'], master: ['list', 'url', 'language', 'label'] };
export const JS_PARENT_KEYS = ['language', 'quality', 'codec', 'mode'];
const JS_SUB_LISTS = ['url', 'language', 'languageHint', 'label'];
const JS_EPISODE_KEYS = ['seasons', 'seasonNumber', 'list', 'episodeNumber', 'ready'];
const JS_KNOWN = ['engine', 'accepts', 'base', 'requestUrls', 'requestHeaders', 'requests', 'extract', 'pick', 'output', 'fields', 'fileKind',
  'subtitles', 'originalAudio', 'playbackHeaders', 'statuses', 'expiry', 'secrets', 'hooks'];
export const JS_DEFAULT_PLACEHOLDERS = ['{base}', '{tmdb}', '{imdb}', '{season}', '{episode}', '{timestamp}'];


const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const txt = (v) => (v === undefined || v === null ? '' : String(v));
const words = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export function specToForm(v) {
  if (isObj(v)) return { split: true, both: '', movie: txt(v.movie), tv: txt(v.tv) };
  return { split: false, both: txt(v), movie: '', tv: '' };
}
/** A spec back to a string or { movie, tv }; undefined when empty (or '' with keepBlank). */
export function formToSpec(s, { keepBlank = false } = {}) {
  if (!s) return keepBlank ? '' : undefined;
  if (s.split) {
    const movie = txt(s.movie).trim();
    const tv = txt(s.tv).trim();
    if (!movie && !tv) return keepBlank ? '' : undefined;
    return { ...(movie ? { movie } : {}), ...(tv ? { tv } : {}) };
  }
  const b = txt(s.both).trim();
  return b || keepBlank ? b : undefined;
}

const headersToRows = (h) => (isObj(h) ? Object.entries(h).map(([name, value]) => ({ name, value: txt(value) })) : []);
function rowsToHeaders(rows, field) {
  const out = {};
  (rows || []).forEach((r, i) => {
    const n = txt(r.name).trim();
    const v = txt(r.value).trim();
    if (!n && !v) return;
    if (!n) throw new FormError(`${field}.${i}`, 'a header needs a name');
    out[n] = v;
  });
  return out;
}

const urlBaseToForm = (v) => ({ kind: v === undefined ? '' : v === 'answer' ? 'answer' : 'template', template: v === undefined || v === 'answer' ? '' : txt(v) });
const formToUrlBase = (u) => (u?.kind === 'answer' ? 'answer' : u?.kind === 'template' ? txt(u.template).trim() : undefined);

function extractToForm(e) {
  return { set: e !== undefined, from: ['next-rsc', 'pattern'].includes(e?.from) ? e.from : 'json', startKey: specToForm(e?.startKey), pattern: txt(e?.pattern) };
}
function formToExtract(x) {
  if (!x) return undefined;
  if (x.from === 'next-rsc') return { from: 'next-rsc', startKey: formToSpec(x.startKey) ?? '' };
  if (x.from === 'pattern') return { from: 'pattern', pattern: txt(x.pattern) };
  return x.set ? { from: 'json' } : undefined;
}

const bodyKind = (v) => (typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'text');

/** One request step as form state. `sub`: the subtitle request (no name, choose or take). */
export function stepToForm(s = {}, { sub = false } = {}) {
  const x = isObj(s) ? s : {};
  const out = {
    methodSet: x.method !== undefined,
    method: x.method === 'POST' ? 'POST' : 'GET',
    url: specToForm(x.url),
    headersSet: x.headers !== undefined,
    headers: headersToRows(x.headers),
    bodyType: x.body?.type === 'form' ? 'form' : 'json',
    bodyFields: isObj(x.body?.fields) ? Object.entries(x.body.fields).map(([key, v]) => ({ key, kind: bodyKind(v), value: txt(v) })) : [],
    extract: extractToForm(x.extract),
  };
  if (sub) return out;
  return {
    name: txt(x.name),
    ...out,
    choose: { on: isObj(x.choose), list: txt(x.choose?.list), where: (Array.isArray(x.choose?.where) ? x.choose.where : []).map((w) => ({ path: txt(w?.path), equals: txt(w?.equals) })) },
    take: isObj(x.take) ? Object.entries(x.take).map(([name, path]) => ({ name, path: txt(path) })) : [],
  };
}

/** A step from form state. `field` names the step for errors (source.requests.0). */
export function formToStep(x, field, { sub = false } = {}) {
  const out = {};
  if (!sub) out.name = txt(x.name).trim();
  if (x.methodSet || x.method === 'POST') out.method = x.method;
  out.url = formToSpec(x.url) ?? '';
  const h = rowsToHeaders(x.headers, `${field}.headers`);
  if (Object.keys(h).length || x.headersSet) out.headers = h;
  if (x.method === 'POST') {
    const fields = {};
    (x.bodyFields || []).forEach((b, i) => {
      const k = txt(b.key).trim();
      const v = txt(b.value);
      if (!k && !v.trim()) return;
      if (!k) throw new FormError(`${field}.body.fields.${i}`, 'a body field needs a name');
      if (b.kind === 'number') fields[k] = v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v.trim();
      else if (b.kind === 'boolean') fields[k] = v === 'true';
      else fields[k] = v;
    });
    out.body = { type: x.bodyType === 'form' ? 'form' : 'json', fields };
  }
  const ex = formToExtract(x.extract);
  if (ex) out.extract = ex;
  if (sub) return out;
  if (x.choose?.on) {
    out.choose = {
      list: txt(x.choose.list).trim(),
      where: (x.choose.where || []).map((w) => ({ path: txt(w.path).trim(), equals: txt(w.equals).trim() })).filter((w) => w.path || w.equals),
    };
  }
  const take = {};
  (x.take || []).forEach((t, i) => {
    const n = txt(t.name).trim();
    const p = txt(t.path).trim();
    if (!n && !p) return;
    if (!n) throw new FormError(`${field}.take.${i}`, 'a value needs a name');
    take[n] = p;
  });
  if (Object.keys(take).length) out.take = take;
  return out;
}

export const blankStep = (i = 0) => stepToForm({ name: i ? `step${i + 1}` : 'main', method: 'GET' });

/** The json-source `source` as form state. */
export function jsonSourceToForm(source = {}) {
  const s = isObj(source) ? source : {};
  const engine = Number.isInteger(s.engine) ? s.engine : 2;
  const p = isObj(s.pick) ? s.pick : {};
  const f = isObj(s.fields) ? s.fields : {};
  const sub = isObj(s.subtitles) ? s.subtitles : null;
  const st = isObj(s.statuses) ? s.statuses : JS_STATUS_DEFAULT;
  const hookKeys = [...new Set([...JS_HOOK_POINTS, ...Object.keys(isObj(s.hooks) ? s.hooks : {})])];
  const mode = Array.isArray(s.requests) || (!s.requestUrls && engine >= 2) ? 'requests' : 'single';
  return {
    engine,
    accepts: { movie: s.accepts?.movie !== false, tv: s.accepts?.tv !== false, id: s.accepts?.id === 'imdb' ? 'imdb' : 'tmdb' },
    base: txt(s.base),
    mode,
    requests: Array.isArray(s.requests) && s.requests.length ? s.requests.map((x) => stepToForm(x)) : [blankStep(0)],
    requestUrls: { movie: txt(s.requestUrls?.movie), tv: txt(s.requestUrls?.tv) },
    requestHeadersSet: s.requestHeaders !== undefined,
    requestHeaders: headersToRows(s.requestHeaders),
    extract: extractToForm(s.extract),
    pick: {
      set: s.pick !== undefined,
      itemSet: p.item !== undefined,
      item: specToForm(p.item),
      titleId: specToForm(p.titleId),
      episodes: { on: isObj(p.episodes), ...Object.fromEntries(JS_EPISODE_KEYS.map((k) => [k, txt(p.episodes?.[k])])) },
    },
    output: s.output === 'master' ? 'master' : 'files',
    fields: {
      ...Object.fromEntries([...new Set([...JS_FIELD_KEYS.files, ...JS_FIELD_KEYS.master])].map((k) => [k, specToForm(f[k])])),
      parent: Object.fromEntries(JS_PARENT_KEYS.map((k) => [k, txt(f.parent?.[k])])),
      languageValue: txt(f.languageValue),
      urlBase: urlBaseToForm(f.urlBase),
    },
    fileKind: txt(s.fileKind),
    subtitles: {
      on: Boolean(sub),
      list: specToForm(sub?.list),
      ...Object.fromEntries(JS_SUB_LISTS.map((k) => [k, Array.isArray(sub?.[k]) ? sub[k].join(', ') : ''])),
      idPrefix: txt(sub?.idPrefix),
      urlBase: urlBaseToForm(sub?.urlBase),
      request: { on: isObj(sub?.request), ...stepToForm(sub?.request || {}, { sub: true }) },
    },
    originalAudio: Array.isArray(s.originalAudio) ? s.originalAudio.join(', ') : '',
    playbackHeadersSet: s.playbackHeaders !== undefined,
    playbackHeaders: headersToRows(s.playbackHeaders),
    statuses: {
      set: isObj(s.statuses),
      notListed: Array.isArray(st.notListed) ? [...st.notListed] : [],
      throttled: Array.isArray(st.throttled) ? [...st.throttled] : [],
      expired: Array.isArray(st.expired) ? [...st.expired] : [],
    },
    expiry: { param: txt(s.expiry?.param), addSec: txt(s.expiry?.addSec) },
    secrets: isObj(s.secrets) ? Object.entries(s.secrets).map(([name, ref]) => ({ name, ref: txt(ref) })) : [],
    hooks: Object.fromEntries(hookKeys.map((k) => [k, txt(s.hooks?.[k])])),
    rest: Object.fromEntries(Object.entries(s).filter(([k]) => !JS_KNOWN.includes(k))),
  };
}

/** The `source` from form state. Throws a FormError for what the page can check itself. */
export function formToJsonSource(form) {
  const x = form;
  const out = { engine: Number(x.engine) || 2, accepts: { movie: Boolean(x.accepts.movie), tv: Boolean(x.accepts.tv), id: x.accepts.id }, base: txt(x.base).trim() };
  if (x.mode === 'requests') {
    out.requests = x.requests.map((st, i) => formToStep(st, `source.requests.${i}`));
  } else {
    const movie = txt(x.requestUrls.movie).trim();
    const tv = txt(x.requestUrls.tv).trim();
    out.requestUrls = { ...(movie ? { movie } : {}), ...(tv ? { tv } : {}) };
    const h = rowsToHeaders(x.requestHeaders, 'source.requestHeaders');
    if (Object.keys(h).length || x.requestHeadersSet) out.requestHeaders = h;
    const ex = formToExtract(x.extract);
    if (ex) out.extract = ex;
  }
  const pick = {};
  const item = formToSpec(x.pick.item, { keepBlank: true });
  if (x.pick.itemSet || item !== '') pick.item = item;
  const titleId = formToSpec(x.pick.titleId);
  if (titleId !== undefined) pick.titleId = titleId;
  if (x.pick.episodes.on) {
    pick.episodes = {};
    for (const k of JS_EPISODE_KEYS) {
      const v = txt(x.pick.episodes[k]).trim();
      if (v || k !== 'ready') pick.episodes[k] = v;
    }
  }
  if (x.pick.set || Object.keys(pick).length) out.pick = pick;
  out.output = x.output;
  const fields = {};
  for (const k of JS_FIELD_KEYS[x.output]) {
    const v = formToSpec(x.fields[k]);
    if (v !== undefined) fields[k] = v;
  }
  if (x.output === 'files') {
    const parent = {};
    for (const k of JS_PARENT_KEYS) { const v = txt(x.fields.parent[k]).trim(); if (v) parent[k] = v; }
    if (Object.keys(parent).length) fields.parent = parent;
    const lv = txt(x.fields.languageValue).trim();
    if (lv) fields.languageValue = lv;
  }
  const ub = formToUrlBase(x.fields.urlBase);
  if (ub !== undefined) fields.urlBase = ub;
  out.fields = fields;
  if (txt(x.fileKind).trim()) out.fileKind = txt(x.fileKind).trim();
  if (x.subtitles.on) {
    const sub = { list: formToSpec(x.subtitles.list) ?? '' };
    for (const k of JS_SUB_LISTS) { const w = words(x.subtitles[k]); if (w.length) sub[k] = w; }
    if (txt(x.subtitles.idPrefix).trim()) sub.idPrefix = txt(x.subtitles.idPrefix).trim();
    const sb = formToUrlBase(x.subtitles.urlBase);
    if (sb !== undefined) sub.urlBase = sb;
    if (x.subtitles.request.on) sub.request = formToStep(x.subtitles.request, 'source.subtitles.request', { sub: true });
    out.subtitles = sub;
  }
  const oa = words(x.originalAudio);
  if (oa.length) out.originalAudio = oa;
  const ph = rowsToHeaders(x.playbackHeaders, 'source.playbackHeaders');
  if (Object.keys(ph).length || x.playbackHeadersSet) out.playbackHeaders = ph;
  const st = { notListed: x.statuses.notListed, throttled: x.statuses.throttled, expired: x.statuses.expired };
  if (x.statuses.set || JSON.stringify(st) !== JSON.stringify(JS_STATUS_DEFAULT)) out.statuses = { notListed: [...st.notListed], throttled: [...st.throttled], expired: [...st.expired] };
  const param = txt(x.expiry.param).trim();
  if (param) {
    const add = txt(x.expiry.addSec).trim();
    out.expiry = { param, ...(add ? { addSec: /^\d+$/.test(add) ? Number(add) : add } : {}) };
  }
  const secrets = {};
  (x.secrets || []).forEach((r, i) => {
    const n = txt(r.name).trim();
    const ref = txt(r.ref).trim();
    if (!n && !ref) return;
    if (!n) throw new FormError(`source.secrets.${i}`, 'a secret needs a name');
    secrets[n] = ref;
  });
  if (Object.keys(secrets).length) out.secrets = secrets;
  const hooks = Object.fromEntries(Object.entries(x.hooks || {}).filter(([, v]) => txt(v).trim()));
  if (Object.keys(hooks).length) out.hooks = hooks;
  Object.assign(out, x.rest || {});
  return out;
}

/** A host route of a custom record as form state (host entries only, spec 1). */
const routeToForm = (e) => (e && e.host !== undefined
  ? { host: txt(e.host), web: Boolean(e.needsProxy?.web), apk: Boolean(e.needsProxy?.apk), why: txt(e.why), webReferrer: txt(e.webReferrer), fixed: null }
  : { fixed: e });
const formToRoute = (e) => (e.fixed ? e.fixed : {
  host: txt(e.host).trim().toLowerCase(), needsProxy: { web: Boolean(e.web), apk: Boolean(e.apk) },
  ...(txt(e.webReferrer) ? { webReferrer: e.webReferrer } : {}), ...(txt(e.why).trim() ? { why: txt(e.why).trim() } : {}),
});

/** The json-source parts of a record (source, host routes, checks) as one form state. */
export function jsonRecordToForm(record = {}) {
  const r = isObj(record) ? record : {};
  const checks = isObj(r.checks) ? r.checks : null;
  return {
    ...jsonSourceToForm(r.source),
    routesSet: Array.isArray(r.hostRoutes),
    hostRoutes: (Array.isArray(r.hostRoutes) ? r.hostRoutes : []).map(routeToForm),
    checks: { set: Boolean(checks), runtime: checks?.runtime !== false, rest: Object.fromEntries(Object.entries(checks || {}).filter(([k]) => k !== 'runtime')) },
  };
}

/** Form state back to { source, hostRoutes?, checks? }. */
export function formToJsonRecord(form) {
  const out = { source: formToJsonSource(form) };
  const routes = (form.hostRoutes || []).map(formToRoute).filter((e) => e.host !== '' || e.hostPattern || e.pathPattern);
  if (routes.length || form.routesSet) out.hostRoutes = routes;
  if (form.checks?.set || form.checks?.runtime === false) out.checks = { ...(form.checks?.rest || {}), runtime: form.checks?.runtime !== false };
  return out;
}

/** The value names `{v.name}` that steps before `at` take (all steps when `at` is omitted). */
export function takenValues(form, at) {
  if (!form || form.mode !== 'requests') return [];
  return form.requests.slice(0, at === undefined ? form.requests.length : at)
    .flatMap((s) => (s.take || []).map((t) => txt(t.name).trim()).filter(Boolean));
}

/** The placeholders a template may use here: the server's list, earlier values, and secrets where allowed. */
export function placeholderHelp(jsonSource, form, { at, secrets = false } = {}) {
  const list = Array.isArray(jsonSource?.placeholders) && jsonSource.placeholders.length ? jsonSource.placeholders : JS_DEFAULT_PLACEHOLDERS;
  const base = list.map((p) => { const t = txt(p).trim(); return t.startsWith('{') ? t : `{${t}}`; });
  const vals = takenValues(form, at).map((n) => `{v.${n}}`);
  const sec = secrets ? (form?.secrets || []).map((r) => txt(r.name).trim()).filter(Boolean).map((n) => `{secret.${n}}`) : [];
  return [...new Set([...base, ...vals, ...sec])];
}

/** The hook names a point offers: [{ name, about }]. A stored name the server does not list stays, marked. */
export function hookOptions(jsonSource, point, current) {
  const list = Array.isArray(jsonSource?.hooks?.[point]) ? jsonSource.hooks[point] : [];
  const out = list.map((h) => (typeof h === 'string' ? { name: h, about: '' } : { name: txt(h?.name), about: txt(h?.about) })).filter((h) => h.name);
  if (current && !out.some((h) => h.name === current)) out.push({ name: current, about: 'not registered on this server', missing: true });
  return out;
}

/** True when a provider row from the list is stored but cannot run. */
export const isBroken = (p) => Boolean(p && (p.broken || p.buildError));

/** The broken stored rows in words, once each: [{ id, text, p }] (p: the provider row, or null). */
export function brokenRows(list, providers = []) {
  const out = [];
  const seen = new Map();
  const add = (b, p) => {
    const id = txt(b?.id || p?.id) || '(no id)';
    if (seen.has(id)) { if (p && !seen.get(id).p) seen.get(id).p = p; return; }
    const row = { id, text: brokenText(b?.error, p?.type || p?.record?.type), p: p || null };
    seen.set(id, row); out.push(row);
  };
  const byId = new Map((providers || []).map((p) => [p.id, p]));
  // The server sends each broken record once, in `broken`, with its provider row (admin.js list()).
  for (const b of Array.isArray(list) ? list : []) add(b, b?.provider || byId.get(txt(b?.id)));
  // An older server also lists it among the providers: it goes here, once.
  for (const p of providers || []) if (isBroken(p)) add(p.broken || { id: p.id, error: p.buildError }, p);
  return out;
}

/**
 * A broken record's error in the form's words: the deepest field path the
 * server put in front, by its form name, then the rule.
 *   'source: source.requests.0.url.movie: unknown placeholder: {nope} in …' -> 'Step 1 address, film: there is no {nope} placeholder.'
 */
export function brokenText(error, type) {
  let rest = txt(error).trim() || 'invalid';
  let path = '';
  for (let m = rest.match(/^([a-zA-Z][\w]*(?:\.[\w]+)*): (.+)$/s); m; m = rest.match(/^([a-zA-Z][\w]*(?:\.[\w]+)*): (.+)$/s)) {
    if (!(m[1] in TOP_WORDS) && !m[1].includes('.')) break;
    path = m[1]; rest = m[2];
  }
  return path ? errorWords({ field: path, error: rest }, { type }) : plainError(rest);
}

/**
 * Audio languages, each once, by the name a person uses: a name and its codes
 * are one language ("Telugu", "tel", "te" -> Telugu). A word no list knows is
 * kept as written: a language is never dropped (CLAUDE.md rule 1).
 *   audioLanguages(['Telugu', 'Hindi', 'tel', 'hin']) -> ['Telugu', 'Hindi']
 */
export function audioLanguages(list) {
  const out = [];
  const seen = new Set();
  for (const l of list || []) {
    const raw = txt(l).trim();
    if (!raw) continue;
    const named = languageName(raw);
    // languageName answers an unknown word in capitals: keep the owner's spelling then.
    const name = named && named !== raw.toUpperCase() ? named : raw;
    const key = named && named !== raw.toUpperCase() ? languageKey(raw) : raw.toLowerCase();
    if (seen.has(key) || seen.has(name.toLowerCase())) continue;
    seen.add(key); seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

const TELUGU = /^(te|tel|telugu)$/i;
export const isTelugu = (lang) => TELUGU.test(txt(lang).trim());

export const PROOF_WORDS = { id: 'Right title: the answer names its id', runtime: 'Right film: the length matches TMDB', none: 'Not proved: nothing in the answer names the title' };

/**
 * Why turning on is not allowed yet for a film + series test, or null (spec 7):
 * a fresh pass of the film test and, when the record serves series, the series
 * test, each having read real video.
 */
export function testGate(t, { acceptsTv, checkFresh = false } = {}) {
  if (!t) return 'Test it first: no test of this exact content yet.';
  if (t.film === undefined) {
    if (!t.passed) return 'The last test of this content failed. Fix it and test again.';
    if (!t.videoBytes) return 'The last test read no real video. Test again.';
    if (checkFresh && !t.fresh) return 'The last passing test is older than 24 hours. Test again.';
    return null;
  }
  const needTv = acceptsTv === undefined ? t.series != null : Boolean(acceptsTv);
  if (!t.film) return 'No film test yet. Test again with no title to run the film and the series test.';
  if (!t.film.passed) return 'The film test failed. Fix it and test again.';
  if (!t.film.videoBytes) return 'The film test read no real video. Test again.';
  if (needTv && !t.series) return 'No series test: this provider serves series, so turning on needs a passing series test too.';
  if (needTv && !t.series.passed) return 'The series test failed. Fix it and test again.';
  if (needTv && !t.series.videoBytes) return 'The series test read no real video. Test again.';
  if (checkFresh && !t.fresh) return 'The last passing test is older than 24 hours. Test again.';
  return null;
}
