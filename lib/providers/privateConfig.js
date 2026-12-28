'use strict';
// Private config fields (source.privateFields): values that live on this server only, never in a record.
// A value comes from env PROVIDER_PRIVATE_<ID>_<FIELD> (upper case, other characters as _), else from the
// server-only file lib/providers/private-config.json { <id>: { <field>: value } } when it exists, else from the
// server code kept for the record (providers/legacy/<id>.js, export PRIVATE_CONFIG { <field>: value }).
// No builder, route, audit row or log reads this file. A value is never logged and never put in an error.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'private-config.json');
const NAME = /^[a-z][a-zA-Z0-9]{0,19}$/;
let fileDoc;
let testDoc = null;

const upper = (x) => String(x).replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
const envName = (id, field) => `PROVIDER_PRIVATE_${upper(id)}_${upper(field)}`;

function fromFile() {
    if (fileDoc === undefined) { try { fileDoc = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { fileDoc = null; } }
    return fileDoc;
}

/** The value a record's kept server code supplies (export PRIVATE_CONFIG), or undefined. */
function fromCode(id, field) {
    const file = path.join(__dirname, '..', '..', 'providers', 'legacy', `${id}.js`);
    if (!/^[a-z0-9-]+$/.test(String(id)) || !fs.existsSync(file)) return undefined;
    const own = require(file).PRIVATE_CONFIG;
    return own && typeof own === 'object' ? own[field] : undefined;
}

/** The private value of one field of a record, or null when this server has none. */
function valueOf(id, field) {
    if (!NAME.test(String(field))) return null;
    const e = process.env[envName(id, field)];
    if (typeof e === 'string' && e.trim()) return e;
    const doc = testDoc || fromFile();
    const v = doc && doc[id] && typeof doc[id] === 'object' ? doc[id][field] : undefined;
    if (typeof v === 'string' && v.trim()) return v;
    if (testDoc) return null;
    const c = fromCode(id, field);
    return typeof c === 'string' && c.trim() ? c : null;
}

/** The private field names of a record (source.privateFields), [] when none. */
function namesOf(rec) {
    const list = rec && rec.source && Array.isArray(rec.source.privateFields) ? rec.source.privateFields : [];
    return list.filter((n) => typeof n === 'string' && NAME.test(n));
}

/** The record's private values this server holds. */
const valuesOf = (rec) => namesOf(rec).map((n) => valueOf(rec.id, n)).filter(Boolean);

/** A config section without the record's private fields (public builders). */
function publicConfig(rec, config) {
    const names = namesOf(rec);
    if (!names.length || !config || typeof config !== 'object') return config;
    return Object.fromEntries(Object.entries(config).filter(([k]) => !names.includes(k)));
}

/** Tests: a stand-in for the server-only file (null = the file again). */
function _use(doc) { testDoc = doc; }

module.exports = { valueOf, namesOf, valuesOf, publicConfig, envName, NAME, _use };
