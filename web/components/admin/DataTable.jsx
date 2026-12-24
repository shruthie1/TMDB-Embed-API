'use client';
import { useMemo, useState } from 'react';
import { nextSort, sortRows } from '../../lib/adminTable';
import { useUrlState } from '../../lib/adminUrlState';
import AdminIcon from './AdminIcon';
import { EmptyState, ErrorState, Skel } from './States';

/**
 * A sortable table with a sticky header. Below 720 px each row becomes a card
 * (CSS only, one DOM, so nothing changes on resize or hydration).
 *
 * columns [{ key, label, align?: 'num', render?(row), sortValue?(row),
 *            sortable?: true, defaultDir?: 'desc'|'asc',
 *            phone?: 'title' | 'show' | 'hide', width? }]
 *   phone 'title' is the card heading (one column), 'hide' drops the cell
 *   on a phone. The first column is the title when none is marked.
 * rows, rowKey(row)
 * rowHref(row)   the title cell becomes a link and the whole row clicks
 * sortParam      keep the sort in the URL under this key (?sortParam=key.dir)
 * defaultSort    { key, dir }
 * loading | error (+ onRetry) | empty: { title, hint, action }
 * Search and filters are FilterBar's job: pass the rows already filtered.
 */
export default function DataTable({
  label, columns, rows = [], rowKey = (r, i) => i, rowHref, sortParam, defaultSort = null,
  loading = false, error = null, onRetry, empty = { title: 'Nothing to show.' }, skeletonRows = 5, caption,
}) {
  const schema = useMemo(() => (sortParam ? { [sortParam]: { type: 'string', default: '' } } : {}), [sortParam]);
  const [url, setUrl] = useUrlState(schema);
  const [local, setLocal] = useState(defaultSort);
  let sort = local;
  if (sortParam) {
    const [key, dir] = String(url[sortParam] || '').split('.');
    sort = key && columns.some((c) => c.key === key) ? { key, dir: dir === 'asc' ? 'asc' : 'desc' } : defaultSort;
  }
  const setSort = (s) => (sortParam ? setUrl({ [sortParam]: `${s.key}.${s.dir}` }) : setLocal(s));
  const sorted = useMemo(() => sortRows(rows, sort || {}, columns), [rows, sort, columns]);
  const titleKey = (columns.find((c) => c.phone === 'title') || columns[0]).key;

  const cell = (c, r) => (c.render ? c.render(r) : (r[c.key] ?? <span className="con-muted">No data</span>));

  let tbody;
  if (loading) {
    tbody = Array.from({ length: skeletonRows }, (_, i) => (
      <tr key={`s${i}`} className="con-tr-skel">{columns.map((c) => <td key={c.key} className={c.align === 'num' ? 'con-num' : ''}><Skel w={c.align === 'num' ? '50%' : '70%'} h={12} /></td>)}</tr>
    ));
  } else if (!error && rows.length) {
    tbody = sorted.map((r, i) => {
      const href = rowHref ? rowHref(r) : null;
      return (
        <tr key={rowKey(r, i)} data-key={rowKey(r, i)} className={href ? 'con-tr-link' : ''}>
          {columns.map((c) => (
            <td key={c.key} data-label={c.label} className={[
              c.align === 'num' ? 'con-num' : '', c.key === titleKey ? 'con-td-title' : '', c.phone === 'hide' ? 'con-phone-hide' : '',
            ].join(' ').trim() || undefined}>
              {href && c.key === titleKey ? <a className="con-row-link" href={href}>{cell(c, r)}</a> : cell(c, r)}
            </td>
          ))}
        </tr>
      );
    });
  }

  return (
    <div className="con-table-wrap">
      {caption && <p className="con-table-caption" aria-live="polite">{caption}</p>}
      <table className="con-table con-table-cards" aria-label={label} aria-busy={loading || undefined}>
        <thead>
          <tr>
            {columns.map((c) => {
              const sortable = c.sortable !== false;
              const on = sort && sort.key === c.key;
              const ariaSort = on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined;
              return (
                <th key={c.key} scope="col" aria-sort={ariaSort} className={c.align === 'num' ? 'con-num' : ''} style={c.width ? { width: c.width } : undefined}>
                  {sortable ? (
                    <button type="button" className={`con-sort ${on ? 'con-sort-on' : ''}`}
                            onClick={() => setSort(nextSort(sort, c.key, c.defaultDir || (c.align === 'num' ? 'desc' : 'asc')))}>
                      {c.label}
                      <AdminIcon name={on ? (sort.dir === 'asc' ? 'up' : 'down') : 'sort'} size={12} strokeWidth={2} />
                    </button>
                  ) : c.label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>{tbody}</tbody>
      </table>
      {!loading && error && <ErrorState message={error} onRetry={onRetry} compact />}
      {!loading && !error && !rows.length && <EmptyState title={empty.title} hint={empty.hint} action={empty.action} compact />}
    </div>
  );
}
