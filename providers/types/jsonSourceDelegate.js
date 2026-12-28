'use strict';
/**
 * Engine 3 wave 3 steps: a record whose embed page lists other services, each one
 * resolved by that service's own code. General and opt-in per record; no server name
 * belongs here. Server only: a record that sets them is resolveOn server, and its
 * source is never served.
 *
 *   delegate.url { movie, tv }  the embed page address, a template of {base} {tmdb} {imdb}
 *                               {season} {episode} {key} (providers/types/template.js).
 *                               The services the page lists build the rows; a child's
 *                               failure keeps the child's id in failedProvider.
 *   find.catalogueLink          { page, server, keyParam? } the catalogue page that lists this
 *                               server's link: page (lib/media/cataloguePage.js NAMES), server
 *                               (its name there, a pattern, any case), keyParam (the query field
 *                               of that link that holds {key}; needed when delegate.url uses
 *                               {key}). Read only to learn {key}, after the address failed (a
 *                               moved address), or to hear that the title is not listed.
 *   pageProof.listedMarker      { pattern } a pattern (placeholders allowed) the embed page
 *                               matches only when the site lists the title. No match and no
 *                               row: not in its catalogue, not a failure.
 *
 * The run reuses the working walk unchanged: the linked type (providers/types/linked.js)
 * over a view of the record, which reads the catalogue page and hands each listed service
 * to that type's page walk. This file maps the keys and checks them; the flow
 * (jsonSourceFlow.js) calls `runner` when `on(source)`.
 */
const template = require('./template');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

const DELEGATE_KEYS = Object.freeze(['url', 'on']);
const LINK_KEYS = Object.freeze(['page', 'server', 'keyParam']);
const MARKER_KEYS = Object.freeze(['pattern']);
const KEY_PARAM = /^[A-Za-z0-9_]{1,20}$/;
const SERVER_MAX = 200;
const MARKER_MAX = 300;

/** True when the record's source turns the delegate step on. */
function on(source) { return isObj(source) && isObj(source.delegate); }

/** The linked type's view of a delegate record: the same record, its keys under the names that type reads. */
function viewOf(rec) {
    const s = rec.source || {};
    const link = isObj(s.find) && isObj(s.find.catalogueLink) ? s.find.catalogueLink : {};
    const marker = isObj(s.pageProof) && isObj(s.pageProof.listedMarker) ? s.pageProof.listedMarker : null;
    const flat = { base: s.base, directUrls: s.delegate.url, linkFinderServer: link.server,
        ...(link.keyParam !== undefined ? { keyParam: link.keyParam } : {}), cataloguePage: link.page,
        ...(marker ? { listedPattern: marker.pattern } : {}) };
    return { ...rec, type: 'linked', source: flat };
}

/**
 * The runner of one engine resolver: { resolveTitle(tmdbId, mediaType, season, episode) }.
 * What the page taught (its address and key) lives in this runner, so an admin test never
 * changes what a live one fetches. opts: current() (the live record), sandbox, trial,
 * deps (test readers: read, fetchPage, resolveLinked, imdbOf).
 */
function runner(record, opts = {}) {
    const linked = require('./linked');
    const current = () => {
        const r = typeof opts.current === 'function' ? opts.current() : null;
        return r && on(r.source) ? viewOf(r) : null;
    };
    return linked.create(viewOf(record), { current, ...(opts.deps ? { deps: opts.deps } : {}),
        ...(opts.sandbox ? { sandbox: true } : {}), ...(opts.trial ? { trial: true } : {}) });
}

/** A contract result of a delegate record with the failing child named, when a child is the whole cause. */
function blameChild(rec, r) {
    return rec && on(rec.source) ? require('./linked').withFailedProvider(r, rec.id) : r;
}

