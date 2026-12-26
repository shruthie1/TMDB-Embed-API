'use client';
import {
  blankStep, hookOptions, JS_FIELD_KEYS, JS_HOOK_WORDS, JS_PARENT_KEYS, JS_STATUS_OPTIONS, placeholderHelp, specToForm,
} from '../../../lib/adminProviders';

/**
 * The json-source record as real form fields (docs/provider-engine-spec.md section 2). No
 * JSON box and no code: hooks come from the server's list.
 *
 * Called as a function inside ProviderForm's render, not as <Component/>, so
 * each `fieldErr(path)` runs before the form lists the errors no field showed.
 *   jsonSourceFields({ form, setForm, jsonSource, fieldErr, showRoutes, canChecks, uid })
 * `form` is jsonRecordToForm() state; `jsonSource` is GET /providers `jsonSource`.
 */

/** An immutable set at a path of keys and indexes. */
export function setIn(obj, path, value) {
  if (!path.length) return value;
  const [k, ...rest] = path;
  const copy = Array.isArray(obj) ? [...obj] : { ...(obj || {}) };
  copy[k] = setIn(obj?.[k], rest, value);
  return copy;
}

const FIELD_WORDS = {
  list: 'List of links', each: 'Inner list in each item', url: 'Link', quality: 'Quality', language: 'Language', codec: 'Codec',
  kind: 'Kind', mode: 'Audio mode', label: 'Label',
};
const FIELD_HINTS = {
  list: 'Path to the list in the picked item, like data.files.',
  each: 'Optional (engine 2). Every item holds an inner list here; one link per inner item.',
  url: 'Path to the link inside each item.',
};
const EPISODE_WORDS = { seasons: 'Seasons list', seasonNumber: 'Season number', list: 'Episodes list', episodeNumber: 'Episode number', ready: 'Ready flag (optional)' };
const SUB_LIST_WORDS = { url: 'Link paths', language: 'Language code paths', languageHint: 'Language name paths', label: 'Label paths' };

function Err({ children }) { return children || null; }

function Text({ label, value, onChange, hint, err, mono = true, placeholder, ariaLabel, wide }) {
  return (
    <label className={`con-field${wide ? ' con-pa-span' : ''}`}>
      <span className="con-field-label">{label}</span>
      <input className={`con-input${mono ? ' con-mono' : ''}`} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={ariaLabel} />
      {hint && <span className="con-pa-hint">{hint}</span>}
      <Err>{err}</Err>
    </label>
  );
}

/** A path or template that may differ for film and series. */
function Spec({ label, spec, onChange, hint, err, placeholder }) {
  const s = spec || specToForm(undefined);
  return (
    <div className="con-pa-spec">
      <div className="con-pa-spec-head">
        <span className="con-field-label">{label}</span>
        <label className="con-pa-check con-pa-small">
          <input type="checkbox" checked={s.split} aria-label={`${label}: different for film and series`}
                 onChange={(e) => onChange(e.target.checked ? { ...s, split: true, movie: s.movie || s.both, tv: s.tv || s.both } : { ...s, split: false, both: s.both || s.movie || s.tv })} />
          Different for film and series
        </label>
      </div>
      {s.split ? (
        <div className="con-pa-grid">
          <input className="con-input con-mono" value={s.movie} onChange={(e) => onChange({ ...s, movie: e.target.value })} aria-label={`${label}, film`} placeholder="Film" />
          <input className="con-input con-mono" value={s.tv} onChange={(e) => onChange({ ...s, tv: e.target.value })} aria-label={`${label}, series`} placeholder="Series" />
        </div>
      ) : (
        <input className="con-input con-mono" value={s.both} onChange={(e) => onChange({ ...s, both: e.target.value })} aria-label={label} placeholder={placeholder} />
      )}
      {hint && <span className="con-pa-hint">{hint}</span>}
      <Err>{err}</Err>
    </div>
  );
}

