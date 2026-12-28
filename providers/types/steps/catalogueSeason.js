'use strict';
// find.seasonAsItem of step part "catalogue" (DESIGN 2.2, review 16). A series item lists its
// seasons; a season entry may name another item id whose details hold that season's episodes.
const { at } = require('./catalogueMatch');

/**
 * The season decision for a series: { notListed } when seasons are listed and this one is not
 * (an empty list goes on with the item itself), { itemId } when the entry names another item,
 * else null (this item holds the season).
 */
function seasonPick(details, season, { list = 'seasons', number = 'number', itemField = 'movieId' } = {}, itemId = null) {
    const seasons = at(details, list);
    const all = Array.isArray(seasons) ? seasons : [];
    const entry = all.find((x) => at(x, number) === season);
    if (all.length && !entry) return { notListed: `season ${season} not listed (has ${all.map((x) => at(x, number)).join(',')})` };
    const other = entry ? at(entry, itemField) : null;
    return other != null && String(other) !== String(itemId) ? { itemId: String(other) } : null;
}

/** The episode: films take the first, series the one with this number; null when none has an id. */
function episodePick(episodes, { type, episode, number = 'number', id = 'id' } = {}) {
    const list = Array.isArray(episodes) ? episodes : [];
    const ep = type === 'tv' ? list.find((e) => at(e, number) === episode) : list[0];
    return ep && at(ep, id) ? ep : null;
}

module.exports = { seasonPick, episodePick };
