'use strict';
// Part C (proof) helper: a per-host guess that a host's segments are disguised (image heads), kept in a book.
// A known guess is used at once; an unknown host starts one background check (never awaited by the caller) and
// gives null. The row's own first segment verdict always replaces the guess (the caller's job).
//   hostGuess(book, inflight, url, check) -> true | false | null
//   book: a part book ({ get, set }) with the record's ttl; inflight: Map host -> Promise (one check per host).
//   check(url) -> Promise<true | false | null>; null (unknown) is not kept.
const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };

function hostGuess(book, inflight, url, check, log = () => {}) {
    const host = hostOf(url);
    if (!host) return null;
    if (book.has(host)) return book.get(host);
    if (!inflight.has(host)) {
        const p = Promise.resolve().then(() => check(url)).catch(() => null)
            .then((d) => { if (d !== null && d !== undefined) book.set(host, d); log(`segment check host=${host} disguised=${d == null ? 'unknown' : d}`); })
            .finally(() => inflight.delete(host));
        inflight.set(host, p);
    }
    return null;
}

module.exports = { hostGuess };
