#!/usr/bin/env node
/**
 * Build the local Indian title index that search ranks against.
 *
 * TMDB's /search is literal and ranks by its own relevance, so a short prefix
 * such as "pu" or "sala" rarely surfaces Pushpa or Salaar. A small local list
 * of the popular Indian titles fixes that without a request per keystroke.
 *
 * Run by hand (it is never built on a request), then commit the output:
 *   node web/scripts/build-search-index.mjs
 * Measured 2026-12-21: 250 requests, 12.8 s, 2,876 titles (2026-11-15: ~2,850).
 * It then writes search-people.json, the cast and directors of those films
 * plus their also_known_as: 3,263 requests, 95 s, 2,003 people
 * (2026-12-25). A full run is ~3,500 requests, ~110 s. ONLY=people rebuilds
 * just that file from the committed title index. English rows (about 600,
 * 30 requests) are part of a full run; ONLY=english refreshes only them.
 *
 * The key comes from TMDB_V3_KEY in the environment or web/.env.local. It is
 * never printed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const OUT = path.join(webDir, 'lib', 'data', 'search-index.json');
const PEOPLE_OUT = path.join(webDir, 'lib', 'data', 'search-people.json');
// ONLY=people rebuilds the cast file from the committed title index.
const ONLY = process.env.ONLY || '';

function readKey() {
  if (process.env.TMDB_V3_KEY) return process.env.TMDB_V3_KEY.trim();
  try {
    const env = fs.readFileSync(path.join(webDir, '.env.local'), 'utf8');
    const m = env.match(/^TMDB_V3_KEY=(.*)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
  } catch { return ''; }
}

const KEY = readKey();
if (!KEY) { console.error('TMDB_V3_KEY not set (env or web/.env.local)'); process.exit(1); }

const BASE = process.env.TMDB_API_BASE || 'https://api.tmdb.org/3';
const LANGS = ['te', 'ta', 'hi', 'ml', 'kn'];
const TYPES = ['movie', 'tv'];
const PAGES = Number(process.env.PAGES || 25);
// English (2026-12-25): the best-known films and series, 15 pages each of
// popularity order with 300+ votes, about 600 rows. Fewer than the Indian
// lists so a typed query still finds the Indian title first. Kept out of the
// people file: Hollywood casts are not what this search is for.
const ENGLISH_PAGES = Number(process.env.ENGLISH_PAGES || 15);
const ENGLISH_VOTES = '300';

let rows;
if (ONLY === 'people') {
  rows = JSON.parse(fs.readFileSync(OUT, 'utf8')).rows;
} else if (ONLY === 'english') {
  // ONLY=english refreshes the English rows and keeps every other row and
  // builtAt as they are (the Indian rows stay as old as they were).
  rows = await buildTitles({ english: true });
} else {
  rows = await buildTitles();
}
if (ONLY !== 'english') await buildPeople(rows);

async function buildTitles({ english = false } = {}) {
const jobs = [];
if (!english) for (const lang of LANGS) for (const type of TYPES) for (let p = 1; p <= PAGES; p++) jobs.push({ lang, type, p });
for (const type of TYPES) for (let p = 1; p <= ENGLISH_PAGES; p++) jobs.push({ lang: 'en', type, p });

const out = new Map();
let reqs = 0, fail = 0;
const t0 = Date.now();
// Latin-script original titles help matching; native-script ones never match
// a typed query, so they are dropped to keep the file small.
const latin = (s) => /[a-z]/i.test(s || '');

async function worker() {
  while (jobs.length) {
    const { lang, type, p } = jobs.shift();
    reqs++;
    const qs = new URLSearchParams({
      api_key: KEY, with_original_language: lang, sort_by: 'popularity.desc',
      'vote_count.gte': lang === 'en' ? ENGLISH_VOTES : '3', include_adult: 'false', page: String(p),
    });
    try {
      const r = await fetch(`${BASE}/discover/${type}?${qs}`);
      if (!r.ok) { fail++; continue; }
      const d = await r.json();
      for (const m of d.results || []) {
        const title = m.title || m.name;
        const orig = m.original_title || m.original_name || '';
        const date = m.release_date || m.first_air_date || '';
        out.set(`${type}-${m.id}`, [
          m.id, type === 'tv' ? 1 : 0, title,
          latin(orig) && orig !== title ? orig : '',
          m.original_language, date ? Number(date.slice(0, 4)) : 0,
          Math.round((m.popularity || 0) * 100) / 100, m.vote_count || 0,
          Math.round((m.vote_average || 0) * 10) / 10, m.poster_path || '',
        ]);
      }
    } catch { fail++; }
  }
}
await Promise.all(Array.from({ length: 8 }, worker));

const prev = english ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
// ONLY=english: every non-English row of the committed index, unchanged.
for (const r of prev ? prev.rows.filter(x => x[4] !== 'en') : []) {
  const k = `${r[1] ? 'tv' : 'movie'}-${r[0]}`;
  if (!out.has(k)) out.set(k, r);
}
const rows = [...out.values()].sort((a, b) => b[6] - a[6]);
const doc = {
  builtAt: prev ? prev.builtAt : new Date().toISOString().slice(0, 10),
  fields: ['id', 'tv', 'title', 'original_title', 'original_language', 'year',
           'popularity', 'vote_count', 'vote_average', 'poster_path'],
  rows,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(doc));
console.log(`reqs=${reqs} fail=${fail} titles=${rows.length} bytes=${fs.statSync(OUT).size} ms=${Date.now() - t0}`);
if (fail > reqs * 0.1) process.exit(2);
return rows;
}

/**
 * Cast and directors of the index's films with 5+ votes, so search can read
 * "leo vijay" as a title plus a person, list a person's films, and match a
 * person by romanisation ("prabas"). TV is left out: serial casts are not
 * what people type. Measured 2026-12-25: ~1,850 requests.
 * Row: [id, name, popularity, profile_path, department, [film ids]].
 */
