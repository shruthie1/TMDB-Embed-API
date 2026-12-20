'use client';
// One player surface for the dev preview. Real components, fixture rows saved
// from the prod API (web/test/fixtures/player-preview), a public test HLS.
// No resolve, no stream API call. variant=proposed sets data-player-ui="v2".
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import PlayerControls from '../../../../components/PlayerControls';
import TvBar from '../../../../components/player/TvBar';
import { Loading, NextUp, PlayerError } from '../../../../components/player/overlays';
import Icon from '../../../../components/Icon';
import { toSource } from '../../../../lib/backend';
import { labelRows, loadingView, RowState } from '../../../../lib/player/loadingModel';
import { videoChoices } from '../../../../lib/player/trackChoices';
import { orderMenuChoices } from '../../../../lib/player/menuOrder';
import { tvPlayerKey, tvPlayerBack } from '../../../../lib/tvKeys';
import { HIDE_TV_MS } from '../../../../lib/player/useControlVisibility';
import om from '../../../../test/fixtures/player-preview/om.json';
import rrr from '../../../../test/fixtures/player-preview/rrr.json';
import inception from '../../../../test/fixtures/player-preview/inception.json';
import dhootha from '../../../../test/fixtures/player-preview/dhootha.json';

const FIXTURES = { om, rrr, inception, dhootha };
const HLS = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8';
const noop = () => {};

const OPENERS = {
  audio: '.pctl [aria-label^="Audio"]',
  server: '.pctl-row [aria-label^="Server"], .pctl [aria-label="Settings"]',
  servers: '.pctl-row [aria-label^="Server"], .pctl [aria-label="Settings"]',
  settings: '.pctl [aria-label="Settings"]',
  subtitles: '.pctl [aria-label^="Subtitles"], .pctl [aria-label="Settings"]',
  quality: '.pctl [title="Video quality"], .pctl [aria-label^="Quality"], .pctl [aria-label="Settings"]',
};

