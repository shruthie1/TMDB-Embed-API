/**
 * SAMPLE DATA for the development gallery only (app/admin/gallery). Made up
 * shapes, not measurements: never import this into a real admin page.
 * Provider and title names are there only so the layout meets real lengths.
 */
const H = 3600000;

export function samplePoints(now, { hours = 24, stepH = 1 } = {}) {
  const out = [];
  for (let i = hours; i >= 0; i -= stepH) {
    const k = hours - i;
    const calls = Math.round(60 + 40 * Math.sin(k / 3.2) + 12 * Math.cos(k / 1.3));
    const ok = Math.round(calls * (0.78 + 0.12 * Math.sin(k / 5)));
    const gap = k === 9;  // one empty slot: the line must break, not drop to zero
    out.push({
      ts: now - i * H,
      calls: gap ? null : calls,
      ok: gap ? null : ok,
      error: gap ? null : Math.max(0, Math.round((calls - ok) * 0.7)),
      p50Ms: gap ? null : Math.round(700 + 250 * Math.sin(k / 4)),
      p95Ms: gap ? null : Math.round(2400 + 900 * Math.sin(k / 4 + 1)),
    });
  }
  return out;
}

export const sampleSpark = (n, seed = 1) => Array.from({ length: n }, (_, i) => Math.round(50 + 30 * Math.sin((i + seed) / 2.1) + 10 * Math.cos(i * seed)));

export const SAMPLE_LANGS = [
  { key: 'te', label: 'Telugu', value: 27, tone: 'accent' },
  { key: 'hi', label: 'Hindi', value: 6 },
  { key: 'ta', label: 'Tamil', value: 3 },
  { key: '', label: 'Unknown', value: 4, note: '(web without audio tag)' },
];

export const SAMPLE_ROWS = [
  { name: 'sample-vidrock', status: 'ok', label: 'Healthy', calls: 412, rate: 94, p95: 1800, client: 'web' },
  { name: 'sample-netmirror', status: 'warn', label: 'Healing', calls: 133, rate: 61, p95: 5200, client: 'apk' },
  { name: 'sample-nexus', status: 'bad', label: 'Quarantined', calls: 0, rate: null, p95: null, client: 'web' },
  { name: 'sample-multimovies-with-a-long-name', status: 'warn', label: 'Canary: blocked', calls: 77, rate: 38, p95: 8000, client: 'apk' },
  { name: 'sample-vidout', status: 'off', label: 'Disabled', calls: 0, rate: null, p95: null, client: 'web' },
];

export const sampleEvents = (now) => [
  { id: 1, at: now - 4 * 60000, tone: 'ok', title: 'Heal applied: base', detail: 'https://sample-host.example → https://sample-host2.example', meta: ['own resolve + title proof'] },
  { id: 2, at: now - 52 * 60000, tone: 'warn', title: 'Canary failed: blocked', detail: 'HTTP 403 from sample-host.example' },
  { id: 3, at: now - 26 * H, tone: 'info', title: 'Undone by admin: key', meta: ['value refused for 30 days'] },
  { id: 4, at: now - 50 * H, tone: 'bad', title: 'Quarantined', detail: 'no candidate host passed' },
];
