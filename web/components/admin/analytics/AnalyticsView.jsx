'use client';
import { useState } from 'react';
import { fmtCount, fmtDuration, fmtPctValue, fmtRelative, fmtWhen, staleText } from '../../../lib/adminFormat';
import AdminIcon from '../AdminIcon';
import { AttentionItem, AttentionList } from '../Attention';
import BarChart from '../BarChart';
import DataTable from '../DataTable';
import { rangeLabel } from '../RangeControl';
import StatTile from '../StatTile';
import { EmptyState, ErrorState, Panel, StaleNote } from '../States';
import TimeChart, { OUTCOME_SERIES } from '../TimeChart';
import { GAP_PTS, buildView, changesOf, problemsOf, stepWords } from './model';
import s from './analytics.module.css';

export const STALE_MS = 60000;
const SHARE_TOP = 8;
const GAPS_SHOWN = 3;

/** A data finding as a shared attention row: "Check" for a watch item, not the heal word. */
function ProblemItem({ p, now }) {
  const href = p.provider ? `/admin/providers/${encodeURIComponent(p.provider)}` : p.href;
  const facts = [...p.facts];
  if (p.lastFlushAt) facts.push(`Last good save ${fmtRelative(p.lastFlushAt, now)}`);
  return (
    <AttentionItem severity={p.severity === 'act' ? 'act' : 'watch'} label={p.severity === 'act' ? undefined : 'Check'}
                   icon={p.severity === 'act' ? undefined : 'warn'} title={p.title} href={href} state={p.state}
                   cause={p.cause} facts={facts} now={now} />
  );
}

/** Problems, with the provider gaps cut to the worst few (the table has all). */
function problemItems(problems) {
  const gaps = problems.filter((p) => p.provider);
  if (gaps.length <= GAPS_SHOWN + 1) return problems;
  const rest = gaps.length - GAPS_SHOWN;
  const keep = new Set(gaps.slice(0, GAPS_SHOWN));
  return [...problems.filter((p) => !p.provider || keep.has(p)),
    { key: 'gap-more', severity: 'watch', title: `${rest} more providers`, href: '#an-providers',
      facts: [`Also over ${GAP_PTS} points apart. See Device vs server below.`] }];
}

// Chart series, defined once so the charts do not re-measure on each render.
const TELUGU_SERIES = [{ key: 'teluguPct', label: 'Telugu rows', tone: 'accent' }, { key: 'okPct', label: 'Calls with streams', tone: 'ok' }];
const LATENCY_SERIES = [{ key: 'p50Ms', label: 'p50', tone: 'accent' }, { key: 'p95Ms', label: 'p95', tone: 'violet' }];
const pctAxis = (v) => `${Math.round(v)}%`;
const msAxis = (v) => fmtDuration(v) || '0';
const rowsFmt = (v) => `${fmtCount(v)} ${Number(v) === 1 ? 'row' : 'rows'}`;

const pctOf = (r) => (r == null ? null : Math.round(r * 1000) / 10);
const none = <span className="con-muted">No data</span>;

const DEVICE_COLUMNS = (range) => [
  { key: 'provider', label: 'Provider', phone: 'title' },
  { key: 'device', label: 'Devices ok, all time', align: 'num', sortValue: (r) => r.deviceOkRate ?? -1,
    render: (r) => fmtPctValue(pctOf(r.deviceOkRate)) ?? none },
  { key: 'server', label: `Server ok, last ${range}`, align: 'num', sortValue: (r) => r.serverOkRate ?? -1,
    render: (r) => fmtPctValue(pctOf(r.serverOkRate)) ?? none },
  { key: 'gap', label: 'Gap', align: 'num', defaultDir: 'desc', sortValue: (r) => (r.gapPts == null ? -1 : Math.abs(r.gapPts)),
    render: (r) => {
      if (r.gapPts == null) return none;
      const g = Math.round(r.gapPts);
      const big = Math.abs(r.gapPts) > GAP_PTS;
      return (
        <span className={big ? `${s.gap} con-text-warn` : s.gap}>
          {big && <AdminIcon name="warn" size={12} strokeWidth={2} />}
          {`${g > 0 ? '+' : ''}${g} pts`}
          {big && <span className="con-sr"> over {GAP_PTS} points apart</span>}
        </span>
      );
    } },
];
const COLS = { '24h': DEVICE_COLUMNS('24h'), '7d': DEVICE_COLUMNS('7d'), '30d': DEVICE_COLUMNS('30d') };