export default function PreviewFrame() {
  const [q, setQ] = useState(null);
  const videoRef = useRef(null);
  // TV remote model, through the same shared functions the player uses.
  const [shown, setShown] = useState(true);
  const [menu, setMenu] = useState(null);
  const [note, setNote] = useState(null);
  useEffect(() => {
    const p = Object.fromEntries(new URLSearchParams(location.search));
    // Set the TV flag directly: a ?tv= query would write the 24h override for the whole origin.
    if (p.surface === 'tv') document.documentElement.dataset.tv = 'true';
    else delete document.documentElement.dataset.tv;
    // Nothing behind the player takes focus or the D-pad.
    for (const el of document.body.children) if (!el.hasAttribute('data-preview-root')) el.setAttribute('inert', '');
    setQ(p);
  }, []);

  const fx = FIXTURES[q?.title] || om;
  const sources = useMemo(() => fx.rows.map(toSource).filter(Boolean), [fx]);
  const labels = useMemo(() => labelRows({}, videoChoices(sources).map((c) => c.source)), [sources]);
  const current = useMemo(() => orderMenuChoices(videoChoices(sources))[0]?.source || sources[0], [sources]);
  const audioTracks = (current?.audio || []).map((a, i) => ({ id: i, name: a.name || a.language || `Track ${i + 1}`, lang: a.languageCode || a.language }));
  const subs = (current?.subtitles || []).slice(0, 40).map((s, i) => ({ id: `s${i}`, name: s.label || s.language || s.lang || `Track ${i + 1}`, label: s.label || s.language || s.lang || `Track ${i + 1}`, lang: s.lang || s.language }));
  const levels = (current?.levels || []).filter((l) => l.height).map((l, i) => ({ index: i, label: `${l.height}p`, height: l.height, bitrate: l.bandwidth }));

  useEffect(() => {
    if (!q) return undefined;
    const v = videoRef.current;
    let hls;
    import('hls.js').then(({ default: Hls }) => {
      if (!v) return;
      v.muted = true;
      if (Hls.isSupported()) { hls = new Hls({ maxBufferLength: 10 }); hls.loadSource(HLS); hls.attachMedia(v); } else v.src = HLS;
      v.addEventListener('loadeddata', () => {
        v.currentTime = 95;
        if (q.state === 'controls') v.play().catch(noop); else v.pause();
      }, { once: true });
    });
    const sel = OPENERS[q.state];
    const t = sel && setTimeout(() => {
      document.querySelector(sel)?.click();
      if (q.state === 'server' || q.state === 'servers') setTimeout(() => document.querySelector('.pmenu-sheet [aria-label^="Server"]')?.click(), 300);
      if (q.state === 'servers') setTimeout(() => document.querySelector('[role="menu"] .pmenu-item:not([aria-label*="Refresh"])')?.click(), 700);
      if (q.state === 'quality') setTimeout(() => document.querySelector('[role="menu"] [title="Video quality"]')?.click(), 300);
    }, 900);
    return () => { clearTimeout(t); hls?.destroy(); };
  }, [q]);

  const tvKeys = q?.surface === 'tv';
  const v2on = q?.variant === 'proposed';
  useEffect(() => {
    if (!tvKeys) return undefined;
    const flash = (t) => { setNote(t); clearTimeout(flash.t); flash.t = setTimeout(() => setNote(null), 1200); };
    const onKey = (e) => {
      const v = videoRef.current;
      const back = e.key === 'Escape' || e.key === 'Backspace';
      const menuOpen = Boolean(menu) || Boolean(document.querySelector('.player [role="menu"]'));
      if (back) {
        // The same order as Player.jsx: a panel closes first. A sub-list's own
        // handler goes up one level in this same event and keeps the panel open.
        if (menuOpen) { setMenu(false); e.preventDefault(); return; }
        const act = tvPlayerBack({ menuOpen, controlsVisible: shown });
        e.preventDefault();
        if (act === 'hide-controls') { setShown(false); document.activeElement?.blur?.(); }
        else flash('Back: leaves the player');
        return;
      }
      if (menuOpen) return;
      const el = document.activeElement;
      const focusInBar = Boolean(el?.closest?.('.pctl'));
      const act = tvPlayerKey({ key: e.key, controlsVisible: shown, focusInBar });
      if (!act || !v) {
        setShown(true);
        return;
      }
      e.preventDefault();
      if (act === 'rewind' || act === 'forward') {
        v.currentTime = Math.max(0, v.currentTime + (act === 'forward' ? 10 : -10));
        flash(act === 'forward' ? '+10 s' : '-10 s');
        document.querySelector('.player .pctl [role="slider"]')?.focus({ preventScroll: true });
        setShown(true);
      } else if (act === 'toggle') {
        if (v.paused) v.play().catch(noop); else v.pause();
        document.querySelector('.player .pctl [data-primary]')?.focus({ preventScroll: true });
        setShown(true);
      } else if (act === 'enter-bar') {
        document.querySelector('.player .pctl [data-primary]')?.focus({ preventScroll: true });
        setShown(true);
      }
    };
    // Capture, like Player.jsx, so the D-pad mover sees defaultPrevented.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [tvKeys, v2on, shown, menu]);
  // Auto-hide while playing with no panel open: HIDE_TV_MS (5 s in v2, 7 s now).
  useEffect(() => {
    if (!tvKeys || !shown || menu) return undefined;
    const v = videoRef.current;
    const t = setInterval(() => {
      if (v && !v.paused) { setShown(false); document.activeElement?.blur?.(); }
    }, v2on ? 5000 : HIDE_TV_MS);
    return () => clearInterval(t);
  }, [tvKeys, v2on, shown, menu]);

  if (!q) return null;
  const v2 = q.variant === 'proposed';
  const tv = q.surface === 'tv';
  const now = Date.now();
  const attempts = [{ id: current?.id, state: RowState.FAILED, reason: 'timeout' }];
  const loadView = loadingView({ now, playAt: now - 14000, title: fx.title, sources, labels, firstListSize: sources.length, attempts, checks: [], framed: false, failed: false, switching: false });
  const s = q.state;
  const controls = ['controls', 'paused', 'settings', 'audio', 'subtitles', 'quality', 'server', 'servers'].includes(s);

  return createPortal(
    <div className="player" role="dialog" aria-modal="true" data-preview="" {...(v2 ? { 'data-player-ui': 'v2' } : {})}>
      <video ref={videoRef} className="video" playsInline muted crossOrigin="anonymous" />
      {controls && (
        <PlayerControls videoRef={videoRef} title={fx.title} subtitle={fx.subtitle} visible={tv ? shown : true} tv={tv}
          onClose={noop} onReveal={() => setShown(true)} onHide={() => setShown(false)} onMenuChange={setMenu} menuOpen={menu}
          sources={sources} labels={labels} currentSource={current?.provider} currentSourceId={current?.id}
          onPickSource={noop} onPickLanguage={null} audioSources={sources}
          levels={levels} currentLevel={-1} autoLevel={levels[0]?.label || 'Auto'} onPickLevel={noop}
          audioTracks={audioTracks} currentAudio={0} onPickAudio={noop} onPickPair={noop}
          subs={subs} subStatus="ready" currentSub={null} onPickSub={noop}
          onSubPrefs={noop} onCycleFit={noop} onSetFit={noop} ui={v2 ? 'v2' : null} />
      )}
      {s === 'tvbar' && (
        <TvBar sources={sources} currentSource={current?.provider} currentSourceId={current?.id} onPickSource={noop}
          levels={levels} currentLevel={-1} autoLevel={levels[0]?.label} onPickLevel={noop}
          audioTracks={audioTracks} currentAudio={0} onPickAudio={noop} audioSources={sources}
          subs={subs} currentSub={null} onPickSub={noop} onSetFit={noop} onClose={noop} />
      )}
      {s === 'loading' && <Loading view={loadView} title={fx.title} onArt={false} onClose={noop} onRetry={noop} onPick={noop} onChooseServer={noop} />}
      {s === 'nextup' && <NextUp ep={{ season: 1, episode: 2, title: 'Episode 2' }} onPlay={noop} onDismiss={noop} />}
      {s === 'error' && <PlayerError error={{ message: 'Every source failed to start.', tried: sources.slice(0, 6) }} onClose={noop} onRetry={noop} onPick={noop} headline="Couldn't play any source" />}
      {s === 'toast' && <div className="toast" role="status">Switched to VidBolt · Telugu</div>}
      {s === 'buffering' && (
        <div className="pbuffering has-msg" role="status">
          <span className="pbuffer-text">Still buffering on this server</span>
          <div className="pbuffer-actions">
            <button className="pbuffer-btn focusable" data-focus="">Try another source</button>
            <button className="pbuffer-btn focusable" data-focus="">Lower quality</button>
          </div>
        </div>
      )}
      {s === 'resume' && (
        <div className="toast" role="note">No resume prompt in the player: playback resumes on its own; Start over lives on the title page.</div>
      )}
      {s === 'error' && null}
      {note && <div className="toast" role="status">{note}</div>}
      <span hidden><Icon name="play" /></span>
    </div>,
    (() => {
      let root = document.querySelector('[data-preview-root]');
      if (!root) { root = document.createElement('div'); root.setAttribute('data-preview-root', ''); document.body.appendChild(root); }
      return root;
    })(),
  );
}
