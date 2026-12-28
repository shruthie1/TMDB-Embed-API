'use strict';
// Part C (proof) helper: languages named by the listed items an answer was asked for.
//   itemLanguages(items, { id: [paths], label: [paths] }) -> Map askValue -> known language
//   One file given by several items names all of their languages, in item order (sharedFile).
//   defaultLanguage(items, o): the default item's language for rows of a value no item names (o.defaultFlag).
const { knownLanguage } = require('../../../utils/streamSchema');

const at = (o, p) => String(p).split('.').reduce((x, k) => (x !== null && typeof x === 'object' ? x[k] : undefined), o);
const firstOf = (o, paths) => paths.map((p) => at(o, p)).find((v) => v !== undefined && v !== null && String(v).trim() !== '');

function itemLanguages(items, o) {
    const out = new Map();
    for (const it of Array.isArray(items) ? items : []) {
        const id = firstOf(it, o.id);
        const lang = knownLanguage(String(firstOf(it, o.label) || ''));
        if (id !== undefined && lang && !out.has(String(id))) out.set(String(id), lang);
    }
    return out;
}

//   byFile: Map fileKey -> [languages, any order]; order: languages in item order -> Map fileKey -> unique languages in item order
function sharedFile(byFile, order = []) {
    const rank = (l) => { const i = order.indexOf(l); return i < 0 ? order.length : i; };
    const out = new Map();
    for (const [k, langs] of byFile) out.set(k, [...new Set(langs.filter(Boolean))].sort((a, b) => rank(a) - rank(b)));
    return out;
}

// Every item id, named or not (an id with an unknown label is still an item, never the fallback).
function itemIds(items, o) {
    return new Set((Array.isArray(items) ? items : []).map((it) => firstOf(it, o.id)).filter((id) => id !== undefined).map(String));
}

// defaultFlag: the language of the item flagged default (flag path true), else of the first item; null when that
// item's label is no known language. Only rows of an asked value no item names take it (the fallback ask).
function defaultLanguage(items, o) {
    const list = Array.isArray(items) ? items.filter((it) => it !== null && typeof it === 'object') : [];
    const it = list.find((x) => at(x, o.defaultFlag) === true) || list[0];
    return it ? knownLanguage(String(firstOf(it, o.label) || '')) || null : null;
}

module.exports = { itemLanguages, itemIds, defaultLanguage, sharedFile, at };