/** Name and value rows (headers, body fields, secrets, values to take). */
function Rows({ label, rows, onChange, keys, words, max = 10, hint, err, addLabel }) {
  const [a, b] = keys;
  return (
    <div className="con-pa-rows">
      <span className="con-field-label">{label}</span>
      {rows.map((r, i) => (
        <div key={i} className="con-pa-list-row">
          <input className="con-input con-mono" value={r[a]} aria-label={`${label} ${i + 1}, ${words[0]}`} placeholder={words[0]}
                 onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [a]: e.target.value } : x)))} />
          <input className="con-input con-mono" value={r[b]} aria-label={`${label} ${i + 1}, ${words[1]}`} placeholder={words[1]}
                 onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, [b]: e.target.value } : x)))} />
          <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div className="con-pa-list-foot">
        <button type="button" className="con-btn con-btn-sm" disabled={rows.length >= max} onClick={() => onChange([...rows, { [a]: '', [b]: '' }])}>{addLabel || `Add ${words[0].toLowerCase()}`}</button>
        {hint && <span className="con-pa-hint">{hint}</span>}
      </div>
      <Err>{err}</Err>
    </div>
  );
}

function Placeholders({ list }) {
  return <span className="con-pa-hint">Placeholders: <span className="con-mono">{list.join(' ')}</span></span>;
}

function UrlBase({ label, value, onChange, err, hint }) {
  return (
    <div className="con-pa-grid">
      <label className="con-field">
        <span className="con-field-label">{label}</span>
        <select className="con-select" value={value.kind} onChange={(e) => onChange({ ...value, kind: e.target.value })} aria-label={label}>
          <option value="">None: relative links are not links</option>
          <option value="answer">The address of the last answer</option>
          <option value="template">A template</option>
        </select>
      </label>
      {value.kind === 'template' && (
        <label className="con-field">
          <span className="con-field-label">Template</span>
          <input className="con-input con-mono" value={value.template} onChange={(e) => onChange({ ...value, template: e.target.value })} aria-label={`${label}, template`} placeholder="{base}/files/" />
        </label>
      )}
      {hint && <span className="con-pa-hint con-pa-span">{hint}</span>}
      <Err>{err}</Err>
    </div>
  );
}

function ExtractFields({ value, onChange, err, base }) {
  return (
    <div className="con-pa-grid">
      <label className="con-field">
        <span className="con-field-label">Answer is</span>
        <select className="con-select" value={value.from} aria-label={`${base} answer is`} onChange={(e) => onChange({ ...value, from: e.target.value })}>
          <option value="json">JSON</option>
          <option value="next-rsc">JSON inside a Next.js page</option>
          <option value="pattern">JSON found by a pattern</option>
        </select>
      </label>
      {value.from === 'next-rsc' && (
        <div className="con-pa-span"><Spec label={`${base} start key`} spec={value.startKey} onChange={(v) => onChange({ ...value, startKey: v })} hint="The key the JSON starts at, like playback." /></div>
      )}
      {value.from === 'pattern' && (
        <Text wide label={`${base} pattern`} value={value.pattern} onChange={(v) => onChange({ ...value, pattern: v })} hint="Group 1 must be the JSON." />
      )}
      <Err>{err}</Err>
    </div>
  );
}

