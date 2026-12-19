// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import FX from '../mocks/admin-fixtures.json';
import AdminAnalyticsPage from '../app/admin/analytics/page';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('admin analytics', () => {
  it('shows the Telugu hit rate prominently and the other sections', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(FX.analytics), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<AdminAnalyticsPage />);
    const hero = await screen.findByTestId('telugu-hit-rate');
    expect(hero.textContent).toBe('73.4%');
    expect(screen.getByText('Telugu hit rate, last 24h')).toBeTruthy();
    expect(screen.getByText('not measured')).toBeTruthy();         // cacheHitRate null
    expect(screen.getByText('8.2%')).toBeTruthy();                 // playback fail rate
    expect(screen.getByText('+31 pts')).toBeTruthy();              // netmirror device 81 vs server 50
    expect(screen.getByText(FX.analytics.cacheHitRateReason)).toBeTruthy();
    for (const n of FX.analytics.notes) expect(screen.getByText(n)).toBeTruthy();
    // providerShare [{provider, rows, share}]: vidrock 1300 of 2449 rows.
    expect(screen.getByText('53.1%')).toBeTruthy();
    expect(screen.getByText('1,300 rows')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/analytics?range=24h');
    fireEvent.click(screen.getByRole('button', { name: '7d' }));
    await waitFor(() => expect(fetchMock.mock.calls.at(-1)[0]).toBe('/api/admin/analytics?range=7d'));
    expect(await screen.findByText('Telugu hit rate, last 7d')).toBeTruthy();
  });
});
