// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('../lib/adminApi', () => {
  class AdminAuthError extends Error {}
  return { AdminAuthError, adminFetch: vi.fn() };
});
import { adminFetch } from '../lib/adminApi';
import { useAdminData } from '../lib/adminHooks';

function Probe({ path }) {
  const r = useAdminData(path);
  return <p data-testid="out">{JSON.stringify({ data: r.data, error: r.error, loading: r.loading, at: r.updatedAt != null })}</p>;
}
const out = () => JSON.parse(screen.getByTestId('out').textContent);

function deferred() {
  let resolve; let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

describe('useAdminData', () => {
  let calls;
  beforeEach(() => {
    calls = [];
    adminFetch.mockImplementation((path, { signal } = {}) => {
      const d = deferred();
      signal?.addEventListener('abort', () => d.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      calls.push({ path, ...d });
      return d.promise;
    });
  });
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('stays loading when the first request is aborted by the dev double mount', async () => {
    render(<StrictMode><Probe path="/a" /></StrictMode>);
    await act(async () => {});
    expect(out()).toMatchObject({ data: null, loading: true });
    const last = calls[calls.length - 1];
    await act(async () => { last.resolve({ n: 1 }); });
    expect(out()).toEqual({ data: { n: 1 }, error: null, loading: false, at: true });
  });

  it('drops the old range data while the new range loads', async () => {
    const { rerender } = render(<Probe path="/a?range=24h" />);
    await act(async () => { calls[0].resolve({ range: '24h' }); });
    expect(out().data).toEqual({ range: '24h' });
    rerender(<Probe path="/a?range=7d" />);
    await act(async () => {});
    expect(out()).toMatchObject({ data: null, loading: true, at: false });
    await act(async () => { calls[calls.length - 1].resolve({ range: '7d' }); });
    expect(out().data).toEqual({ range: '7d' });
  });

  it('keeps the last good data and its time when a refresh fails', async () => {
    let result;
    function Keep() { result = useAdminData('/a'); return null; }
    render(<Keep />);
    await act(async () => { calls[0].resolve({ n: 1 }); });
    const at = result.updatedAt;
    expect(at).toBeTypeOf('number');
    let p;
    act(() => { p = result.reload(); });
    await act(async () => { calls[calls.length - 1].reject(new Error('HTTP 500')); await p; });
    expect(result).toMatchObject({ data: { n: 1 }, error: 'HTTP 500', loading: false, updatedAt: at });
  });
});