/** Loading, error or ready for one or more loads (ready when any has data). */
function stateOf(...parts) {
  const live = parts.filter((p) => p && !p.none);
  if (live.some((p) => p.data)) return { ready: true };
  const err = live.find((p) => p.error);
  if (err && live.every((p) => p.error || !p.pending)) return { error: err.error };
  return { loading: true };
}

function Tile({ t, label, st, testId, href }) {
  if (st.loading) return <StatTile label={label} loading />;
  // The full error text is shown once, above or in the chart: tiles only point to it.
  if (st.error) return <StatTile label={label} error={st.where || st.error} />;
  return (
    <StatTile label={label} value={t.value} delta={t.delta} compareLabel={t.compareLabel || 'previous period'} hint={t.hint}
              spark={t.spark && t.spark.some((v) => v > 0) ? t.spark : undefined} tone={t.tone || undefined} toneLabel={t.toneLabel}
              testId={testId} href={href} />
  );
}

function SectionHead({ id, title, desc }) {
  return (
    <header className={s.sectionHead}>
      <h2 id={id} className={s.sectionTitle}>{title}</h2>
      {desc && <p className={s.sectionDesc}>{desc}</p>}
    </header>
  );
}

function Changes({ items, plan, st, kept }) {
  if (st.loading) return <AttentionList label="Changes" loading />;
  if (st.error) return <ErrorState title="Cannot load the changes." message={st.error} compact />;
  if (!items.length) {
    return (
      <EmptyState title="No earlier data to compare."
                  hint={!kept ? 'Metrics history is off, so nothing earlier is kept.' : plan.baseline ? 'The earlier period has no data yet.' : 'The server keeps 30 days, so 30d has nothing before it. Pick 24h or 7d.'} compact />
    );
  }
  const word = (c) => (c.tone === 'good' ? 'Better' : c.tone === 'bad' ? 'Worse' : c.dir === 'up' ? 'Up' : c.dir === 'down' ? 'Down' : 'Same');
  return (
    <ul className={s.changes} aria-label="Changes against the earlier period">
      {items.map((c) => (
        <li key={c.label} className={s.change} data-tone={c.tone}>
          <span className={`${s.changeMark} con-text-${c.tone === 'good' ? 'ok' : c.tone === 'bad' ? 'bad' : 'off'}`}>
            <AdminIcon name={c.dir} size={14} strokeWidth={2.25} />
            <span className={s.changeWord}>{word(c)}</span>
          </span>
          <span className={s.changeLabel}>{c.label}</span>
          <span className={s.changeText}>
            <b>{c.now}</b>
            <span className="con-muted"> from {c.previous}, {c.text === 'No change' ? 'no change' : c.text}</span>
          </span>
          <span className={`${s.changeVs} con-muted`}>vs {c.compareLabel}</span>
        </li>
      ))}
    </ul>
  );
}

function ShareChart({ v, st, range }) {
  const [all, setAll] = useState(false);
  const data = all ? v.share : v.share.slice(0, SHARE_TOP);
  const more = v.share.length - SHARE_TOP;
  return (
    <div className={s.shareWrap}>
      <BarChart title="Provider share of stream rows" rows={6}
                description={st.ready ? (v.shareTotal ? `${fmtCount(v.shareTotal)} rows from ${fmtCount(v.share.length)} providers, ${rangeLabel(range).toLowerCase()}` : rangeLabel(range)) : rangeLabel(range)}
                data={data.map((r) => ({ ...r, tone: 'info' }))} total={v.shareTotal} format={rowsFmt}
                loading={!!st.loading} error={st.error || null} emptyText="No stream rows in this range." />
      {st.ready && more > 0 && (
        <button type="button" className={`con-btn con-btn-ghost ${s.more}`} aria-expanded={all} onClick={() => setAll((x) => !x)}>
          {all ? `Show top ${SHARE_TOP}` : `Show all ${v.share.length} providers`}
        </button>
      )}
    </div>
  );
}

