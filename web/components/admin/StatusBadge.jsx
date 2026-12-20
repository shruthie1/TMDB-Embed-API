import { providerStatus } from '../../lib/adminStatus';

export default function StatusBadge({ provider }) {
  const s = providerStatus(provider);
  return (
    <span className={`ops-badge ops-${s.tone}`} data-status={s.label}
          title={s.reasons.length ? s.reasons.join(', ') : undefined}>
      {s.label}
    </span>
  );
}
