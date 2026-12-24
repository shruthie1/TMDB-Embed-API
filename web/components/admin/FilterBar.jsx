'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useUrlState } from '../../lib/adminUrlState';
import AdminIcon from './AdminIcon';

const DEBOUNCE_MS = 250;

/**
 * Search and filter state, kept in the URL (?q=…&client=apk).
 *   const FILTERS = [{ key: 'client', label: 'Client', options: [{ value: 'web', label: 'Web' }] }];
 *   const fs = useFilterState(FILTERS);           // define FILTERS at module level
 *   fs.q, fs.values.client (an array), fs.set({ client: ['apk'] }), fs.clear()
 * Apply them with searchRows / filterRows from lib/adminTable.js.
 */
export function useFilterState(filters = [], { searchKey = 'q' } = {}) {
  const schema = useMemo(() => {
    const s = { [searchKey]: { type: 'string', default: '' } };
    for (const f of filters) s[f.key] = { type: 'list', values: f.options.map((o) => o.value) };
    return s;
  }, [filters, searchKey]);
  const [state, setState] = useUrlState(schema);
  const values = {};
  for (const f of filters) values[f.key] = state[f.key];
  const active = Boolean(state[searchKey]) || filters.some((f) => state[f.key].length);
  return {
    q: state[searchKey],
    values,
    active,
    searchKey,
    set: setState,
    clear: () => setState(Object.fromEntries(Object.keys(schema).map((k) => [k, schema[k].type === 'list' ? [] : '']))),
  };
}

/**
 * The controls for useFilterState: a search box, one select per filter, a
 * Clear button and the "3 of 10" count. Wraps on a phone.
 */
export default function FilterBar({ state, filters = [], searchLabel = 'Search', searchPlaceholder, shown, total, children }) {
  const [text, setText] = useState(state.q);
  const timer = useRef(null);
  const typing = useRef(false);
  // The URL changed from outside (Back, Clear, a link): show it.
  useEffect(() => { if (!typing.current) setText(state.q); }, [state.q]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onText = (v) => {
    setText(v);
    typing.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { typing.current = false; state.set({ [state.searchKey]: v }); }, DEBOUNCE_MS);
  };
  const clear = () => { clearTimeout(timer.current); typing.current = false; setText(''); state.clear(); };

  return (
    <div className="con-filters" role="search">
      <label className="con-field con-field-search">
        <span className="con-sr">{searchLabel}</span>
        <AdminIcon name="search" size={16} />
        <input type="search" className="con-input" value={text} placeholder={searchPlaceholder || searchLabel}
               aria-label={searchLabel} onChange={(e) => onText(e.target.value)}
               onKeyDown={(e) => { if (e.key === 'Enter') { clearTimeout(timer.current); typing.current = false; state.set({ [state.searchKey]: text }); } }} />
      </label>
      {filters.map((f) => (
        <label key={f.key} className="con-field con-field-select">
          <span className="con-field-label">{f.label}</span>
          <select className="con-select" aria-label={f.label} value={state.values[f.key][0] || ''}
                  onChange={(e) => state.set({ [f.key]: e.target.value ? [e.target.value] : [] })}>
            <option value="">All</option>
            {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      ))}
      {children}
      <div className="con-filters-end">
        {shown != null && total != null && <span className="con-count" aria-live="polite">{shown === total ? `${total} shown` : `${shown} of ${total} shown`}</span>}
        {(state.active || text) && <button type="button" className="con-btn con-btn-ghost con-btn-sm" onClick={clear}>Clear filters</button>}
      </div>
    </div>
  );
}