/** One request: method, address, headers, body, how to read it; and for a step: choose and take. */
function stepFields({ step, path, set, title, fieldErr, help, sub, onRemove }) {
  const f = `source.${path.join('.')}`;
  const up = (k) => (v) => set([...path, k], v);
  return (
    <fieldset className="con-pa-setting con-pa-step" key={f}>
      <legend className="con-field-label">{title}
        {onRemove && <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={onRemove}>Remove step</button>}
      </legend>
      <div className="con-pa-grid">
        {!sub && <Text label="Step name" value={step.name} onChange={up('name')} hint="a-z first, then letters or digits. Unique." err={fieldErr(`${f}.name`)} placeholder="search" />}
        <label className="con-field">
          <span className="con-field-label">Method</span>
          <select className="con-select" value={step.method} aria-label={`${title} method`} onChange={(e) => set(path, { ...step, method: e.target.value, methodSet: true })}>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
          {fieldErr(`${f}.method`)}
        </label>
      </div>
      <Spec label={`${title} address`} spec={step.url} onChange={up('url')} err={fieldErr(`${f}.url`)} placeholder="{base}/api/movie/{tmdb}" />
      <Placeholders list={help} />
      <Rows label={`${title} headers`} rows={step.headers} onChange={up('headers')} keys={['name', 'value']} words={['Name', 'Value']} addLabel="Add header"
            hint="No Cookie, Authorization or Content-Type." err={fieldErr(`${f}.headers`)} />
      {step.method === 'POST' && (
        <div className="con-pa-rows">
          <label className="con-field">
            <span className="con-field-label">Body type</span>
            <select className="con-select" value={step.bodyType} aria-label={`${title} body type`} onChange={(e) => set([...path, 'bodyType'], e.target.value)}>
              <option value="json">JSON</option>
              <option value="form">Form fields</option>
            </select>
          </label>
          <span className="con-field-label">Body fields</span>
          {step.bodyFields.map((b, i) => (
            <div key={i} className="con-pa-list-row">
              <input className="con-input con-mono" value={b.key} placeholder="Name" aria-label={`${title} body field ${i + 1}, name`} onChange={(e) => set([...path, 'bodyFields', i, 'key'], e.target.value)} />
              <select className="con-select" value={b.kind} aria-label={`${title} body field ${i + 1}, kind`} onChange={(e) => set([...path, 'bodyFields', i, 'kind'], e.target.value)}>
                <option value="text">Text</option>
                <option value="number">Number</option>
                <option value="boolean">True or false</option>
              </select>
              {b.kind === 'boolean' ? (
                <select className="con-select" value={b.value === 'true' ? 'true' : 'false'} aria-label={`${title} body field ${i + 1}, value`} onChange={(e) => set([...path, 'bodyFields', i, 'value'], e.target.value)}>
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : (
                <input className="con-input con-mono" value={b.value} placeholder="Value" aria-label={`${title} body field ${i + 1}, value`} onChange={(e) => set([...path, 'bodyFields', i, 'value'], e.target.value)} />
              )}
              <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => set([...path, 'bodyFields'], step.bodyFields.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <div className="con-pa-list-foot">
            <button type="button" className="con-btn con-btn-sm" onClick={() => set([...path, 'bodyFields'], [...step.bodyFields, { key: '', kind: 'text', value: '' }])}>Add body field</button>
          </div>
          {fieldErr(`${f}.body`)}
        </div>
      )}
      <ExtractFields value={step.extract} base={title} onChange={(v) => set([...path, 'extract'], { ...v, set: true })} err={fieldErr(`${f}.extract`)} />
      {!sub && (<>
        <label className="con-pa-check">
          <input type="checkbox" checked={step.choose.on} onChange={(e) => set([...path, 'choose', 'on'], e.target.checked)} />
          Choose one item from a list in this answer
        </label>
        {step.choose.on && (
          <div className="con-pa-rows">
            <Text label="List path" value={step.choose.list} onChange={(v) => set([...path, 'choose', 'list'], v)} placeholder="results" err={fieldErr(`${f}.choose.list`)} />
            <Rows label={`${title} conditions`} rows={step.choose.where} onChange={(v) => set([...path, 'choose', 'where'], v)} keys={['path', 'equals']} words={['Path', 'Equals']}
                  max={3} addLabel="Add condition" hint="The first item where every condition holds. Compare with {tmdb} or {imdb} to prove the title." err={fieldErr(`${f}.choose.where`)} />
            {fieldErr(`${f}.choose`)}
          </div>
        )}
        <Rows label={`${title} values to take`} rows={step.take} onChange={up('take')} keys={['name', 'path']} words={['Name', 'Path']} max={5} addLabel="Add value"
              hint="Read from the chosen item. Later steps use them as {v.name}." err={fieldErr(`${f}.take`)} />
      </>)}
      {fieldErr(f, true)}
    </fieldset>
  );
}

function StatusBoxes({ name, label, value, all, onChange, blocked = [], uid }) {
  const options = [...new Set([...(JS_STATUS_OPTIONS[name] || []), ...value])].sort((x, y) => x - y);
  return (
    <fieldset className="con-pa-row" aria-label={label}>
      <legend className="con-field-label">{label}</legend>
      {options.map((n) => (
        <label key={n} className="con-pa-check">
          <input type="checkbox" name={`${uid}-${name}`} checked={value.includes(n)} disabled={!value.includes(n) && blocked.includes(n)}
                 onChange={(e) => onChange(e.target.checked ? [...value, n].sort((x, y) => x - y) : value.filter((x) => x !== n))} />
          {n}
        </label>
      ))}
      {all}
    </fieldset>
  );
}

export function jsonSourceFields({ form, setForm, jsonSource, fieldErr, showRoutes = true, canChecks = true, uid = 'js' }) {
  const set = (path, v) => setForm((x) => setIn(x, path, v));
  const up = (path) => (v) => set(path, v);
  const out = form.output;
  const fieldKeys = JS_FIELD_KEYS[out];
  const hookPoints = Object.keys(form.hooks);
  const restKeys = Object.keys(form.rest || {});
  return (
    <div className="con-pa-js">
      <section className="con-pa-sec" aria-label="What it serves">
        <h3 className="con-pa-sec-title">What it serves</h3>
        <div className="con-pa-grid">
          <label className="con-field">
            <span className="con-field-label">Engine</span>
            <select className="con-select" value={String(form.engine)} onChange={(e) => set(['engine'], Number(e.target.value))} aria-label="Engine">
              <option value="1">1 (one request)</option>
              <option value="2">2 (steps, secrets, more fields)</option>
            </select>
            {fieldErr('source.engine')}
          </label>
          <label className="con-field">
            <span className="con-field-label">Id it uses</span>
            <select className="con-select" value={form.accepts.id} onChange={(e) => set(['accepts', 'id'], e.target.value)} aria-label="Id it uses">
              <option value="tmdb">TMDB</option>
              <option value="imdb">IMDb</option>
            </select>
          </label>
        </div>
        <div className="con-pa-row">
          <label className="con-pa-check"><input type="checkbox" checked={form.accepts.movie} onChange={(e) => set(['accepts', 'movie'], e.target.checked)} /> Films</label>
          <label className="con-pa-check"><input type="checkbox" checked={form.accepts.tv} onChange={(e) => set(['accepts', 'tv'], e.target.checked)} /> Series</label>
          {fieldErr('source.accepts')}
        </div>
        <Text label="Site address" value={form.base} onChange={up(['base'])} hint="https only. Templates use it as {base}." err={fieldErr('source.base')} placeholder="https://api.example.com" />
      </section>

      <section className="con-pa-sec" aria-label="Requests">
        <h3 className="con-pa-sec-title">Requests</h3>
        <div className="con-pa-row">
          <label className="con-pa-check">
            <input type="radio" name={`${uid}-mode`} checked={form.mode === 'requests'} onChange={() => setForm((x) => ({ ...x, mode: 'requests', engine: Math.max(2, Number(x.engine) || 2) }))} />
            Steps (1 to 3, engine 2)
          </label>
          <label className="con-pa-check">
            <input type="radio" name={`${uid}-mode`} checked={form.mode === 'single'} onChange={() => set(['mode'], 'single')} />
            One request
          </label>
        </div>
        {form.mode === 'requests' ? (<>
          {form.requests.map((st, i) => stepFields({
            step: st, path: ['requests', i], set, title: `Step ${i + 1}`, fieldErr,
            help: placeholderHelp(jsonSource, form, { at: i, secrets: true }),
            onRemove: form.requests.length > 1 ? () => set(['requests'], form.requests.filter((_, j) => j !== i)) : null,
          }))}
          <div className="con-pa-list-foot">
            <button type="button" className="con-btn con-btn-sm" disabled={form.requests.length >= 3} onClick={() => set(['requests'], [...form.requests, blankStep(form.requests.length)])}>Add step</button>
            <span className="con-pa-hint">Steps run in order. The last answer goes to Pick.</span>
          </div>
          {fieldErr('source.requests', true)}
        </>) : (<>
          <div className="con-pa-grid">
            <Text label="Film request" value={form.requestUrls.movie} onChange={up(['requestUrls', 'movie'])} err={fieldErr('source.requestUrls.movie')} placeholder="{base}/movie?tmdb={tmdb}" />
            <Text label="Series request" value={form.requestUrls.tv} onChange={up(['requestUrls', 'tv'])} err={fieldErr('source.requestUrls.tv')} placeholder="{base}/tv?tmdb={tmdb}&s={season}&e={episode}" />
          </div>
          <Placeholders list={placeholderHelp(jsonSource, form)} />
          {fieldErr('source.requestUrls')}
          <Rows label="Request headers" rows={form.requestHeaders} onChange={up(['requestHeaders'])} keys={['name', 'value']} words={['Name', 'Value']} addLabel="Add header"
                hint="No Cookie or Authorization." err={fieldErr('source.requestHeaders')} />
          <ExtractFields value={form.extract} base="Request" onChange={(v) => set(['extract'], { ...v, set: true })} err={fieldErr('source.extract')} />
        </>)}
      </section>

      <section className="con-pa-sec" aria-label="Pick">
        <h3 className="con-pa-sec-title">Pick the title</h3>
        <Spec label="Item path" spec={form.pick.item} onChange={(v) => setForm((x) => setIn(setIn(x, ['pick', 'item'], v), ['pick', 'itemSet'], true))}
              hint="Empty: the whole answer. May hold {season} {episode} {tmdb} {imdb} in a part." err={fieldErr('source.pick.item')} />
        <Spec label="Title id path" spec={form.pick.titleId} onChange={up(['pick', 'titleId'])}
              hint="Compared with the title's id. This is the proof for series." err={fieldErr('source.pick.titleId')} />
        <label className="con-pa-check">
          <input type="checkbox" checked={form.pick.episodes.on} onChange={(e) => set(['pick', 'episodes', 'on'], e.target.checked)} />
          Episodes are in a seasons list
        </label>
        {form.pick.episodes.on && (
          <div className="con-pa-grid">
            {Object.keys(EPISODE_WORDS).map((k) => (
              <Text key={k} label={EPISODE_WORDS[k]} value={form.pick.episodes[k]} onChange={up(['pick', 'episodes', k])} err={fieldErr(`source.pick.episodes.${k}`)} />
            ))}
          </div>
        )}
        {fieldErr('source.pick')}
      </section>

      <section className="con-pa-sec" aria-label="Links">
        <h3 className="con-pa-sec-title">Links</h3>
        <div className="con-pa-row">
          <label className="con-pa-check"><input type="radio" name={`${uid}-out`} checked={out === 'files'} onChange={() => set(['output'], 'files')} /> Files (one link per file)</label>
          <label className="con-pa-check"><input type="radio" name={`${uid}-out`} checked={out === 'master'} onChange={() => set(['output'], 'master')} /> Master playlists</label>
          {fieldErr('source.output')}
        </div>
        {out === 'master' && <p className="con-pa-hint">One master: fill Link only. Several masters (engine 2): fill List of links too, up to 8.</p>}
        <div className="con-pa-grid">
          {fieldKeys.map((k) => (
            <Spec key={k} label={FIELD_WORDS[k]} spec={form.fields[k]} onChange={up(['fields', k])} hint={FIELD_HINTS[k]} err={fieldErr(`source.fields.${k}`)} />
          ))}
        </div>
        {out === 'files' && (<>
          <div className="con-pa-grid">
            {JS_PARENT_KEYS.map((k) => (
              <Text key={k} label={`${FIELD_WORDS[k]} from the outer item`} value={form.fields.parent[k]} onChange={up(['fields', 'parent', k])} err={fieldErr(`source.fields.parent.${k}`)} />
            ))}
          </div>
          <span className="con-pa-hint">Optional (engine 2, with an inner list). The inner item&apos;s own value wins.</span>
          <div className="con-pa-grid">
            <Text label="Fixed language" value={form.fields.languageValue} onChange={up(['fields', 'languageValue'])} mono={false} placeholder="Telugu"
                  hint="Optional (engine 2). For links with no language. Never overrides one." err={fieldErr('source.fields.languageValue')} />
            <Text label="File kind" value={form.fileKind} onChange={up(['fileKind'])} placeholder="mp4" hint="Files of another kind are skipped." err={fieldErr('source.fileKind')} />
          </div>
        </>)}
        <UrlBase label="Relative links resolve against" value={form.fields.urlBase} onChange={up(['fields', 'urlBase'])} err={fieldErr('source.fields.urlBase')}
                 hint={`Engine 2. Template placeholders: ${placeholderHelp(jsonSource, form).join(' ')}`} />
        {fieldErr('source.fields', true)}
        <Text label="Original audio words" value={form.originalAudio} onChange={up(['originalAudio'])} placeholder="original" mono={false}
              hint="Up to 5, comma-separated. Values that mean original audio, language unknown." err={fieldErr('source.originalAudio')} />
        <Rows label="Playback headers" rows={form.playbackHeaders} onChange={up(['playbackHeaders'])} keys={['name', 'value']} words={['Name', 'Value']} addLabel="Add header"
              hint="Sent on every row. None: the player sends none." err={fieldErr('source.playbackHeaders')} />
      </section>

      <section className="con-pa-sec" aria-label="Subtitles">
        <h3 className="con-pa-sec-title">Subtitles</h3>
        <label className="con-pa-check">
          <input type="checkbox" checked={form.subtitles.on} onChange={(e) => set(['subtitles', 'on'], e.target.checked)} />
          The answer lists subtitles
        </label>
        {form.subtitles.on && (<>
          <Spec label="Subtitle list" spec={form.subtitles.list} onChange={up(['subtitles', 'list'])} err={fieldErr('source.subtitles.list')} placeholder="subtitles" />
          <div className="con-pa-grid">
            {Object.keys(SUB_LIST_WORDS).map((k) => (
              <Text key={k} label={SUB_LIST_WORDS[k]} value={form.subtitles[k]} onChange={up(['subtitles', k])} hint="1 to 5, comma-separated." err={fieldErr(`source.subtitles.${k}`)} />
            ))}
            <Text label="Id prefix" value={form.subtitles.idPrefix} onChange={up(['subtitles', 'idPrefix'])} placeholder="my-sub" err={fieldErr('source.subtitles.idPrefix')} />
          </div>
          <UrlBase label="Relative subtitle links resolve against" value={form.subtitles.urlBase} onChange={up(['subtitles', 'urlBase'])} err={fieldErr('source.subtitles.urlBase')} />
          <label className="con-pa-check">
            <input type="checkbox" checked={form.subtitles.request.on} onChange={(e) => set(['subtitles', 'request', 'on'], e.target.checked)} />
            Subtitles come from their own request (engine 2)
          </label>
          {form.subtitles.request.on && stepFields({
            step: form.subtitles.request, path: ['subtitles', 'request'], set, title: 'Subtitle request', fieldErr, sub: true,
            help: placeholderHelp(jsonSource, form, { secrets: true }),
          })}
          <span className="con-pa-hint">A failed subtitle request keeps every row and never counts against the server.</span>
        </>)}
        {fieldErr('source.subtitles', true)}
      </section>

      <section className="con-pa-sec" aria-label="Answers">
        <h3 className="con-pa-sec-title">Answers and expiry</h3>
        <StatusBoxes uid={uid} name="notListed" label="Not listed (HTTP)" value={form.statuses.notListed} onChange={up(['statuses', 'notListed'])} />
        <StatusBoxes uid={uid} name="throttled" label="Too many requests (HTTP)" value={form.statuses.throttled} onChange={up(['statuses', 'throttled'])} />
        <StatusBoxes uid={uid} name="expired" label="Link expired: ask again once (HTTP)" value={form.statuses.expired} onChange={up(['statuses', 'expired'])}
                     blocked={[...form.statuses.notListed, ...form.statuses.throttled]} />
        {fieldErr('source.statuses')}
        <div className="con-pa-grid">
          <Text label="Expiry field" value={form.expiry.param} onChange={up(['expiry', 'param'])} placeholder="t" hint="Optional. The link's query field that holds its expiry time." err={fieldErr('source.expiry.param')} />
          <Text label="Seconds to add" value={form.expiry.addSec} onChange={up(['expiry', 'addSec'])} placeholder="0" hint="0 to 86400." err={fieldErr('source.expiry.addSec')} />
        </div>
        {fieldErr('source.expiry')}
      </section>

      <section className="con-pa-sec" aria-label="Secrets and hooks">
        <h3 className="con-pa-sec-title">Secrets and hooks</h3>
        <Rows label="Secrets" rows={form.secrets} onChange={up(['secrets'])} keys={['name', 'ref']} words={['Name', 'REF']} max={3} addLabel="Add secret"
              hint="Engine 2. The server reads env PROVIDER_SECRET_<REF>. Use {secret.name} in requests. A record with secrets runs on the server only." err={fieldErr('source.secrets')} />
        <div className="con-pa-grid">
          {hookPoints.map((pt) => {
            const opts = hookOptions(jsonSource, pt, form.hooks[pt]);
            const cur = opts.find((o) => o.name === form.hooks[pt]);
            return (
              <label key={pt} className="con-field">
                <span className="con-field-label">{JS_HOOK_WORDS[pt] || pt} <span className="con-mono con-muted">{pt}</span></span>
                <select className="con-select" value={form.hooks[pt]} onChange={(e) => set(['hooks', pt], e.target.value)} aria-label={`Hook ${pt}`}>
                  <option value="">Default</option>
                  {opts.map((o) => <option key={o.name} value={o.name}>{o.missing ? `${o.name} (not registered)` : o.name}</option>)}
                </select>
                {cur?.about && <span className="con-pa-hint">{cur.about}</span>}
                {fieldErr(`source.hooks.${pt}`)}
              </label>
            );
          })}
        </div>
        {!jsonSource && <span className="con-pa-hint">The hook list is loading. Default needs no hook.</span>}
        {fieldErr('source.hooks')}
      </section>

      {(showRoutes || canChecks) && (
        <section className="con-pa-sec" aria-label="Routes and checks">
          <h3 className="con-pa-sec-title">Routes and checks</h3>
          {canChecks && (
            <label className="con-pa-check">
              <input type="checkbox" checked={form.checks.runtime} onChange={(e) => set(['checks', 'runtime'], e.target.checked)} />
              Check the film length against TMDB (proof for films with no id)
            </label>
          )}
          {canChecks && fieldErr('checks')}
          {showRoutes && (
            <div className="con-pa-routes">
              <span className="con-field-label">Host routes</span>
              {form.hostRoutes.map((e, i) => (e.fixed ? (
                <p key={`fixed-${i}`} className="con-pa-route-fixed">A pattern route: kept as stored.</p>
              ) : (
                <div key={`route-${i}`} className="con-pa-route">
                  <input className="con-input con-mono" value={e.host} placeholder="cdn.example.com" aria-label={`Route ${i + 1} host`} onChange={(ev) => set(['hostRoutes', i, 'host'], ev.target.value)} />
                  <label className="con-pa-check"><input type="checkbox" checked={e.web} onChange={(ev) => set(['hostRoutes', i, 'web'], ev.target.checked)} /> Web via VM</label>
                  <label className="con-pa-check"><input type="checkbox" checked={e.apk} onChange={(ev) => set(['hostRoutes', i, 'apk'], ev.target.checked)} /> App via VM</label>
                  <input className="con-input" value={e.why} placeholder="Why (what you measured)" aria-label={`Route ${i + 1} why`} onChange={(ev) => set(['hostRoutes', i, 'why'], ev.target.value)} />
                  <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => set(['hostRoutes'], form.hostRoutes.filter((_, j) => j !== i))}>Remove</button>
                </div>
              )))}
              <div className="con-pa-list-foot">
                <button type="button" className="con-btn con-btn-sm" disabled={form.hostRoutes.length >= 20}
                        onClick={() => set(['hostRoutes'], [...form.hostRoutes, { host: '', web: false, apk: false, why: '', webReferrer: '', fixed: null }])}>Add host</button>
                <span className="con-pa-hint">Hosts the links play from. Expiry reads these hosts.</span>
              </div>
              {fieldErr('hostRoutes')}
            </div>
          )}
        </section>
      )}

      {restKeys.length > 0 && (
        <section className="con-pa-sec" aria-label="Kept as stored">
          <h3 className="con-pa-sec-title">Kept as stored</h3>
          {restKeys.map((k) => (
            <div key={k} className="con-pa-list-row">
              <span className="con-mono">{k}</span>
              <span className="con-pa-hint">{['budgetMs', 'stepTimeoutMs'].includes(k) ? 'Engine 1 only. Engine 2 uses the time limits below.' : 'Not a json-source field.'}</span>
              <button type="button" className="con-btn con-btn-sm con-btn-ghost" onClick={() => setForm((x) => ({ ...x, rest: Object.fromEntries(Object.entries(x.rest).filter(([y]) => y !== k)) }))}>Remove</button>
              {fieldErr(`source.${k}`)}
            </div>
          ))}
        </section>
      )}
      {fieldErr('source', true)}
    </div>
  );
}
