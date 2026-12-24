/**
 * Search, filter and sort for admin tables. Pure; test/adminTable.test.js.
 * Missing values (null, undefined, '') always sort last, whatever the
 * direction, so "no data" never looks like the best or the worst row.
 */

const missing = (v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));

/** Keep rows where every word of `q` appears in one of `fields`. */
export function searchRows(rows, q, fields) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = fields.map((f) => (typeof f === 'function' ? f(r) : r[f])).filter((v) => !missing(v)).join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * filters: { key: [allowed values] }. An empty list does not filter.
 * accessors: { key: (row) => value } when the value is not row[key].
 */
export function filterRows(rows, filters = {}, accessors = {}) {
  const active = Object.entries(filters).filter(([, v]) => Array.isArray(v) && v.length);
  if (!active.length) return rows;
  return rows.filter((r) => active.every(([key, allowed]) => {
    const v = accessors[key] ? accessors[key](r) : r[key];
    return allowed.includes(missing(v) ? '' : String(v));
  }));
}

/** sort: { key, dir: 'asc'|'desc' }. columns may give sortValue(row). */
export function sortRows(rows, sort = {}, columns = []) {
  if (!sort || !sort.key) return rows;
  const col = columns.find((c) => c.key === sort.key);
  const get = col && col.sortValue ? col.sortValue : (r) => r[sort.key];
  const sign = sort.dir === 'asc' ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: get(r) }))
    .sort((a, b) => {
      const am = missing(a.v);
      const bm = missing(b.v);
      if (am || bm) return am === bm ? a.i - b.i : am ? 1 : -1;
      let c;
      if (typeof a.v === 'number' && typeof b.v === 'number') c = a.v - b.v;
      else c = String(a.v).localeCompare(String(b.v), 'en', { sensitivity: 'base', numeric: true });
      return c === 0 ? a.i - b.i : c * sign;
    })
    .map((x) => x.r);
}

/** A click on a header: a new column starts at its default direction. */
export function nextSort(current, key, defaultDir = 'desc') {
  if (!current || current.key !== key) return { key, dir: defaultDir };
  return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
}
