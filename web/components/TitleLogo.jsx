'use client';
import { useEffect, useState } from 'react';
import { fetchTitleFull, logoUrl } from '../lib/api';
import { holdLeft, knownLogo, rememberLogoSize } from '../lib/logoBook';

/**
 * The hero title: the TMDB title logo when the title has one, else the text.
 * The text stays as the image's alt, so screen readers and a failed load
 * still read the title. A logo that fails to load falls back to the text.
 * CORS first, the same request mode as the player logo, so both share one
 * cached copy; an older plain copy fails that load and is retried plain.
 *
 * `logo`: the record's value. undefined means "not known yet" (the fast record,
 * a Home title before /full); the device's note (lib/logoBook.js) fills it, so
 * a title opened before draws its logo at once. `pending`: the record that
 * carries the logo is still on the way. A title the device has never seen then
 * holds the logo box quietly for HOLD_MS (the name is there for screen
 * readers only), so the text is not drawn and swapped a moment later
 * (user 2026-12-25). After the hold, with no logo, or on a failed image: text.
 */
export default function TitleLogo({ title, logo, type, id, pending = false }) {
  const path = resolveLogo(type, id, logo);
  const [failed, setFailed] = useState(false);
  const [cors, setCors] = useState(true);
  const quiet = useHold(type, id, path === undefined && pending);
  useEffect(() => { setFailed(false); setCors(true); }, [path]);
  const src = !failed && path ? logoUrl(path) : null;
  if (!src) return quiet ? <span className="sr-only">{title}</span> : title;
  return (
    <img className="title-logo" src={src} alt={title} decoding="async"
         key={cors ? 'cors' : 'plain'} crossOrigin={cors ? 'anonymous' : undefined}
         onLoad={(e) => rememberLogoSize(type, id, path, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
         onError={() => (cors ? setCors(false) : setFailed(true))} />
  );
}

/** The record's logo when it has one, else the device's note: undefined, null or a path. */
export function resolveLogo(type, id, logo) {
  if (logo !== undefined) return logo;
  const note = knownLogo(type, id);
  return note ? note.path : note;
}

/** True while a never-seen title's logo box should stay quiet. */
function useHold(type, id, active) {
  const [, setTick] = useState(0);
  const left = active ? holdLeft(type, id) : 0;
  useEffect(() => {
    if (!left) return undefined;
    const timer = setTimeout(() => setTick((n) => n + 1), left);
    return () => clearTimeout(timer);
  }, [left]);
  return left > 0;
}

/** Notes a /full answer for the hero, and warms its logo image. */
function load(t, signal) {
  return fetchTitleFull(t.mediaType, t.tmdbId, { signal })
    // getJson shape: { ok, body }. Reading `.logo` off the wrapper was
    // always undefined, so the home hero never showed a logo.
    // fetchTitleFull notes the logo only when the answer carries the field: the
    // short record (TMDB down, lib/catalog.js) has none and notes nothing, so the
    // next open asks again instead of showing the text for a week.
    .then((r) => (r?.ok && r.body?.logo) || null);
}

/** Fetch the image into the browser cache (same CORS mode as TitleLogo). */
function warmImage(path) {
  if (!path || typeof Image === 'undefined') return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.src = logoUrl(path);
}

/**
 * Logo path for a home-hero title. Row titles carry no logo: the device's note
 * answers at once for a title seen before, else the full record (the same /full
 * url the title page opens next, edge-cached). `next`, the slide after this
 * one, is looked up and its logo image warmed, so a rotation does not show the
 * text first. Returns undefined while loading, null when the title has none.
 */
export function useHeroLogo(t, next = null) {
  const key = t ? `${t.mediaType}/${t.tmdbId}` : null;
  const nextKey = next ? `${next.mediaType}/${next.tmdbId}` : null;
  const [logos, setLogos] = useState({});
  useEffect(() => {
    if (!t || t.logo !== undefined || key in logos) return undefined;
    const note = knownLogo(t.mediaType, t.tmdbId);
    if (note !== undefined && !note?.stale) return undefined;
    const ctrl = new AbortController();
    load(t, ctrl.signal)
      .then((logo) => setLogos((m) => ({ ...m, [key]: logo })))
      .catch(() => { if (!ctrl.signal.aborted) setLogos((m) => ({ ...m, [key]: null })); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!next || next.logo !== undefined || nextKey === key) return undefined;
    const note = knownLogo(next.mediaType, next.tmdbId);
    if (note !== undefined && !note?.stale) { warmImage(note?.path); return undefined; }
    const ctrl = new AbortController();
    load(next, ctrl.signal).then(warmImage).catch(() => {});
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextKey]);
  if (!t) return null;
  if (t.logo !== undefined) return t.logo;
  if (key in logos) return logos[key];
  return resolveLogo(t.mediaType, t.tmdbId, undefined);
}
