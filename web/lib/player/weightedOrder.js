// The device half of the weighted order (docs/provider-architecture.md
// section 6). The server already applied admin order; this adds the favourite
// lift (an admin setting: `favourite` on the provider record, owner
// 2026-12-26) and the direct lift for a row that plays direct in THIS browser
// (route.web `direct` with a direct URL: toSource webDirectUrl). APK twin:
// Ranking.rank and Ranking.menuOrder.
import { order, qualityStep, BAD_FULL } from './lift';
import { heightOf } from './trackChoices';
import { orderingWeights, favouriteIds, providerIds } from '../providers';

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * { bad, learned, step } for one row: the server's `rankFacts` when it sent
 * them; otherwise step from the row height, bad 0 and no `learned` (an old
 * server, or a row made on the device). A row the byte check refused
 * (bytesRefused) is known bad: bad 5.
 */
export function rowFacts(s) {
  const f = s && s.rankFacts && typeof s.rankFacts === 'object' ? s.rankFacts : {};
  const facts = { bad: num(f.bad) ? f.bad : 0, step: num(f.step) ? f.step : qualityStep(heightOf(s || {})) };
  if (num(f.learned)) facts.learned = f.learned;
  if (s?.bytesRefused) facts.bad = Math.max(facts.bad, BAD_FULL);
  return facts;
}

// The favourite set and weights, read once per title (freezeForTitle), so a
// live list that lands mid-title never reorders what is playing.
let frozen = null;

/** Read the favourite set and weights for `titleKey`; a call with the same key keeps them. */
export function freezeForTitle(titleKey) {
  if (frozen && frozen.key === titleKey) return frozen.ctx;
  frozen = { key: titleKey, ctx: { favourites: favouriteIds(), weights: orderingWeights() } };
  return frozen.ctx;
}

/** Tests: forget the frozen title. */
export function _resetFrozen() { frozen = null; }

/** The context ordering reads: the open title's frozen set, else the current records. */
export function liftContext() {
  return frozen ? frozen.ctx : { favourites: favouriteIds(), weights: orderingWeights() };
}

/** A row is a favourite when any provider id in its name is ("a+b" rows too). */
export const isFavouriteRow = (s, favourites) => Boolean(s && favourites.size && providerIds(s.provider).some((id) => favourites.has(id)));

/** Favourite weight if its provider is a favourite, plus direct weight if it plays direct here. */
export function rowLift(s, ctx = liftContext()) {
  if (!s) return 0;
  return (isFavouriteRow(s, ctx.favourites) ? ctx.weights.favourite : 0)
    + (s.webDirectUrl ? ctx.weights.direct : 0);
}

/**
 * Apply the lift to `list` (already in today's order). `sourceOf(item)` gives
 * the row; `group(row)` its group, which no row ever leaves; `extra(row,
 * above)` a fixed cost for keys that are not facts. Returns a new array.
 * Nothing lifted: the same order.
 */
export function liftOrder(list, { sourceOf = (x) => x, group, extra = null, ctx = liftContext() } = {}) {
  if (!Array.isArray(list) || list.length < 2) return list;
  const items = list.map((x) => {
    const s = sourceOf(x);
    return { src: s, group: group(s), lift: rowLift(s, ctx), facts: rowFacts(s) };
  });
  if (items.every((it) => it.lift === items[0].lift)) return list;
  const more = extra ? (row, above) => extra(row.src, above.src) : null;
  return order(items, ctx.weights, more).map((i) => list[i]);
}
