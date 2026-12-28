'use strict';
// late.lateRows of step part "catalogue" (DESIGN 2.5, COVERAGE M17, M65-M67). Rows a source
// built after the call returned are kept per title in a book (one entry per title, the
// oldest title leaves first at titlesMax), each row with its own time (keepMs). The next
// call of the title carries them unless that source answered 2xx this time. The cached
// answer gets them through lib/media/languagesLater rowsLater, and the partial mark goes
// (lib/mmhub/partialHeal healed) when every unheard source answered 2xx and built.

/** The book of late rows (books API of jsonSourceBooks). */
function lateBook(books, { keepMs, titlesMax }) {
    return books.book('lateRows', { ttlMs: keepMs, max: titlesMax });
}

/** Rows still fresh for a title: [{ key, row, source, at }] (expired rows leave). */
function rowsFor(book, titleKey, keepMs, now = Date.now()) {
    const kept = book.get(titleKey);
    if (!kept) return [];
    const fresh = Object.entries(kept).filter(([, e]) => now - e.at <= keepMs);
    if (!fresh.length) { book.delete(titleKey); return []; }
    return fresh.map(([key, e]) => ({ key, ...e }));
}

/** Keep rows for a title: entries [{ key, row, source }]; the title moves to newest. */
function remember(book, titleKey, entries, keepMs, now = Date.now()) {
    const kept = Object.fromEntries(rowsFor(book, titleKey, keepMs, now).map(({ key, ...e }) => [key, e]));
    for (const { key, row, source } of entries) kept[key] = { row, source, at: now };
    if (Object.keys(kept).length) book.set(titleKey, kept);
}

/** Late rows to carry this call: not a key this call has, not from a source that answered 2xx now. Copies. */
function carry(book, titleKey, keepMs, { seenKeys = new Set(), answeredOk = () => false } = {}, now = Date.now()) {
    return rowsFor(book, titleKey, keepMs, now)
        .filter((e) => !seenKeys.has(e.key) && !answeredOk(e.source))
        .map((e) => ({ ...e.row }));
}

/**
 * The heal check: every unheard source ended 2xx with every new row built (oks all true) and no
 * row dropped. Returns true when the partial mark may go.
 */
function healsAll(oks, droppedCount = 0) {
    return oks.length > 0 && oks.every(Boolean) && droppedCount === 0;
}

module.exports = { lateBook, rowsFor, remember, carry, healsAll };
