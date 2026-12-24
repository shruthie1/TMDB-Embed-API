import { providerStatus } from '../../lib/adminStatus';
import AdminIcon, { TONE_ICON } from './AdminIcon';

/**
 * A status as a word, an icon and a colour together (never colour alone).
 *   <StatusBadge tone="bad" label="Breaker open" />
 *   <StatusBadge provider={p} />      the provider rules in lib/adminStatus.js
 * tone: ok | warn | bad | off | info. `title` lists the reasons on hover.
 */
export default function StatusBadge({ provider, tone, label, title, size = 'md' }) {
  let t = tone;
  let l = label;
  let reasons = title;
  if (provider) {
    const s = providerStatus(provider);
    t = s.tone;
    l = s.label;
    reasons = s.reasons.length ? s.reasons.join(', ') : undefined;
  }
  t = t || 'off';
  return (
    <span className={`con-badge con-badge-${size} con-tone-${t}`} data-status={l} data-tone={t} title={reasons}>
      <AdminIcon name={TONE_ICON[t] || 'off'} size={size === 'sm' ? 12 : 14} strokeWidth={2} />
      {l}
    </span>
  );
}