function Notes({ v, issues }) {
  const a = v.analytics;
  const h = v.history;
  const items = [];
  if (v.plan.baseline) {
    items.push(`Telugu hit rate and source fail rate compare with the ${v.plan.baselineLabel}. Provider numbers compare with the ${v.plan.compareLabel}.`);
  } else items.push('30d is all the history the server keeps, so no change is shown.');
  items.push('Startup times, cache hit rate, requests and stalls have no earlier value on the server yet.');
  if (h?.retentionDays != null) items.push(`History is kept for ${h.retentionDays} days.`);
  const flush = h?.lastFlushAt ? fmtWhen(h.lastFlushAt) : null;
  return (
    <Panel title="How to read these numbers" headingLevel={2}>
      <ul className={s.notes}>
        {items.map((n) => <li key={n}>{n}</li>)}
        {flush && <li>History last saved {flush.rel}, {flush.abs}.</li>}
        {(a?.notes || []).map((n) => <li key={n} className={s.serverNote}><span className="con-muted">Server:</span> {n}</li>)}
        {issues.length > 0 && (
          <li className={`con-text-warn ${s.issue}`}><AdminIcon name="warn" size={12} /><span>The server sent these fields empty or in the wrong form, so they show No data: <span className="con-mono">{issues.join(', ')}</span></span></li>
        )}
      </ul>
    </Panel>
  );
}

/**
 * The analytics page body. `loads` is useAnalyticsData's result; `now` comes
 * from the page so the stale check and relative times agree.
 */