async function buildPeople(titleRows) {
  const films = titleRows.filter(r => r[1] === 0 && r[7] >= 5 && r[4] !== 'en').map(r => r[0]);
  const people = new Map();
  let reqs = 0, fail = 0;
  const t0 = Date.now();
  const add = (p, dept, film) => {
    const cur = people.get(p.id) || [p.id, p.name, 0, p.profile_path || '', dept, []];
    cur[2] = Math.max(cur[2], Math.round((p.popularity || 0) * 100) / 100);
    if (!cur[3] && p.profile_path) cur[3] = p.profile_path;
    if (!cur[5].includes(film)) cur[5].push(film);
    people.set(p.id, cur);
  };
  const queue = [...films];
  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      reqs++;
      try {
        const r = await fetch(`${BASE}/movie/${id}/credits?${new URLSearchParams({ api_key: KEY })}`);
        if (!r.ok) { fail++; continue; }
        const d = await r.json();
        for (const c of (d.cast || []).filter(c => c.order < 6)) add(c, 'Acting', id);
        for (const c of (d.crew || []).filter(c => c.job === 'Director')) add(c, 'Directing', id);
      } catch { fail++; }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  // One-film unknowns add size and namesakes, not answers.
  const rows = [...people.values()].filter(p => p[5].length >= 2 || p[2] >= 1)
    .sort((a, b) => b[2] - a[2]);
  // Latin and Indian-script also_known_as of the better-known people
  // ("Rajnikanth", "Thalapathy Vijay", "చిరంజీవి"). Nicknames TMDB lacks live in lib/searchAliases.js.
  const latinName = (s) => /^[\p{Script=Latin}\s.'-]+$/u.test(s) && /[a-z]/i.test(s);
  const indicName = (s) => /^[\p{Script=Telugu}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Kannada}\p{Script=Malayalam}\s.'-]+$/u.test(s);
  const akaQueue = rows.filter(p => p[5].length >= 3 || p[2] >= 1);
  async function akaWorker() {
    while (akaQueue.length) {
      const p = akaQueue.shift();
      reqs++;
      try {
        const r = await fetch(`${BASE}/person/${p[0]}?${new URLSearchParams({ api_key: KEY })}`);
        if (!r.ok) { fail++; continue; }
        const d = await r.json();
        const names = [...new Set((d.also_known_as || []).map(s => s.trim()))]
          .filter(s => s.toLowerCase() !== p[1].toLowerCase());
        // Plus names in Indian scripts ("ప్రభాస్", "रजनीकांत"), typed on Indian keyboards.
        const aka = [...names.filter(latinName).slice(0, 5), ...names.filter(indicName).slice(0, 5)];
        if (aka.length) p[6] = aka;
      } catch { fail++; }
    }
  }
  await Promise.all(Array.from({ length: 8 }, akaWorker));
  const doc = { builtAt: new Date().toISOString().slice(0, 10),
    fields: ['id', 'name', 'popularity', 'profile_path', 'department', 'films', 'aka'], rows };
  fs.writeFileSync(PEOPLE_OUT, JSON.stringify(doc));
  console.log(`people reqs=${reqs} fail=${fail} people=${rows.length} bytes=${fs.statSync(PEOPLE_OUT).size} ms=${Date.now() - t0}`);
  if (fail > reqs * 0.1) process.exit(2);
}
