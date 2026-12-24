// @vitest-environment jsdom
// Admin foundation components: behaviour and every state (loading, empty,
// error). The page agents build on these, so the contracts are pinned here.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, act } from '@testing-library/react';
import { useState } from 'react';
import StatusBadge from '../components/admin/StatusBadge';
import StatTile from '../components/admin/StatTile';
import TimeChart from '../components/admin/TimeChart';
import BarChart from '../components/admin/BarChart';
import DataTable from '../components/admin/DataTable';
import FilterBar, { useFilterState } from '../components/admin/FilterBar';
import { AttentionItem, AttentionList } from '../components/admin/Attention';
import Timeline from '../components/admin/Timeline';
import Drawer from '../components/admin/Drawer';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import { ToastProvider, useToast } from '../components/admin/Toast';
import { Panel, EmptyState, ErrorState } from '../components/admin/States';

// 2026-12-24 14:05 IST
const NOW = Date.UTC(2026, 11, 24, 8, 35);

beforeEach(() => { window.history.replaceState(null, '', '/admin/test'); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('StatusBadge', () => {
  it('always shows a word and an icon, never colour alone', () => {
    const { container } = render(<StatusBadge tone="bad" label="Breaker open" />);
    const b = container.querySelector('.con-badge');
    expect(b.textContent).toBe('Breaker open');
    expect(b.getAttribute('data-tone')).toBe('bad');
    expect(b.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  });
  it('still takes a provider and applies the status rules', () => {
    const { container } = render(<StatusBadge provider={{ enabled: false }} />);
    expect(container.querySelector('.con-badge').getAttribute('data-status')).toBe('Disabled');
  });
});

describe('StatTile', () => {
  it('shows the value, the change against the previous period and a sparkline', () => {
    const { container } = render(
      <StatTile label="Plays" value="1,234" delta={{ current: 120, previous: 100, better: 'up' }}
                compareLabel="previous 24h" spark={[1, 3, 2, 5]} />);
    expect(screen.getByText('Plays')).toBeTruthy();
    expect(screen.getByText('1,234')).toBeTruthy();
    const d = container.querySelector('.con-delta');
    expect(d.getAttribute('data-tone')).toBe('good');
    expect(d.textContent).toContain('+20%');
    expect(d.textContent).toContain('vs previous 24h');
    expect(container.querySelector('.con-spark path')).toBeTruthy();
  });
  it('says there is no comparison instead of inventing one', () => {
    const { container } = render(<StatTile label="Plays" value="40" delta={{ current: 40, previous: null }} compareLabel="previous 24h" />);
    expect(container.querySelector('.con-delta').textContent).toBe('No earlier data');
  });
  it('shows "No data" for a missing value', () => {
    render(<StatTile label="Startup p95" value={null} />);
    expect(screen.getByText('No data')).toBeTruthy();
  });
  it('loading keeps the size and says it is busy', () => {
    const { container } = render(<StatTile label="Plays" loading />);
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(container.querySelector('.skel')).toBeTruthy();
  });
  it('error says why', () => {
    render(<StatTile label="Plays" error="HTTP 502" />);
    expect(screen.getByText("Cannot load.")).toBeTruthy();
    expect(screen.getByText("HTTP 502")).toBeTruthy();
  });
});

const T0 = NOW - 3 * 3600000;
const POINTS = [0, 1, 2, 3].map((i) => ({ ts: T0 + i * 3600000, calls: [10, 20, null, 40][i], ok: [9, 18, null, 30][i] }));
const SERIES = [{ key: 'calls', label: 'Calls' }, { key: 'ok', label: 'Played', tone: 'ok' }];

describe('TimeChart', () => {
  it('shows the empty text, not bare axes, when every value is zero', () => {
    const zero = POINTS.map((p) => ({ ...p, calls: 0, ok: 0 }));
    const { container } = render(<TimeChart title="Calls" points={zero} series={SERIES} emptyText="No calls in this range." />);
    expect(screen.getByText('No calls in this range.')).toBeTruthy();
    expect(container.querySelector('svg.con-svg')).toBeNull();
  });
  it('reads values with the arrow keys and announces them', () => {
    render(<TimeChart title="Calls" points={POINTS} series={SERIES} />);
    const plot = screen.getByRole('group', { name: /Calls/ });
    fireEvent.keyDown(plot, { key: 'End' });
    const live = plot.querySelector('[aria-live="polite"]');
    expect(live.textContent).toMatch(/14:05 IST/);
    expect(live.textContent).toMatch(/Calls 40/);
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(live.textContent).toMatch(/Calls no data/);
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(live.textContent).toMatch(/11:05 IST/);
  });
  it('shows a tooltip for the active point', () => {
    const { container } = render(<TimeChart title="Calls" points={POINTS} series={SERIES} />);
    fireEvent.keyDown(screen.getByRole('group', { name: /Calls/ }), { key: 'Home' });
    const tip = container.querySelector('.con-tip');
    expect(tip.textContent).toContain('Calls');
    expect(tip.textContent).toContain('10');
  });
  it('can show its data as a table', () => {
    render(<TimeChart title="Calls" points={POINTS} series={SERIES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show table' }));
    const table = screen.getByRole('table', { name: 'Calls' });
    expect(within(table).getAllByRole('row')).toHaveLength(5);
  });
  it('has empty, loading and error states', () => {
    const { rerender, container } = render(<TimeChart title="Calls" points={[POINTS[0]]} series={SERIES} />);
    expect(screen.getByText('Not enough data in this range.')).toBeTruthy();
    rerender(<TimeChart title="Calls" loading series={SERIES} />);
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    const retry = vi.fn();
    rerender(<TimeChart title="Calls" error="HTTP 500" onRetry={retry} series={SERIES} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });
  it('draws bars when asked', () => {
    const { container } = render(<TimeChart title="Calls" variant="bar" points={POINTS} series={SERIES} />);
    expect(container.querySelectorAll('rect.con-bar').length).toBeGreaterThan(0);
  });
});

describe('BarChart', () => {
  const DATA = [{ key: 'te', label: 'Telugu', value: 27, tone: 'accent' }, { key: 'hi', label: 'Hindi', value: 9 }, { key: '', label: 'Unknown', value: 4 }];
  it('lists each bar with its label and value, and reads them by keyboard', () => {
    render(<BarChart title="By language" data={DATA} format={(v) => `${v} plays`} />);
    const g = screen.getByRole('group', { name: /By language/ });
    expect(within(g).getByText('Telugu')).toBeTruthy();
    expect(within(g).getByText('27 plays')).toBeTruthy();
    fireEvent.keyDown(g, { key: 'ArrowDown' });
    expect(g.querySelector('[aria-live="polite"]').textContent).toBe('Telugu: 27 plays, 68% of total');
  });
  it('empty data says so', () => {
    render(<BarChart title="By language" data={[]} emptyText="No plays in this range." />);
    expect(screen.getByText('No plays in this range.')).toBeTruthy();
  });
});

const COLS = [
  { key: 'name', label: 'Provider', phone: 'title' },
  { key: 'calls', label: 'Calls', align: 'num', defaultDir: 'desc' },
  { key: 'rate', label: 'Success', align: 'num', render: (r) => (r.rate == null ? 'No data' : `${r.rate}%`) },
];
const ROWS = [{ name: 'vidrock', calls: 120, rate: 92 }, { name: 'nexus', calls: 4, rate: null }, { name: 'multimovies', calls: 300, rate: 55 }];

describe('DataTable', () => {
  it('sorts by a header click and says how it is sorted', () => {
    render(<DataTable label="Providers" columns={COLS} rows={ROWS} rowKey={(r) => r.name} />);
    const th = screen.getByRole('columnheader', { name: /Calls/ });
    fireEvent.click(within(th).getByRole('button'));
    expect(th.getAttribute('aria-sort')).toBe('descending');
    let names = screen.getAllByRole('row').slice(1).map((tr) => tr.getAttribute('data-key'));
    expect(names).toEqual(['multimovies', 'vidrock', 'nexus']);
    fireEvent.click(within(th).getByRole('button'));
    expect(th.getAttribute('aria-sort')).toBe('ascending');
    names = screen.getAllByRole('row').slice(1).map((tr) => tr.getAttribute('data-key'));
    expect(names).toEqual(['nexus', 'vidrock', 'multimovies']);
  });
  it('keeps the sort in the URL when given a sort key', () => {
    render(<DataTable label="Providers" columns={COLS} rows={ROWS} rowKey={(r) => r.name} sortParam="psort" />);
    fireEvent.click(within(screen.getByRole('columnheader', { name: /Calls/ })).getByRole('button'));
    expect(window.location.search).toBe('?psort=calls.desc');
  });
  it('links rows and labels cells for the phone card layout', () => {
    const { container } = render(<DataTable label="Providers" columns={COLS} rows={ROWS} rowKey={(r) => r.name}
                                            rowHref={(r) => `/admin/providers/${r.name}`} />);
    expect(screen.getByRole('link', { name: 'vidrock' }).getAttribute('href')).toBe('/admin/providers/vidrock');
    expect(container.querySelector('td[data-label="Calls"]')).toBeTruthy();
  });
  it('loading, empty and error states', () => {
    const { rerender, container } = render(<DataTable label="Providers" columns={COLS} rows={[]} loading />);
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    rerender(<DataTable label="Providers" columns={COLS} rows={[]} empty={{ title: 'No providers reported.' }} />);
    expect(screen.getByText('No providers reported.')).toBeTruthy();
    rerender(<DataTable label="Providers" columns={COLS} rows={[]} error="HTTP 502" />);
    expect(screen.getByRole('alert').textContent).toContain('HTTP 502');
  });
});

const FILTERS = [{ key: 'client', label: 'Client', options: [{ value: 'web', label: 'Web' }, { value: 'apk', label: 'APK' }] }];
function FilterHarness() {
  const fs = useFilterState(FILTERS);
  return (
    <>
      <FilterBar state={fs} filters={FILTERS} searchLabel="Search titles" shown={3} total={10} />
      <output data-testid="state">{JSON.stringify({ q: fs.q, values: fs.values })}</output>
    </>
  );
}

describe('FilterBar', () => {
  it('writes search and filters to the URL and can clear them', () => {
    vi.useFakeTimers();
    render(<FilterHarness />);
    fireEvent.change(screen.getByLabelText('Search titles'), { target: { value: 'pushpa' } });
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'apk' } });
    expect(window.location.search).toBe('?q=pushpa&client=apk');
    expect(JSON.parse(screen.getByTestId('state').textContent)).toEqual({ q: 'pushpa', values: { client: ['apk'] } });
    expect(screen.getByText('3 of 10 shown')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(window.location.search).toBe('');
    expect(screen.getByLabelText('Search titles').value).toBe('');
  });
  it('reads its state from the URL on load', () => {
    window.history.replaceState(null, '', '/admin/test?q=rrr&client=web');
    render(<FilterHarness />);
    expect(screen.getByLabelText('Search titles').value).toBe('rrr');
    expect(screen.getByLabelText('Client').value).toBe('web');
  });
});

describe('Attention', () => {
  it('treats nested empty children as empty and shows the empty text', () => {
    render(<AttentionList label="Needs attention">{[[], false, [null]]}</AttentionList>);
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
  });
  it('takes a label in place of the default severity word', () => {
    render(<AttentionList label="Needs attention"><AttentionItem severity="watch" label="Check" title="vidrift" /></AttentionList>);
    expect(screen.getByText('Check')).toBeTruthy();
    expect(screen.queryByText('Self-heal working')).toBeNull();
  });
  it('shows who must act, the cause, the facts and the next step', () => {
    render(
      <AttentionList label="Needs attention">
        <AttentionItem severity="act" title="nexus" href="/admin/providers/nexus" state="quarantined"
                       cause="getaddrinfo ENOTFOUND" facts={['6 failed heals in a row']} action="Add a host in resolve-config."
                       since={NOW - 3 * 86400000} now={NOW} />
      </AttentionList>);
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Needs you')).toBeTruthy();
    expect(within(item).getByRole('link', { name: 'nexus' })).toBeTruthy();
    expect(within(item).getByText('getaddrinfo ENOTFOUND')).toBeTruthy();
    expect(within(item).getByText('Add a host in resolve-config.')).toBeTruthy();
    expect(within(item).getByText(/since 3d ago/)).toBeTruthy();
  });
  it('self-healing and waiting items say so', () => {
    render(<AttentionList label="x"><AttentionItem severity="watch" title="a" /><AttentionItem severity="wait" title="b" /></AttentionList>);
    expect(screen.getByText('Self-heal working')).toBeTruthy();
    expect(screen.getByText('Waiting')).toBeTruthy();
  });
  it('an empty list says nothing needs you', () => {
    render(<AttentionList label="Needs attention" emptyText="Nothing needs you." />);
    expect(screen.getByText('Nothing needs you.')).toBeTruthy();
  });
});

describe('Timeline', () => {
  it('groups events by IST day with times', () => {
    const events = [
      { id: 1, at: NOW - 60000, tone: 'ok', title: 'Heal applied' },
      { id: 2, at: NOW - 86400000, tone: 'warn', title: 'Canary failed', detail: 'HTTP 403' },
    ];
    render(<Timeline label="Repairs" events={events} now={NOW} />);
    expect(screen.getByText('Today')).toBeTruthy();
    expect(screen.getByText('Yesterday')).toBeTruthy();
    expect(screen.getByText('14:04 IST')).toBeTruthy();
    expect(screen.getByText('HTTP 403')).toBeTruthy();
  });
  it('empty and error', () => {
    const { rerender } = render(<Timeline label="Repairs" events={[]} emptyText="No repairs recorded." />);
    expect(screen.getByText('No repairs recorded.')).toBeTruthy();
    rerender(<Timeline label="Repairs" error="HTTP 500" />);
    expect(screen.getByRole('alert').textContent).toContain('HTTP 500');
  });
});

function DialogHarness({ onConfirm, error = null, busy = false }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Undo</button>
      <ConfirmDialog open={open} title="Undo the base heal?" body="The earlier value comes back."
                     confirmLabel="Undo heal" tone="danger" busy={busy} error={error}
                     onConfirm={onConfirm} onCancel={() => setOpen(false)} />
    </>
  );
}

describe('ConfirmDialog', () => {
  it('opens in the page with focus on Cancel, and Escape closes it and returns focus', () => {
    render(<DialogHarness onConfirm={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Undo' });
    trigger.focus();
    fireEvent.click(trigger);
    const dlg = screen.getByRole('alertdialog', { name: 'Undo the base heal?' });
    expect(dlg.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('confirm calls the action; busy and error are shown', () => {
    const onConfirm = vi.fn();
    const { rerender } = render(<DialogHarness onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo heal' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    rerender(<DialogHarness onConfirm={onConfirm} busy error="NO_HEAL (HTTP 404)" />);
    expect(screen.getByRole('button', { name: 'Working…' }).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('NO_HEAL');
  });
  it('never uses window.confirm', () => {
    const spy = vi.spyOn(window, 'confirm');
    render(<DialogHarness onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Drawer', () => {
  it('is a labelled dialog that takes focus and closes on Escape', () => {
    const onClose = vi.fn();
    render(<Drawer open title="Pushpa 2" onClose={onClose}><p>detail</p></Drawer>);
    const d = screen.getByRole('dialog', { name: 'Pushpa 2' });
    expect(d.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(d, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
  it('renders nothing when closed', () => {
    render(<Drawer open={false} title="x" onClose={() => {}}>y</Drawer>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function ToastHarness() {
  const toast = useToast();
  return <button type="button" onClick={() => toast.show('Restored the earlier value.', { tone: 'ok' })}>go</button>;
}

describe('Toast', () => {
  it('announces politely and goes away by itself', () => {
    vi.useFakeTimers();
    render(<ToastProvider><ToastHarness /></ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'go' }));
    const region = screen.getByRole('status');
    expect(region.textContent).toContain('Restored the earlier value.');
    act(() => { vi.advanceTimersByTime(6000); });
    expect(screen.queryByText('Restored the earlier value.')).toBeNull();
  });
  it('can be dismissed', () => {
    render(<ToastProvider><ToastHarness /></ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'go' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Restored the earlier value.')).toBeNull();
  });
});

describe('States', () => {
  it('Panel is a labelled region', () => {
    render(<Panel title="Providers">x</Panel>);
    expect(screen.getByRole('region', { name: 'Providers' })).toBeTruthy();
  });
  it('EmptyState and ErrorState', () => {
    const retry = vi.fn();
    render(<><EmptyState title="No plays yet." hint="Plays show here after the first report." /><ErrorState message="HTTP 502" onRetry={retry} /></>);
    expect(screen.getByText('No plays yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });
});
