'use client';
import { fmtCount, fmtIST, fmtPctValue, fmtRelative } from '../../../lib/adminFormat';
import Drawer from '../Drawer';
import { rangeLabel } from '../RangeControl';
import StatusBadge from '../StatusBadge';
import { EmptyState } from '../States';
import { clientLabel, failTone, titleFacts, titleMeta, titleName, toPct } from './playsModel';
import { Languages, Poster } from './TitleParts';
import s from './plays.module.css';

const none = <span className="con-muted">No data</span>;

/**
 * One title in detail. The server keeps counts per title and day, not single
 * plays, so device, error text and resolve time do not exist to show.
 */
export default function TitleDrawer({ openKey, t, data, range, now, onClose }) {
  if (!openKey || !data) return null;
  if (!t) {
    return (
      <Drawer open title="Title not in this range" subtitle={openKey} onClose={onClose}
              footer={<div className={s.foot}><button type="button" className="con-btn" onClick={onClose}>Close</button></div>}>
        <EmptyState title={`No plays for this title in the ${rangeLabel(range).toLowerCase()}.`}
                    hint="Pick a longer range, or open a title from the list." />
      </Drawer>
    );
  }
  const f = titleFacts(t, data);
  const tone = failTone(f.failRate);
  return (
    <Drawer open title={titleName(t)} subtitle={titleMeta(t)} onClose={onClose}
            footer={(
              <div className={s.foot}>
                <a className="con-btn" href={`/title/${t.type}/${t.tmdbId}`} target="_blank" rel="noopener noreferrer">Open in Chitram</a>
                <button type="button" className="con-btn con-btn-primary" onClick={onClose}>Close</button>
              </div>
            )}>
      <div className={s.dHead}>
        <Poster path={t.posterPath} className={s.dPoster} size="w185" width={92} height={138} />
        <div className={s.dSide}>
          <div className={s.dStats}>
            <div className={s.dStat}><span className={s.dStatK}>Plays</span><span className={s.dStatV}>{fmtCount(f.plays) ?? none}</span></div>
            <div className={s.dStat}><span className={s.dStatK}>Played</span><span className={s.dStatV}>{fmtCount(f.ok) ?? none}</span></div>
            <div className={s.dStat}><span className={s.dStatK}>Failed</span><span className={`${s.dStatV} ${f.fails ? s.dStatBad : ''}`}>{fmtCount(f.fails) ?? none}</span></div>
          </div>
          <dl className={`con-kv ${s.kv}`}>
            <dt>Fail rate</dt>
            <dd>{tone ? <StatusBadge tone={tone.tone} label={`${fmtPctValue(toPct(f.failRate))} · ${tone.label}`} size="sm" /> : none}</dd>
            <dt>Share</dt>
            <dd>{f.share != null ? `${fmtPctValue(toPct(f.share))} of all plays` : none}</dd>
            <dt>Most played rank</dt>
            <dd>{f.rank ? `#${f.rank} of ${f.rankOf}` : <span className="con-muted">Not in the top {f.rankOf}</span>}</dd>
          </dl>
        </div>
      </div>

      <section className={s.dSection} aria-label="Audio">
        <h3 className={s.dH}>Audio languages, most played first</h3>
        <Languages list={t.languages} empty="No known audio language" />
      </section>

      <dl className={`con-kv ${s.kv}`}>
        <dt>Clients</dt>
        <dd>{t.clients.length ? t.clients.map(clientLabel).join(', ') : none}</dd>
        {t.type === 'tv' && (<><dt>Episodes played</dt><dd>{fmtCount(t.episodes) ?? none}</dd></>)}
        <dt>Last played</dt>
        <dd>{t.lastAt ? `${fmtIST(t.lastAt, { date: true })} · ${fmtRelative(t.lastAt, now)}` : none}</dd>
        <dt>TMDB id</dt>
        <dd className="con-mono">{t.tmdbId}</dd>
      </dl>

      <p className={s.dNote}>
        Counts are per title, over the {rangeLabel(range).toLowerCase()}. The server keeps no single plays, so device, error text and start time are not shown.
      </p>
    </Drawer>
  );
}
