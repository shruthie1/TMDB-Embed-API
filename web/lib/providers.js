/**
 * Provider facts for the web: names, labels, groups, on/off and client flags
 * (docs/provider-architecture.md sections 1 and 8).
 *
 * - Shipped list first: lib/providerRecords.json, generated from
 *   lib/providers/records.json by tools/build-provider-files.js. Never edit it.
 * - Live list: the `providers` list in GET /api/resolve-config, fetched once in
 *   the browser in the background. Nothing waits for it: a page or a play
 *   that reads before it arrives gets the shipped values.
 * - Any live field that is missing or bad keeps the shipped value.
 *
 * Ids match without case. A row's provider can be a joined "a+b" name; label
 * and group lookups never invent a name for it or for an unknown id.
 */
import shippedList from './providerRecords.json';
import { weightsOf } from './player/lift';

const ID = /^[a-z0-9]{2,30}$/;
const STATES = new Set(['off', 'testing', 'on']);
const RESOLVE_ON = new Set(['server', 'device', 'both']);
const LIVE_URL = '/api/resolve-config';
const LIVE_TIMEOUT_MS = 10000;

const isBool = (v) => typeof v === 'boolean';
const isText = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 60;
const pick = (v, ok, fallback) => (ok(v) ? v : fallback);
const isGroup = (v) => v === null || isText(v);
const isOrder = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));

/** A record a provider unknown to the shipped list starts from. */
const BLANK = Object.freeze({
  label: null, group: null, order: null, state: 'off',
  surfaces: { web: true, apk: true }, resolveOn: 'both',
  needsProxy: { web: false, apk: false }, client: { race: true, muxedTs: false, retryFirst404: false, rankLast: false, audioHalf: false },
  favourite: false,
});

/** One record from `base` with every valid field of `live` laid over it. */
function merge(base, live) {
  const l = live && typeof live === 'object' ? live : {};
  const pair = (key, a, b) => {
    const v = l[key] && typeof l[key] === 'object' ? l[key] : {};
    return { [a]: pick(v[a], isBool, base[key][a]), [b]: pick(v[b], isBool, base[key][b]) };
  };
  // A flag missing from the base (a shipped record without it) is false.
  const flags = (key, ...names) => {
    const v = l[key] && typeof l[key] === 'object' ? l[key] : {};
    return Object.fromEntries(names.map((n) => [n, pick(v[n], isBool, base[key][n] === true)]));
  };
  return {
    id: base.id,
    label: pick(l.label, isText, base.label),
    group: pick(l.group, isGroup, base.group),
    order: pick(l.order, isOrder, base.order),
    state: pick(l.state, (v) => STATES.has(v), base.state),
    surfaces: pair('surfaces', 'web', 'apk'),
    resolveOn: pick(l.resolveOn, (v) => RESOLVE_ON.has(v), base.resolveOn),
    needsProxy: pair('needsProxy', 'web', 'apk'),
    // retryFirst404, rankLast, audioHalf: optional record flags (missing means false in records.json).
    client: { ...pair('client', 'race', 'muxedTs'), ...flags('client', 'retryFirst404', 'rankLast', 'audioHalf') },
    // Admin setting (owner 2026-12-26): its rows get the favourite lift in
    // the weighted order (lib/player/weightedOrder.js). Missing means false.
    favourite: pick(l.favourite, isBool, base.favourite),
  };
}

function indexOf(list) {
  const map = new Map();
  for (const r of list) map.set(r.id, r);
  return map;
}

const SHIPPED = indexOf((Array.isArray(shippedList) ? shippedList : [])
  .filter((r) => r && ID.test(String(r.id)))
  .map((r) => merge({ ...BLANK, id: r.id }, r)));

let current = SHIPPED;
let liveStarted = null;
// `ordering` from the live document: the weights for favourites and direct
// play (lib/player/lift.js). null until it arrives: the shipped defaults.
let liveOrdering = null;
// True once a live document was applied (its providers or its ordering).
let liveLanded = false;

/**
 * The shipped records with a live `providers` list laid over them. A live
 * entry for an id the app does not ship is added only when its id, label and
 * state are valid. Returns the shipped map when `list` is not a list.
 */
