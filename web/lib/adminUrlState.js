'use client';
/**
 * View state in the URL query, so a link, a refresh or Back keeps the range,
 * the search and the filters. test/adminUrlState.test.js.
 *
 * A schema names each key:
 *   { type: 'enum',   values: [...], default }   one of a fixed set
 *   { type: 'list',   values?: [...] }           comma separated, [] default
 *   { type: 'string', default: '' }              free text, trimmed, 120 chars
 * A value outside the schema falls back to the default; keys not in the schema
 * are kept as they are when writing.
 *
 * The hook uses history.replaceState, not next/navigation: useSearchParams
 * needs a Suspense boundary on every page, and a filter change must not add a
 * history entry per keystroke.
 */
import { useCallback, useSyncExternalStore } from 'react';

const MAX_TEXT = 120;
const EVENT = 'admin-urlstate';

function readOne(raw, spec) {
  if (spec.type === 'list') {
    const allowed = spec.values ? new Set(spec.values) : null;
    return raw == null ? [] : raw.split(',').map((s) => s.trim()).filter((s) => s && (!allowed || allowed.has(s)));
  }
  if (spec.type === 'enum') return raw != null && spec.values.includes(raw) ? raw : spec.default;
  if (raw == null) return spec.default ?? '';
  return raw.trim().slice(0, MAX_TEXT);
}

export function readParams(search, schema) {
  const sp = new URLSearchParams(search || '');
  const out = {};
  for (const [key, spec] of Object.entries(schema)) out[key] = readOne(sp.get(key), spec);
  return out;
}

/** Returns the new search string ('' or '?a=b'), defaults left out. */
export function writeParams(search, schema, patch) {
  const sp = new URLSearchParams(search || '');
  for (const [key, value] of Object.entries(patch)) {
    const spec = schema[key];
    if (!spec) continue;
    sp.delete(key);
    if (spec.type === 'list') {
      const list = (Array.isArray(value) ? value : []).filter((v) => !spec.values || spec.values.includes(v));
      if (list.length) sp.set(key, list.join(','));
    } else if (spec.type === 'enum') {
      if (spec.values.includes(value) && value !== spec.default) sp.set(key, value);
    } else {
      const text = String(value ?? '').trim().slice(0, MAX_TEXT);
      if (text && text !== (spec.default ?? '')) sp.set(key, text);
    }
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const subscribe = (cb) => {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => { window.removeEventListener('popstate', cb); window.removeEventListener(EVENT, cb); };
};
const getSearch = () => window.location.search;
const getServerSearch = () => '';

/** Replace the query without a new history entry, and tell every hook. */
export function replaceSearch(search) {
  const url = `${window.location.pathname}${search}${window.location.hash}`;
  window.history.replaceState(window.history.state, '', url);
  window.dispatchEvent(new Event(EVENT));
}

/**
 * [state, set] for a schema. `set(patch)` writes only the given keys. The
 * server render and the first client render use the defaults, then the URL
 * values arrive; controls keep a fixed size so nothing moves.
 */
export function useUrlState(schema) {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  const state = readParams(search, schema);
  const set = useCallback((patch) => {
    replaceSearch(writeParams(window.location.search, schema, patch));
  }, [schema]);
  return [state, set];
}
