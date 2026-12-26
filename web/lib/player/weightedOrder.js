// The device half of the weighted order (docs/provider-architecture.md
// section 6). This adds the favourite lift (an admin setting: `favourite` on
// the provider record, owner 2026-12-26), the admin order lift (`order` on the
// record) and the direct lift for a row that plays direct in THIS browser
// (route.web `direct` with a direct URL: toSource webDirectUrl). The server
// lifts its own rows by admin order too; a row made in the browser (OneTouch)
// never passed through it (review 2026-12-26). APK twin: Ranking.rank and
// Ranking.menuOrder.
import { order, qualityStep, BAD_FULL, adminShares } from './lift';
import { heightOf } from './trackChoices';
import { orderingWeights, favouriteIds, providerIds, allProviders, liveListLanded } from '../providers';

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

const contextNow = () => ({ favourites: favouriteIds(), admin: adminShares(allProviders()), weights: orderingWeights() });

// The favourite set, admin order and weights, read once per title (freezeForTitle), so a
// live change never reorders what is playing. One exception: a title frozen before
// the live list first landed holds only shipped values (no custom server, no admin
// order). It is read again when that list lands, if nothing was ranked with it yet.
// APK twin: Favourites.landed.
let frozen = null;

function current() {
  if (frozen && !frozen.live && !frozen.used && liveListLanded()) frozen = { ...frozen, ctx: contextNow(), live: true };
  return frozen;
}

/** Read the favourite set and weights for `titleKey`; a call with the same key keeps them. */
export function freezeForTitle(titleKey) {
  if (current() && frozen.key === titleKey) return frozen.ctx;
  frozen = { key: titleKey, ctx: contextNow(), live: liveListLanded(), used: false };
  return frozen.ctx;
}

/** Tests: forget the frozen title. */
export function _resetFrozen() { frozen = null; }

/** The context ordering reads: the open title's frozen set, else the current records. */
export function liftContext() {
  const f = current();
  if (!f) return contextNow();
  f.used = true;
  return f.ctx;
}

/** A row is a favourite when any provider id in its name is ("a+b" rows too). */
export const isFavouriteRow = (s, favourites) => Boolean(s && favourites.size && providerIds(s.provider).some((id) => favourites.has(id)));

/**
 * Favourite weight if its provider is a favourite, plus the admin share of the
 * admin weight (the row's exact provider id, as the server reads it), plus
 * direct weight if it plays direct here.
 */
export function rowLift(s, ctx = liftContext()) {
  if (!s) return 0;
  const admin = ctx.admin ? ctx.admin.get(String(s.provider || '').toLowerCase()) || 0 : 0;
  return (isFavouriteRow(s, ctx.favourites) ? ctx.weights.favourite : 0)
    + admin * ctx.weights.admin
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
