'use client';
import { useEffect, useRef, useState } from 'react';

export const SURFACES = {
  'phone-portrait': { w: 390, h: 844, label: 'Phone portrait' },
  'phone-landscape': { w: 844, h: 390, label: 'Phone landscape' },
  desktop: { w: 1440, h: 900, label: 'Desktop' },
  tv: { w: 1920, h: 1080, label: 'TV' },
};
const TITLES = { om: 'O.M', rrr: 'RRR', inception: 'Inception', dhootha: 'Dhootha S1E1 (series)' };
const STATES = {
  controls: 'Controls visible (playing)', paused: 'Paused', loading: 'Loading source list',
  settings: 'Settings panel', audio: 'Audio panel', subtitles: 'Subtitles panel', quality: 'Quality panel',
  server: 'Server / source panel', servers: 'Server rows (drilled in)', nextup: 'Next-episode card',
  resume: 'Resume prompt', error: 'Error card', toast: 'Notice toast', buffering: 'Stuck buffering card',
  tvbar: 'Fire TV bar (TvBar)',
};
const LAYOUTS = { both: 'Side by side', current: 'Current only', proposed: 'Proposed only' };

function Frame({ surface, title, state, variant, width }) {
  const s = SURFACES[surface];
  const scale = Math.min(1, width / s.w);
  const src = `/dev/player-preview/frame?surface=${surface}&title=${title}&state=${state}&variant=${variant}`;
  return (
    <figure style={{ margin: 0, width: s.w * scale }}>
      <figcaption style={{ font: '500 13px system-ui', color: '#aab', margin: '0 0 6px' }}>
        {variant === 'current' ? 'Current (HEAD)' : 'Proposed (v2)'} · {s.w}x{s.h} · {Math.round(scale * 100)}%
      </figcaption>
      <div style={{ width: s.w * scale, height: s.h * scale, overflow: 'hidden', borderRadius: 8, background: '#000' }}>
        <iframe key={src} src={src} title={variant} width={s.w} height={s.h}
                style={{ border: 0, transform: `scale(${scale})`, transformOrigin: '0 0', display: 'block' }} />
      </div>
    </figure>
  );
}

export default function PreviewShell() {
  const [o, setO] = useState({ surface: 'desktop', title: 'om', state: 'quality', layout: 'both' });
  const box = useRef(null);
  const [w, setW] = useState(1200);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    setO((p) => ({ ...p, ...Object.fromEntries([...q].filter(([k]) => k in p)) }));
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const set = (k) => (e) => {
    const next = { ...o, [k]: e.target.value };
    setO(next);
    history.replaceState(null, '', `?${new URLSearchParams(next)}`);
  };
  const sel = (k, opts) => (
    <label style={{ display: 'grid', gap: 4, font: '500 12px system-ui', color: '#99a' }}>{k}
      <select value={o[k]} onChange={set(k)} style={{ font: '14px system-ui', padding: '6px 8px', background: '#1a1b24', color: '#eef', border: '1px solid #333', borderRadius: 6 }}>
        {Object.entries(opts).map(([v, l]) => <option key={v} value={v}>{typeof l === 'string' ? l : l.label}</option>)}
      </select>
    </label>
  );
  const both = o.layout === 'both';
  const each = both ? (w - 24) / 2 : w;
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, overflow: 'auto', background: '#0b0c12', color: '#eef', padding: 16 }}>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'end', marginBottom: 16 }}>
        <strong style={{ font: '600 15px system-ui', marginRight: 8 }}>Player preview (dev only)</strong>
        {sel('surface', SURFACES)}{sel('title', TITLES)}{sel('state', STATES)}{sel('layout', LAYOUTS)}
        <span style={{ font: '12px system-ui', color: '#889', maxWidth: 360 }}>
          Click inside a frame, then use Tab or the arrow keys to move focus (TV frames use D-pad focus). Fixtures: prod answers, 2026-12-20. Video: public test HLS.
        </span>
      </div>
      <div ref={box} style={{ display: 'flex', gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        {(both || o.layout === 'current') && <Frame {...o} variant="current" width={each} />}
        {(both || o.layout === 'proposed') && <Frame {...o} variant="proposed" width={each} />}
      </div>
      {o.surface === 'tv' && (
        <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 16px', font: '13px system-ui', color: '#bbc', marginTop: 16, maxWidth: 760 }}>
          <dt>Click a TV frame first</dt><dd style={{ margin: 0 }}>Keys then go to that frame. Enter is OK, Escape or Backspace is Back.</dd>
          <dt>Controls hidden</dt><dd style={{ margin: 0 }}>OK: play or pause, focus on Play. Left / Right: seek 10 s, focus on the timeline. Up / Down: show controls on Play.</dd>
          <dt>Controls visible</dt><dd style={{ margin: 0 }}>Arrows move focus in the bar. On the timeline Left / Right scrub, Down goes to the icons. Hides after 5 s (v2) or 7 s (current) while playing.</dd>
          <dt>Panel open</dt><dd style={{ margin: 0 }}>Opens on the checked row. Up / Down move, OK selects, Right on a › row opens it, Left or Back goes up.</dd>
          <dt>Back</dt><dd style={{ margin: 0 }}>Closes the panel, then hides the controls, then leaves the player.</dd>
        </dl>
      )}
    </div>
  );
}
