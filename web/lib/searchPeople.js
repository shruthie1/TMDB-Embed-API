import data from './data/search-people.json';
import { prepName, prepQuery, matchTier, TIER } from './searchRank';
import { lookupIndex, indexRecord } from './searchIndex';
import { ALIASES } from './searchAliases';

/**
 * Cast and directors of the indexed Indian films, built by
 * scripts/build-search-index.mjs (search-people.json), plus TMDB
 * also_known_as and the reviewed nicknames in searchAliases.js. Used for what
 * TMDB's literal search cannot do: a person typed by romanisation ("prabas")
 * or nickname ("jr ntr"), a title plus a person ("leo vijay", "jailar rajini")
 * and a person's films when TMDB answers nothing.
 */
let people = null;

const withoutInitials = (name) => {
  const words = String(name).split(/[\s.]+/).filter(Boolean);
  const kept = words.filter(w => w.length > 1);
  return kept.length && kept.length < words.length ? kept.join(' ') : '';
};

function load() {
  if (people) return people;
  const f = Object.fromEntries(data.fields.map((name, i) => [name, i]));
  people = data.rows.map(r => ({
    id: r[f.id], name: r[f.name], popularity: r[f.popularity], profile_path: r[f.profile_path] || null,
    department: r[f.department], films: r[f.films], pn: prepName(r[f.name]),
    aka: (r[f.aka] || []).map(prepName),
    // "S. S. Rajamouli" is typed "rajamouli". Exact spelling only: by
    // skeleton "dhootha" was J. P. Dutta.
    bare: withoutInitials(r[f.name]) ? prepName(withoutInitials(r[f.name])) : null,
    nick: (ALIASES[r[f.id]] || []).map(prepName),
  }));
  return people;
}

const indexFilms = (p) => p.films.map(indexRecord).filter(Boolean).sort((a, b) => b.vote_count - a.vote_count);

/** Index movie ids of a person, most voted first. */
export function filmsOf(personId) {
  const p = load().find(x => x.id === personId);
  return p ? indexFilms(p).map(m => m.id) : [];
}

/**
 * How well a query names a person: { tier, nick }. The name may match as a
 * prefix ("samantha" = Samantha Ruth Prabhu, 4+ letters); an alias or
 * nickname only as a whole ("ntr", never "nt").
 */
function personMatch(pq, p) {
  const whole = (pn) => { const t = matchTier(pq, pn); return t >= TIER.SKEL_EXACT ? t : 0; };
  const nick = Math.max(0, ...p.nick.map(whole));
  // A short TMDB alias ("Kenny" for Vikram, "AK", "Lal") lists the person
  // but cannot make them the lead: only 2+ words or 8+ letters can.
  // A name in an Indian script ("ప్రభాస్") is unambiguous and may lead.
  const akaTier = (pn) => {
    const t = whole(pn);
    return pn.words.length > 1 || pn.nc.length >= 8 || /[^\u0000-\u024f]/.test(pn.n) ? t : Math.min(t, TIER.PREFIX);
  };
  const aka = Math.max(0, ...p.aka.map(akaTier),
    p.bare && matchTier(pq, p.bare) >= TIER.COMPACT_EXACT ? matchTier(pq, p.bare) : 0);
  let name = matchTier(pq, p.pn);
  // Long names are spelled with other vowels ("vijay devarakonda" for
  // Deverakonda): same consonants, whole name, 10+ letters, counts as exact.
  if (name === TIER.CONS_EXACT && pq.nc.length >= 10) name = TIER.SKEL_EXACT;
  if (name < TIER.SKEL_EXACT && (name < TIER.PREFIX || pq.nc.length < 4)) name = 0;
  return { tier: Math.max(nick, aka, name), nick: nick > 0 };
}

/** A person row in TMDB /search/multi person shape, known_for from the index. */
function asTmdb(p, match) {
  return { id: p.id, media_type: 'person', name: p.name, popularity: p.popularity, profile_path: p.profile_path,
    known_for_department: p.department, known_for: indexFilms(p),
    __local: true, __indexed: p.films.length, __aliasTier: match.tier, __nick: match.nick,
    __firstWord: Boolean(match.firstWord) };
}

/**
 * People the query names, nickname hits first, then by match and popularity.
 * Each carries __aliasTier, the tier personEntries should use for it.
 */
