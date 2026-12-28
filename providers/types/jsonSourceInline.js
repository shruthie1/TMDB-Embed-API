'use strict';
// P0b B5: the refetch of the inline playlist route (lib/media/routes/inlineRoute.js, media.route.inlinePlaylist).
// The route keeps an answer's playlist text for 30 minutes under a name that says where it came from
// ({ scope: record id, mediaType, tmdbId, season, episode, variant: ask name }). When the text is gone the
// route asks refetch(where) once per name at a time (inlineRoute.textOf). This asks the record again:
// only an enabled json-source record whose media.route holds inlinePlaylist, and only a variant that record
// can ask (a name of its written askEach list, or 'default' for a record without askEach; a list given at
// run time: the record's names pattern). Anything else gives null, which the route answers with 404.
// The reload is one ask of one title (the flow's askOnce): only that ask name, over the record's host walk,
// with the record's limits; no other source, no read and no row. It runs as a trial (nothing it learns or
// counts reaches the live provider). The text is read at the rule's path in the answer item and given to
// the route, which keeps it. No server names here.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const { at: atPath } = require('./jsonSourceParts');
const route = () => require('../../lib/media/routes/inlineRoute');

const _deps = {
    recordOf: (id) => require('../../lib/providers/records').get(id),
    enabled: (id) => { const p = require('../registry').getProvider(id); return Boolean(p && p.enabled); },
    resolverOf: (record) => require('../registry').customResolver(record, { trial: true }),
};

/** The inlinePlaylist rule of a record, or null. */
function inlineRule(record) {
    const r = record && record.type === 'json-source' && isObj(record.source) && isObj(record.source.media) ? record.source.media.route : null;
    return isObj(r) && isObj(r.inlinePlaylist) ? r.inlinePlaylist : null;
}

/** True when the record can ask this variant. */
function asks(record, rule, variant) {
    try { if (!route().variantOk(variant, rule.names)) return false; } catch { return false; }
    const ae = isObj(record.source.sources) ? record.source.sources.askEach : undefined;
    if (ae === undefined) return variant === 'default';
    if (isObj(ae) && isObj(ae.plain) && ae.plain.label === variant) return true;
    if (isObj(ae) && Array.isArray(ae.list)) return ae.list.map(String).includes(variant);
    return true;
}

/** refetch(where) for inlineRoute.registerRoutes: the playlist text again, or null. */
async function refetch(where) {
    if (!isObj(where) || typeof where.scope !== 'string') return null;
    const record = _deps.recordOf(where.scope);
    const rule = inlineRule(record);
    if (!rule || record.state !== 'on' || !_deps.enabled(record.id) || !asks(record, rule, where.variant)) return null;
    const tv = where.mediaType === 'tv';
    const value = isObj(record.source.sources) && record.source.sources.askEach !== undefined ? where.variant : null;
    const r = await _deps.resolverOf(record).askOnce(String(where.tmdbId), tv ? 'tv' : 'movie', tv ? where.season : null, tv ? where.episode : null, value);
    const text = r && !r.notListed && isObj(r.item) ? atPath(r.item, rule.path) : null;
    return typeof text === 'string' && text ? text : null;
}

module.exports = { refetch, inlineRule, _deps };
