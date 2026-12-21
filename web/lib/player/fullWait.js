import { PREFERRED_LANGUAGE } from '../backend';
import { languageName } from '../subtitles';
import { nextAlive } from './deadSources';

/**
 * The longest a failover waits for the ?full=1 rows before it leaves the
 * wanted language. The full answer is bounded by the VM's per-provider
 * deadline (PROVIDER_DEADLINE_MS, providers/registry.js: 20 s), so it cannot
 * usefully wait longer. Same number on the APK (FailPolicy.FULL_WAIT_MS).
 */
export const FULL_WAIT_MS = 20000;

const key = (l) => String(languageName(l) || '').trim().toLowerCase();

/** The row's tags name the language. */
export function carriesLanguage(row, lang) {
  const want = key(lang);
  return Boolean(want) && (row?.languages || []).some((l) => key(l) === want);
}

/**
 * The language a failover must not leave. The viewer's own pick first. Then the
 * preferred language when the failed row carries it: a multi-audio CastleTV
 * row lists Hindi first (1384528), so the playing language read from the row
 * says Hindi though the row was started for Telugu. Else the playing one.
 */
export function wantedLanguage({ picked = null, from = null, ctx = {} } = {}) {
  if (picked) return picked;
  if (carriesLanguage(from, PREFERRED_LANGUAGE)) return PREFERRED_LANGUAGE;
  return ctx?.lang || PREFERRED_LANGUAGE;
}

/**
 * One failover decision (784572, 2026-12-21). The partial first answer held
 * only CastleTV Telugu rows, all one wrong-length file, and the player left
 * Telugu for an untagged OneTouchTV row while the ?full=1 rows that could
 * carry Telugu were still pending.
 *
 * `lang` is the wanted language (wantedLanguage). `wait` is true when no alive
 * row carries it, the full list is still pending, and FULL_WAIT_MS has not
 * passed. Otherwise `alt` is the best alive row in the wanted language, or,
 * with none, nextAlive's pick by the existing order (`ctx` as given). Run
 * again after the wait on the merged list with the same `lang`: onMore
 * appends new rows at the end, so the language decides, not list order.
 * Rows are never dropped or rewritten.
 */
export function failoverStep({ sources = [], dead = new Set(), ctx = {}, lang = null, morePending = false, waitedMs = 0 } = {}) {
  const want = lang || ctx?.lang || PREFERRED_LANGUAGE;
  const inLang = nextAlive(sources, dead, { ...ctx, lang: want });
  if (inLang && carriesLanguage(inLang, want)) return { wait: false, alt: inLang, lang: want };
  const alt = nextAlive(sources, dead, ctx || {});
  if (alt && morePending && (Number(waitedMs) || 0) < FULL_WAIT_MS) return { wait: true, alt: null, lang: want };
  return { wait: false, alt, lang: want };
}
