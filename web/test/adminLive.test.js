import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startLive } from '../lib/adminLive';

class FakeES {
  static last = null;
  constructor(url, opts) { this.url = url; this.opts = opts; this.handlers = {}; this.readyState = 0; this.closed = false; FakeES.last = this; }
  addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
  emit(type, data) { (this.handlers[type] || []).forEach(fn => fn({ data: JSON.stringify(data) })); }
  close() { this.closed = true; this.readyState = 2; }
}

describe('admin live feed', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('falls back to polling every 5 s when SSE sends nothing (buffered proxy)', async () => {
    const fetchOverview = vi.fn(async () => ({ providers: [] }));
    const modes = [];
    const onOverview = vi.fn();
    const feed = startLive({ EventSourceImpl: FakeES, fetchOverview, onOverview, onMode: (m) => modes.push(m) });
    expect(FakeES.last.url).toBe('/api/admin/live');
    await vi.advanceTimersByTimeAsync(7999);
    expect(fetchOverview).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(modes).toEqual(['polling']);
    expect(FakeES.last.closed).toBe(true);
    expect(fetchOverview).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchOverview).toHaveBeenCalledTimes(3);
    expect(onOverview).toHaveBeenCalledTimes(3);
    feed.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchOverview).toHaveBeenCalledTimes(3);
  });

  it('stays live when overview events arrive, and forwards calls', async () => {
    const fetchOverview = vi.fn();
    const modes = [];
    const onOverview = vi.fn();
    const onCall = vi.fn();
    const feed = startLive({ EventSourceImpl: FakeES, fetchOverview, onOverview, onCall, onMode: (m) => modes.push(m) });
    const es = FakeES.last;
    for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(5000); es.emit('overview', { n: i }); }
    es.emit('call', { provider: 'vidrock', outcome: 'ok' });
    expect(modes).toEqual(['live']);
    expect(onOverview).toHaveBeenCalledTimes(6);
    expect(onCall).toHaveBeenCalledWith({ provider: 'vidrock', outcome: 'ok' });
    expect(fetchOverview).not.toHaveBeenCalled();
    feed.stop();
  });

  it('falls back when the stream errors before its first event', async () => {
    const fetchOverview = vi.fn(async () => ({}));
    const modes = [];
    startLive({ EventSourceImpl: FakeES, fetchOverview, onMode: (m) => modes.push(m) }).stop;
    FakeES.last.onerror();
    await vi.advanceTimersByTimeAsync(0);
    expect(modes).toEqual(['polling']);
    expect(fetchOverview).toHaveBeenCalledTimes(1);
  });

  it('falls back when a working stream goes silent', async () => {
    const fetchOverview = vi.fn(async () => ({}));
    const modes = [];
    const feed = startLive({ EventSourceImpl: FakeES, fetchOverview, onMode: (m) => modes.push(m) });
    FakeES.last.emit('overview', {});
    await vi.advanceTimersByTimeAsync(16000);
    expect(modes).toEqual(['live', 'polling']);
    feed.stop();
  });

  it('goes to login on `event: auth` instead of polling', async () => {
    const fetchOverview = vi.fn();
    const onAuthLost = vi.fn();
    startLive({ EventSourceImpl: FakeES, fetchOverview, onAuthLost });
    const es = FakeES.last;
    es.emit('overview', {});
    es.emit('auth', { error: 'AUTH_REQUIRED' });
    es.onerror();                                  // the server then closes the stream
    await vi.advanceTimersByTimeAsync(30000);
    expect(onAuthLost).toHaveBeenCalledTimes(1);
    expect(es.closed).toBe(true);
    expect(fetchOverview).not.toHaveBeenCalled();
  });

  it('polls when EventSource does not exist', async () => {
    const fetchOverview = vi.fn(async () => ({}));
    const modes = [];
    const feed = startLive({ EventSourceImpl: undefined, fetchOverview, onMode: (m) => modes.push(m) });
    await vi.advanceTimersByTimeAsync(0);
    expect(modes).toEqual(['polling']);
    feed.stop();
  });
});