/** Errors for the delegate keys into c (c.err(field, text)). */
function checkKeys(source, c, { partial = false } = {}) {
    if (!isObj(source)) return;
    const f = (k) => `source.${k}`;
    const keys = (field, v, allowed) => { for (const k of Object.keys(v)) if (!allowed.includes(k)) c.err(`${field}.${k}`, 'unknown field'); };
    const placeholders = (field, t) => { try { return template.placeholders(t); } catch (e) { c.err(field, e.message); return null; } };
    const d = source.delegate;
    const link = isObj(source.find) ? source.find.catalogueLink : undefined;
    const marker = isObj(source.pageProof) ? source.pageProof.listedMarker : undefined;
    const delegated = isObj(d);
    let usesKey = false;
    if (d !== undefined && !(d === null && partial)) {
        if (!delegated) c.err(f('delegate'), 'an object { url }');
        else {
            keys(f('delegate'), d, DELEGATE_KEYS);
            if (d.on !== undefined && d.on !== 'server') c.err(f('delegate.on'), "'server' or absent: the services a page lists run on the server");
            const u = d.url;
            const uf = f('delegate.url');
            if (!isObj(u)) { if (!partial || u !== undefined) c.err(uf, 'an object { movie, tv } of templates'); }
            else {
                keys(uf, u, ['movie', 'tv']);
                if (typeof u.movie !== 'string' || !u.movie) c.err(`${uf}.movie`, 'required: a template');
                for (const t of ['movie', 'tv']) {
                    if (u[t] === undefined) continue;
                    if (typeof u[t] !== 'string' || u[t].length > 300) { c.err(`${uf}.${t}`, 'a template of up to 300 characters'); continue; }
                    const names = placeholders(`${uf}.${t}`, u[t]);
                    if (names && names.includes('key')) usesKey = true;
                    if (names && !u[t].startsWith('{base}') && !/^https:\/\//.test(u[t])) c.err(`${uf}.${t}`, 'starts with {base} or https://');
                }
                if (isObj(source.accepts) && source.accepts.tv && typeof u.tv !== 'string') c.err(`${uf}.tv`, 'required: accepts.tv is true');
            }
            if (!partial && !isObj(link)) c.err(f('delegate'), 'needs find.catalogueLink');
        }
    }
    if (link !== undefined && !(link === null && partial)) {
        const lf = f('find.catalogueLink');
        if (!isObj(link)) c.err(lf, 'an object { page, server, keyParam }');
        else {
            keys(lf, link, LINK_KEYS);
            const { NAMES } = require('../../lib/media/cataloguePage');
            if (!NAMES.includes(link.page)) c.err(`${lf}.page`, `one of ${NAMES.join(', ')}`);
            if (typeof link.server !== 'string' || !link.server || link.server.length > SERVER_MAX) c.err(`${lf}.server`, `a pattern of 1 to ${SERVER_MAX} characters`);
            else { try { new RegExp(link.server, 'i'); } catch (e) { c.err(`${lf}.server`, e.message); } }
            if (link.keyParam !== undefined && (typeof link.keyParam !== 'string' || !KEY_PARAM.test(link.keyParam))) c.err(`${lf}.keyParam`, 'a query field name');
            if (usesKey && link.keyParam === undefined) c.err(`${lf}.keyParam`, 'required: delegate.url uses {key}');
            if (!partial && !delegated) c.err(lf, 'only with delegate');
        }
    } else if (usesKey && !partial) c.err(f('find.catalogueLink.keyParam'), 'required: delegate.url uses {key}');
    if (marker !== undefined && !(marker === null && partial)) {
        const mf = f('pageProof.listedMarker');
        if (!isObj(marker)) c.err(mf, 'an object { pattern }');
        else {
            keys(mf, marker, MARKER_KEYS);
            if (typeof marker.pattern !== 'string' || !marker.pattern || marker.pattern.length > MARKER_MAX) c.err(`${mf}.pattern`, `a pattern of 1 to ${MARKER_MAX} characters`);
            else if (placeholders(`${mf}.pattern`, marker.pattern)) {
                const sample = template.fillPattern(marker.pattern, { base: 'https://a.example', tmdb: '1', imdb: 'tt1', season: 1, episode: 1, key: 'k' });
                try { new RegExp(sample); } catch (e) { c.err(`${mf}.pattern`, e.message); }
            }
            if (!partial && !delegated) c.err(mf, 'only with delegate');
        }
    }
}

module.exports = { on, viewOf, runner, blameChild, checkKeys, DELEGATE_KEYS, LINK_KEYS, MARKER_KEYS };
