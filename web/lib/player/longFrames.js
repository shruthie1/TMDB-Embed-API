// Long frames during player start (2026-12-20). The APK froze 2.4 s on Play from
// main-thread work; this is the web's view of the same thing. 'long-animation-frame'
// (Chromium 123+) gives each slow frame's blockingDuration; 'longtask' is the fallback,
// where the blocking part is the time past 50 ms. Entries arrive batched from the
// browser: nothing runs per frame here. The worst blocking time and the count go in
// the play report (lib/api.js reportPlayback); where neither type exists both are null.

export function pickType(PO) {
  const types = (PO && PO.supportedEntryTypes) || [];
  if (types.includes('long-animation-frame')) return 'long-animation-frame';
  if (types.includes('longtask')) return 'longtask';
  return null;
}

export function blockingOf(e) {
  if (typeof e.blockingDuration === 'number') return e.blockingDuration;
  return Math.max(0, (e.duration || 0) - 50);
}

export function createLongFrameMonitor({ PO = globalThis.PerformanceObserver } = {}) {
  const type = pickType(PO);
  let observer = null;
  let worst = 0;
  let count = 0;
  let armed = false;

  const take = (entries) => {
    for (const e of entries) {
      const b = blockingOf(e);
      if (b <= 0) continue;
      count += 1;
      if (b > worst) worst = b;
    }
  };

  function stop() {
    if (!observer) return;
    try {
      take(observer.takeRecords ? observer.takeRecords() : []);
      observer.disconnect();
    } catch { /* telemetry never breaks playback */ }
    observer = null;
  }

  function start() {
    stop();
    worst = 0;
    count = 0;
    armed = false;
    if (!type) return false;
    try {
      observer = new PO((list) => take(list.getEntries()));
      observer.observe({ type, buffered: false });
      armed = true;
      return true;
    } catch {
      observer = null;
      return false;
    }
  }

  return {
    type,
    start,
    stop,
    snapshot: () => (armed ? { blockMs: Math.round(worst), longFrames: count } : { blockMs: null, longFrames: null }),
  };
}