export function mergeLive(list, shipped = SHIPPED) {
  if (!Array.isArray(list)) return shipped;
  const out = new Map(shipped);
  for (const entry of list) {
    const id = entry && typeof entry.id === 'string' ? entry.id.toLowerCase() : '';
    if (!ID.test(id)) continue;
    const base = out.get(id);
    if (base) { out.set(id, merge(base, entry)); continue; }
    if (!isText(entry.label) || !STATES.has(entry.state)) continue;
    out.set(id, merge({ ...BLANK, id }, entry));
  }
  return out;
}

/**
 * Fetch the live list once. Never throws; a failed or bad answer keeps the
 * shipped values. Later calls return the first call's promise.
 */
export function loadLiveProviders({ fetchImpl } = {}) {
  if (liveStarted) return liveStarted;
  const doFetch = fetchImpl || (typeof fetch === 'function' ? (...a) => fetch(...a) : null);
  if (!doFetch) { liveStarted = Promise.resolve(false); return liveStarted; }
  liveStarted = (async () => {
    try {
      const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(LIVE_TIMEOUT_MS) : undefined;
      const res = await doFetch(LIVE_URL, { signal, credentials: 'omit' });
      if (!res || !res.ok) return false;
      const doc = await res.json();
      if (doc && doc.ordering && typeof doc.ordering === 'object') { liveOrdering = doc.ordering; liveLanded = true; }
      if (!doc || !Array.isArray(doc.providers)) return false;
      current = mergeLive(doc.providers);
      liveLanded = true;
      return true;
    } catch {
      return false;
    }
  })();
  return liveStarted;
}

// In the browser only, after the current task: never delays a render or a play.
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test') {
  setTimeout(() => { loadLiveProviders(); }, 0);
}

/** The ids in a row's provider name: "CastleTV" -> ["castletv"], "a+b" -> ["a", "b"]. */
export function providerIds(name) {
  return String(name || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** The record for one exact provider id (case ignored), or null. */
export function providerRecord(name) {
  return current.get(String(name || '').trim().toLowerCase()) || null;
}

/** Every record, shipped order, live additions last. */
export function allProviders() {
  return [...current.values()];
}

/** Viewer label of one known provider ("vidrock" -> "VidRock"), else null. */
export function providerLabel(name) {
  return providerRecord(name)?.label || null;
}

/** Group of one known provider, else null. */
export function providerGroup(name) {
  return providerRecord(name)?.group || null;
}

/** On for viewers: state `on`. Unknown ids count as on, as before records. */
export function providerStateOn(name) {
  const r = providerRecord(name);
  return !r || r.state === 'on';
}

/** May run in this browser: state `on` and the web surface on. Unknown ids: yes. */
export function providerOnWeb(name) {
  const r = providerRecord(name);
  return !r || (r.state === 'on' && r.surfaces.web === true);
}

/** False when any known id in the name is off for the web. */
export function rowProviderOnWeb(name) {
  return providerIds(name).every((id) => providerOnWeb(id));
}

/** True when any known id in the name says never race. */
export function rowNeverRaced(name) {
  return providerIds(name).some((id) => providerRecord(id)?.client.race === false);
}

/** True when any known id in the name says rank last (record client.rankLast). */
export function rowRankLast(name) {
  return providerIds(name).some((id) => providerRecord(id)?.client.rankLast === true);
}

/** Muxed rows take languages from the TS PMT tags. One exact id only. */
export function providerMuxedTs(name) {
  return providerRecord(name)?.client.muxedTs === true;
}

/** Ids an admin marked favourite that may run in this browser. */
export function favouriteIds() {
  return new Set(allProviders().filter((r) => r.favourite === true && r.state === 'on' && r.surfaces.web === true).map((r) => r.id));
}

/** Order weights: the live document's `ordering`, else the shipped defaults. Always safe values. */
export function orderingWeights() {
  return weightsOf(liveOrdering);
}

/** True once the live document was applied; before that every value is the shipped one. */
export function liveListLanded() {
  return liveLanded;
}

/** Tests: back to the shipped list, and allow a new live fetch. */
export function _resetProviders() {
  current = SHIPPED;
  liveStarted = null;
  liveOrdering = null;
  liveLanded = false;
}
