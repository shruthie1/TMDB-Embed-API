'use client';
import { useMemo, useRef, useState } from 'react';
import { fmtCount } from '../../../lib/adminFormat';
import { sortRows } from '../../../lib/adminTable';
import { useUrlState, writeParams } from '../../../lib/adminUrlState';
import AdminIcon from '../AdminIcon';
import DataTable from '../DataTable';
import FilterBar, { useFilterState } from '../FilterBar';
import { Panel } from '../States';
import {
  CLIENT_FILTER, LISTS, LIST_MAX, OUTCOME_FILTER, TYPE_FILTER, clientLabel, filterTitles, findTitle, languageOptions, plural, titleName,
} from './playsModel';
import TitleDrawer from './TitleDrawer';
import { Languages, TitleCell, When } from './TitleParts';
import s from './plays.module.css';

// ?list=recent|top and ?open=<type>:<tmdbId>, beside the filters (?q, ?lang, ...).
const VIEW = {
  list: { type: 'enum', values: LISTS.map((l) => l.value), default: 'recent' },
  open: { type: 'string', default: '' },
  sort: { type: 'string', default: '' },   // DataTable sortParam, read here to sort before paging
};
export const PAGE = 20;
const TABLE_LABEL = { recent: 'Recently played', top: 'Most played' };
const DEFAULT_SORT = { recent: { key: 'lastAt', dir: 'desc' }, top: { key: 'plays', dir: 'desc' } };

const count = (v) => fmtCount(v) ?? <span className="con-muted">No data</span>;

function columns(now, pending) {
  return [
    { key: 'title', label: 'Title', phone: 'title', sortValue: (t) => titleName(t), render: (t) => <TitleCell t={t} now={now} pending={pending} /> },
    { key: 'languages', label: 'Audio', sortable: false, render: (t) => <Languages list={t.languages} /> },
    { key: 'clients', label: 'Client', sortable: false, render: (t) => (t.clients.length ? t.clients.map(clientLabel).join(', ') : <span className="con-muted">Unknown</span>) },
    { key: 'plays', label: 'Plays', align: 'num', render: (t) => count(t.plays) },
    { key: 'fails', label: 'Failed', align: 'num', render: (t) => (t.fails ? <span className={s.failed}>{fmtCount(t.fails)}</span> : t.fails === 0 ? <span className={s.zero}>0</span> : count(null)) },
    { key: 'lastAt', label: 'Last played', align: 'num', phone: 'hide', render: (t) => <When at={t.lastAt} now={now} /> },
  ];
}

/** Recent and Most played, one table with a switch, search, filters and a detail drawer. */
export default function TitleList({ data, loading, range, now }) {
  const [view, setView] = useUrlState(VIEW);
  const langs = languageOptions(data);
  const langKey = langs.map((o) => o.value).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const filters = useMemo(() => [{ key: 'lang', label: 'Language', options: langs }, CLIENT_FILTER, OUTCOME_FILTER, TYPE_FILTER], [langKey]);
  const fs = useFilterState(filters);
  const all = data ? data[view.list] : [];
  const rows = filterTitles(all, { q: fs.q, ...fs.values });
  const cols = useMemo(() => columns(now, data?.titlesPending > 0), [now, data?.titlesPending]);
  // Sort the whole filtered list, then show it a page at a time (DataTable keeps the same order).
  const [sk, sd] = String(view.sort || '').split('.');
  const sort = sk && cols.some((c) => c.key === sk) ? { key: sk, dir: sd === 'asc' ? 'asc' : 'desc' } : DEFAULT_SORT[view.list];
  const sorted = sortRows(rows, sort, cols);
  const pageKey = [view.list, view.sort, fs.q, ...Object.values(fs.values).map((v) => v.join(','))].join('|');
  const [paging, setPaging] = useState({ key: pageKey, n: PAGE });
  const limit = paging.key === pageKey ? paging.n : PAGE;
  const visible = sorted.slice(0, limit);
  const more = sorted.length - visible.length;
  const segRefs = useRef([]);

  const hrefOf = (t) => (typeof window === 'undefined' ? null : `${window.location.pathname}${writeParams(window.location.search, VIEW, { open: t.key })}`);
  // The row link keeps a real href (open in a new tab works); a plain click opens the drawer in place.
  const onClick = (e) => {
    const a = e.target.closest?.('a.con-row-link');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const key = a.closest('tr')?.getAttribute('data-key');
    if (!key) return;
    e.preventDefault();
    setView({ open: key });
  };
  const pickList = (i) => { setView({ list: LISTS[i].value }); segRefs.current[i]?.focus(); };
  const onSegKey = (e, i) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    pickList((i + d + LISTS.length) % LISTS.length);
  };

  const empty = fs.active
    ? { title: 'No title matches these filters.', hint: 'Clear the filters to see every title.', action: <button type="button" className="con-btn con-btn-sm" onClick={fs.clear}>Clear filters</button> }
    : { title: 'No plays in this range.', hint: 'Titles show here after the first playback report.' };
  const listDesc = view.list === 'top' ? `Up to ${LIST_MAX} titles with the most plays` : `Up to ${LIST_MAX} titles, last played first`;

  return (
    <Panel title="Titles" description={listDesc} flush>
      <div className={s.tools}>
        <div className={`con-seg ${s.seg}`} role="radiogroup" aria-label="List">
          {LISTS.map((l, i) => {
            const on = view.list === l.value;
            return (
              <button key={l.value} ref={(el) => { segRefs.current[i] = el; }} type="button" role="radio" aria-checked={on}
                      tabIndex={on ? 0 : -1} className={`con-seg-btn ${on ? 'con-seg-on' : ''}`}
                      onClick={() => pickList(i)} onKeyDown={(e) => onSegKey(e, i)}>{l.label}</button>
            );
          })}
        </div>
        <FilterBar state={fs} filters={filters} searchLabel="Search titles" searchPlaceholder="Search title, year or TMDB id"
                   shown={data ? rows.length : null} total={data ? all.length : null} />
        {data?.titlesPending > 0 && (
          <p className={s.note}><AdminIcon name="wait" size={14} />
            {data.titlesPending === 1 ? '1 title name is' : `${plural(data.titlesPending, 'title name')} are`} still loading from TMDB. {data.titlesPending === 1 ? 'It fills' : 'They fill'} on a later refresh.
          </p>
        )}
        {data?.dropped > 0 && (
          <p className={s.note}><AdminIcon name="info" size={14} />{plural(data.dropped, 'list entry', 'list entries')} had no TMDB id and {data.dropped === 1 ? 'is' : 'are'} not shown.</p>
        )}
      </div>
      <div className={s.table} onClick={onClick}>
        <DataTable key={view.list} label={TABLE_LABEL[view.list]} columns={cols} rows={visible} rowKey={(t) => t.key} rowHref={hrefOf}
                   sortParam="sort" defaultSort={DEFAULT_SORT[view.list]} loading={loading && !data} empty={empty} />
      </div>
      {more > 0 && (
        <div className={s.more}>
          <span className="con-muted">Showing {visible.length} of {sorted.length}</span>
          <button type="button" className="con-btn" onClick={() => setPaging({ key: pageKey, n: limit + PAGE })}>
            Show {Math.min(PAGE, more)} more
          </button>
          <button type="button" className="con-btn con-btn-ghost" onClick={() => setPaging({ key: pageKey, n: sorted.length })}>Show all</button>
        </div>
      )}
      <TitleDrawer openKey={view.open} t={findTitle(data, view.open)} data={data} range={range} now={now}
                   onClose={() => setView({ open: '' })} />
    </Panel>
  );
}
