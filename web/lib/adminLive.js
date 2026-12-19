import { adminFetch, AdminAuthError, toLogin } from './adminApi';

/**
 * Live admin feed: SSE first, polling when SSE does not deliver.
 *
 * /api/admin/live reaches the VM through a next.config rewrite. A proxy that
 * buffers the response (or drops the stream) gives an EventSource that opens
 * and then never fires an event. So the mode is decided by evidence: if no
 * `overview` event arrives within FIRST_EVENT_MS, or the stream goes quiet for
 * STALL_MS after working, or it errors before its first event, the feed
 * closes the stream and polls /api/admin/overview every POLL_MS instead.
 * Polling has no per-call events; the page says so.
 */
export const LIVE_DEFAULTS = { firstEventMs: 8000, stallMs: 16000, pollMs: 5000 };

export function startLive({
  onOverview = () => {},
  onCall = () => {},
  onMode = () => {},
  onError = () => {},
  onAuthLost = toLogin,
  EventSourceImpl = typeof EventSource === 'undefined' ? undefined : EventSource,
  fetchOverview = () => adminFetch('/api/admin/overview'),
  url = '/api/admin/live',
  firstEventMs = LIVE_DEFAULTS.firstEventMs,
  stallMs = LIVE_DEFAULTS.stallMs,
  pollMs = LIVE_DEFAULTS.pollMs,
} = {}) {
  let stopped = false;
  let es = null;
  let watchdog = null;
  let poller = null;
  let mode = 'connecting';

  const setMode = (m, why) => { if (m !== mode) { mode = m; onMode(m, why); } };

  const poll = async () => {
    if (stopped) return;
    try {
      onOverview(await fetchOverview());
    } catch (e) {
      if (e instanceof AdminAuthError) { stop(); return; }
      onError(e);
    }
  };

  const fallback = (why) => {
    if (stopped || mode === 'polling') return;
    clearTimeout(watchdog);
    if (es) { es.close(); es = null; }
    setMode('polling', why);
    poll();
    poller = setInterval(poll, pollMs);
  };

  const arm = (ms, why) => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => fallback(why), ms);
  };

  function stop() {
    stopped = true;
    clearTimeout(watchdog);
    clearInterval(poller);
    if (es) { es.close(); es = null; }
  }

  if (!EventSourceImpl) {
    fallback('EventSource is not available');
  } else {
    let got = false;
    es = new EventSourceImpl(url, { withCredentials: true });
    arm(firstEventMs, `no live event within ${Math.round(firstEventMs / 1000)} s`);
    es.addEventListener('overview', (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      got = true;
      setMode('live');
      arm(stallMs, `live stream silent for ${Math.round(stallMs / 1000)} s`);
      onOverview(data);
    });
    // The server sends `event: auth` and closes when the session expires
    // mid-stream. Polling would only get 401s, so go to login instead.
    es.addEventListener('auth', () => { stop(); onAuthLost(); });
    es.addEventListener('call', (ev) => {
      try { onCall(JSON.parse(ev.data)); } catch { /* malformed event: skip it */ }
    });
    es.onerror = () => {
      // Before the first event an error means the stream never worked (401,
      // 404, proxy refusal). After it, EventSource retries by itself unless
      // the browser has given up (CLOSED).
      if (!got || (es && es.readyState === 2)) fallback(got ? 'live stream closed' : 'live stream failed to open');
    };
  }

  return { stop, get mode() { return mode; } };
}