export function lookupPeople(pq) {
  if (!pq?.n) return [];
  const rows = load().map(p => ({ p, match: personMatch(pq, p) }));
  // "trivikram" = Trivikram Srinivas: a 6+ letter word that is the whole
  // first name of exactly one person with 8+ indexed films counts as their
  // name. personEntries still yields to a more popular TMDB namesake.
  if (pq.words.length === 1 && pq.nc.length >= 6) {
    const firsts = rows.filter(x => x.p.pn.words[0] === pq.n && x.p.films.length >= 8);
    if (firsts.length === 1 && firsts[0].match.tier < TIER.SKEL_EXACT) {
      firsts[0].match = { ...firsts[0].match, tier: TIER.SKEL_EXACT, firstWord: true };
    }
  }
  return rows.filter(x => x.match.tier > 0)
    .sort((a, b) => (b.match.nick - a.match.nick) || (b.match.tier - a.match.tier) || (b.p.popularity - a.p.popularity))
    .slice(0, 5).map(x => asTmdb(x.p, x.match));
}

/**
 * Films matched by a title plus a person, either order: "leo vijay",
 * "vikram kamal", "jailar rajini". The person part must name someone (a name
 * prefix or a whole nickname) and the title part one of their films, typos
 * allowed since the list is short. A query that is itself an exact indexed
 * title or a person's name is never split ("sita ramam", "mahesh babu").
 */
// More words than a title plus a name: splitting them costs CPU (100 words
// took 962 ms) and finds nothing.
const MAX_SPLIT_WORDS = 6;

export function creditMatches(text) {
  const words = String(text || '').split(' ').filter(Boolean);
  if (words.length < 2 || words.length > MAX_SPLIT_WORDS) return [];
  if (lookupIndex(text).some(x => x.tier >= TIER.SKEL_EXACT)) return [];
  const whole = prepQuery(text);
  if (load().some(p => personMatch(whole, p).tier >= TIER.SKEL_EXACT)) return [];
  const out = new Map();
  for (let cut = 1; cut < words.length; cut++) {
    for (const [titlePart, personPart] of [[words.slice(0, cut), words.slice(cut)], [words.slice(cut), words.slice(0, cut)]]) {
      const pp = prepQuery(personPart.join(' '));
      if (pp.nc.length < 3) continue;
      const tq = prepQuery(titlePart.join(' '));
      for (const p of load()) {
        const m = personMatch(pp, p);
        if (m.tier < TIER.PREFIX) continue;
        for (const id of p.films) {
          const film = indexRecord(id);
          if (!film) continue;
          const tier = Math.max(matchTier(tq, prepName(film.title)),
            film.original_title ? matchTier(tq, prepName(film.original_title)) : 0);
          if (tier >= TIER.TYPO && !(out.get(id)?.tier >= tier)) out.set(id, { m: film, tier });
        }
      }
    }
  }
  return [...out.values()].map(x => ({ ...x.m, __creditTier: x.tier }));
}

/**
 * Title + person splits whose person part names someone exactly, for films
 * outside the index ("kushi pawan kalyan": Khushi, 2001): [{ id, titleText }].
 * The caller matches titleText against that person's TMDB credits.
 */
export function personSplits(text) {
  const words = String(text || '').split(' ').filter(Boolean);
  if (words.length < 2 || words.length > MAX_SPLIT_WORDS) return [];
  if (lookupIndex(text).some(x => x.tier >= TIER.SKEL_EXACT)) return [];
  const whole = prepQuery(text);
  if (load().some(p => personMatch(whole, p).tier >= TIER.SKEL_EXACT)) return [];
  const out = [];
  for (let cut = 1; cut < words.length; cut++) {
    for (const [titlePart, personPart] of [[words.slice(0, cut), words.slice(cut)], [words.slice(cut), words.slice(0, cut)]]) {
      const pp = prepQuery(personPart.join(' '));
      if (pp.nc.length < 4) continue;
      const best = load().map(p => ({ p, t: personMatch(pp, p).tier })).filter(x => x.t >= TIER.SKEL_EXACT)
        .sort((a, b) => b.p.popularity - a.p.popularity)[0];
      if (best && !out.some(o => o.id === best.p.id)) out.push({ id: best.p.id, titleText: titlePart.join(' ') });
    }
  }
  return out.slice(0, 2);
}