export default function AnalyticsView({ range, loads, now, onRetry }) {
  const v = buildView(range, loads);
  const { analytics, baseline, chart, trend } = loads;
  const aSt = stateOf(analytics);
  const cSt = stateOf(chart);
  const seriesSt = stateOf(chart, trend);
  const aTile = aSt.error ? { ...aSt, where: 'see the error above' } : aSt;
  const sTile = seriesSt.error ? { ...seriesSt, where: 'see the chart' } : seriesSt;
  const plan = v.plan;
  const problems = aSt.ready ? problemsOf(v) : [];
  const chSt = (() => {
    if (!aSt.ready) return aSt;
    const waiting = [baseline, trend].some((p) => p && !p.none && p.pending && !p.data && !p.error);
    return waiting ? { loading: true } : { ready: true };
  })();
  const changes = chSt.ready ? changesOf(v) : [];
  const stale = analytics.data && now != null ? staleText({ error: analytics.error, updatedAt: analytics.at, now, staleAfterMs: STALE_MS }) : null;
  const step = stepWords(chart.data?.stepMs);
  const rl = rangeLabel(range).toLowerCase();
  const pts = chart.data ? chart.data.points : [];
  const issues = [...new Set([...(v.analytics?.issues || [])])];

  return (
    <div className={`con-stack ${s.page}`}>
      {stale && <StaleNote>{stale}</StaleNote>}
      {aSt.error && <ErrorState title="Cannot load analytics." message={aSt.error} onRetry={onRetry} />}

      <div className={s.top}>
        <Panel title="Needs attention" className={s.problems} description={`Device and server gaps over ${GAP_PTS} points, history, falls against the earlier period`} flush>
          {aSt.error ? <EmptyState title="Needs the analytics data." compact />
            : (
              <AttentionList label="Needs attention" loading={!!aSt.loading} emptyText="Nothing needs you.">
                {problemItems(problems).map((p) => <ProblemItem key={p.key} p={p} now={now} />)}
              </AttentionList>
            )}
        </Panel>
        <Panel title="What changed" description={plan.baseline ? `${rangeLabel(range)} against the period before` : 'Nothing earlier to compare with'}>
          <Changes items={changes} plan={plan} st={chSt} kept={v.kept} />
        </Panel>
      </div>

      <section className={s.telugu} aria-labelledby="an-telugu">
        <SectionHead id="an-telugu" title="Telugu first" desc={`Does a viewer find a Telugu stream, ${rl}`} />
        <div className={s.teluguGrid}>
          <div className={s.teluguTiles}>
            <Tile label="Telugu hit rate" t={v.telugu} st={aTile} testId="telugu-hit-rate" />
            <Tile label="Telugu rows" t={v.teluguRows} st={sTile} />
          </div>
          <TimeChart title="Telugu rows and calls with streams" height={232}
                     description={step ? `Share of rows per step, ${step.toLowerCase()}` : 'Share of rows per step'}
                     points={pts} series={TELUGU_SERIES} format={pctAxis} yMax={100}
                     loading={!!cSt.loading} error={cSt.error || null} onRetry={onRetry} emptyText="No provider calls in this range." />
        </div>
      </section>

      <section aria-labelledby="an-traffic">
        <SectionHead id="an-traffic" title="Traffic and playback" desc={rangeLabel(range)} />
        <div className={`con-tiles con-tiles-4 ${s.tiles}`}>
          <Tile label="Requests" t={v.requests} st={aTile} />
          <Tile label="Provider calls" t={v.calls} st={sTile} />
          <Tile label="Provider success" t={v.success} st={sTile} />
          <Tile label="Cache hit rate" t={v.cache} st={aTile} />
          <Tile label="Startup p50" t={v.p50} st={aTile} />
          <Tile label="Startup p95" t={v.p95} st={aTile} />
          <Tile label="Source fail rate" t={v.failRate} st={aTile} />
          <Tile label="Stalls" t={v.stalls} st={aTile} />
        </div>
      </section>

      <section aria-labelledby="an-trends">
        <SectionHead id="an-trends" title="Trends" desc={step ? `${rangeLabel(range)}, ${step.toLowerCase()}. Gaps mean no calls.` : rangeLabel(range)} />
        <div className={s.charts}>
          <TimeChart title="Provider response time" description="p50 and p95 per step" points={pts} series={LATENCY_SERIES}
                     format={msAxis} loading={!!cSt.loading} error={cSt.error || null} onRetry={onRetry} emptyText="No provider calls in this range." />
          <TimeChart title="Provider calls" description="Each call by outcome" variant="bar" points={pts} series={OUTCOME_SERIES}
                     loading={!!cSt.loading} error={cSt.error || null} onRetry={onRetry} emptyText="No provider calls in this range." />
        </div>
      </section>

      <section aria-labelledby="an-providers">
        <SectionHead id="an-providers" title="Providers" desc="Who answers stream requests, and whether devices agree with the server" />
        <div className={s.providers}>
          <ShareChart v={v} st={aSt} range={range} />
          <Panel title="Device vs server success" flush headingLevel={3}
                 description={`Devices count all time; the server counts ${rl}. Over ${GAP_PTS} points apart is flagged.`}>
            <DataTable label="Device vs server success" columns={COLS[range] || COLS['24h']} rows={v.deviceRows}
                       rowKey={(r) => r.provider} sortParam="gapsort" defaultSort={{ key: 'gap', dir: 'desc' }}
                       rowHref={(r) => (r.serverOkRate != null ? `/admin/providers/${encodeURIComponent(r.provider)}` : null)}
                       loading={!!aSt.loading} error={aSt.error || null} onRetry={onRetry} skeletonRows={4}
                       empty={{ title: 'No device reports or provider calls in this range.' }} />
          </Panel>
        </div>
      </section>

      {aSt.ready && <Notes v={v} issues={issues} />}
    </div>
  );
}
