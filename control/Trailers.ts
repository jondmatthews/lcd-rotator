// Movie trailers on the control page (Plan 3e): the TMDB key (Settings) and a playlist's trailer feed
// (Videos). The key is write-only here: once saved, the page only shows its last 4 characters.
import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import type { Api, TmdbKeyState } from './api.ts';
import { FEED_DEFAULTS, POOL_MAX, type TrailerFeed, type TrailerFeedSettings } from '../shared/trailers.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ago(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** "Trailers from TMDB · 1980–1989 · keeps 20, swaps 5 a day · updated 3 h ago" */
export function feedSummary(f: TrailerFeed, now: number): string {
  const years = f.toYear === null ? `${f.fromYear}–present` : f.toYear === f.fromYear ? String(f.fromYear) : `${f.fromYear}–${f.toYear}`;
  const swaps = f.swapsPerDay ? `swaps ${f.swapsPerDay} a day` : 'no daily swaps';
  const when = f.lastRunAt === null ? 'not updated yet' : `updated ${ago(now - f.lastRunAt)}`;
  return `Trailers from TMDB · ${years} · keeps ${f.poolSize}, ${swaps} · ${when}`;
}

const NOTICE = 'This product uses the TMDB API but is not endorsed or certified by TMDB.';

/** Settings: the TMDB key. */
export function TmdbKeyCard(p: { api: Api }) {
  const [state, setState] = useState<TmdbKeyState | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { p.api.getTmdb().then(setState, (e) => setError(errText(e))); }, []);
  const save = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    try { setState(await p.api.putTmdb(key.trim())); setKey(''); setError(null); } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  const remove = async () => {
    try { setState(await p.api.deleteTmdb()); setError(null); } catch (err) { setError(errText(err)); }
  };
  return html`<section class="card" aria-label="Movie trailers">
    <div class="card-head"><span class="eyebrow">Movie trailers</span></div>
    <p class="faint" style="font-size:var(--t-sm)">A playlist can fill itself with trailers from The Movie Database (TMDB).
      It needs a free API key: make an account at <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">themoviedb.org</a>,
      then Settings → API. Either the API key or the read access token works.</p>
    ${state?.configured
      ? html`<div class="setting" style="padding-left:0;padding-right:0"><div><div class="setting-label">Key saved (…${state.hint})</div>
          <div class="setting-sub">Playlists with trailers turned on update once a day.</div></div>
          <button type="button" class="btn sm ghost danger" onClick=${remove}>Remove</button></div>`
      : state && html`<form class="add-link" onSubmit=${save}>
          <input type="password" autocomplete="off" data-field="tmdbKey" aria-label="TMDB API key" placeholder="TMDB API key or read access token"
            value=${key} onInput=${(e: Event) => setKey((e.target as HTMLInputElement).value)} />
          <button type="submit" class="btn" disabled=${busy || !key.trim()}>${busy ? 'Checking…' : 'Save key'}</button>
        </form>`}
    ${error && html`<div class="field-error" role="alert">${error}</div>`}
    <div class="faint" style="font-size:var(--t-xs)">${NOTICE}</div>
  </section>`;
}

/** Videos: the current playlist's trailer feed, under the playlist bar. Render it with key=playlistId. */
export function TrailerFeedPanel(p: { api: Api; playlistId: string; feed: TrailerFeed | null; tmdbConfigured: boolean; now: number; onChanged(): void }) {
  const thisYear = new Date(p.now).getFullYear();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ from: '', to: '', present: true, pool: '', swaps: '' });
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The server's latest answer (after Save, Refresh or Turn off) until the page's next reload brings it in.
  const [local, setLocal] = useState<{ feed: TrailerFeed | null } | null>(null);
  useEffect(() => { setLocal(null); }, [p.feed]);
  const feed = local ? local.feed : p.feed;

  const open = () => {
    const f = feed;
    setForm({
      from: String(f?.fromYear ?? thisYear), to: String(f?.toYear ?? thisYear), present: f ? f.toYear === null : true,
      pool: String(f?.poolSize ?? FEED_DEFAULTS.poolSize), swaps: String(f?.swapsPerDay ?? FEED_DEFAULTS.swapsPerDay),
    });
    setError(null);
    setEditing(true);
  };
  const save = async () => {
    const s: TrailerFeedSettings = {
      fromYear: Number(form.from), toYear: form.present ? null : Number(form.to), poolSize: Number(form.pool), swapsPerDay: Number(form.swaps),
    };
    setBusy(true);
    try { const r = await p.api.putTrailers(p.playlistId, s); setLocal({ feed: r.trailers }); setEditing(false); setError(null); setResult(null); p.onChanged(); }
    catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  const refresh = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await p.api.refreshTrailers(p.playlistId);
      setLocal({ feed: r.trailers });   // an error shows once, as the feed's last error
      setResult(r.error ? null : r.added ? `Added ${r.added} trailer${r.added === 1 ? '' : 's'} to the queue` : 'Nothing new to add today');
      p.onChanged();
    } catch (e) { setResult(errText(e)); } finally { setBusy(false); }
  };
  const off = async () => {
    try { await p.api.deleteTrailers(p.playlistId); setLocal({ feed: null }); setResult(null); p.onChanged(); } catch (e) { setError(errText(e)); }
  };
  const field = (k: keyof typeof form) => (e: Event) => { const v = (e.target as HTMLInputElement).value; setForm((f) => ({ ...f, [k]: v })); };
  const num = (k: 'from' | 'to' | 'pool' | 'swaps', name: string, label: string, o: { min: number; max: number; disabled?: boolean }) =>
    html`<label class="field"><span class="field-label">${label}</span>
      <input type="number" inputmode="numeric" data-field=${name} min=${o.min} max=${o.max} value=${form[k]} disabled=${o.disabled} onInput=${field(k)} /></label>`;

  if (editing) {
    return html`<div class="trailer-feed editing">
      <div class="field-pair">
        ${num('from', 'fromYear', 'From year', { min: 1900, max: thisYear + 2 })}
        ${num('to', 'toYear', 'To year', { min: 1900, max: thisYear + 2, disabled: form.present })}
      </div>
      <label class="field inline"><span class="field-label">Up to the present (keeps moving forward)</span>
        <input type="checkbox" class="switch" data-field="present" checked=${form.present}
          onChange=${(e: Event) => { const on = (e.target as HTMLInputElement).checked; setForm((f) => ({ ...f, present: on })); }} /></label>
      <div class="field-pair">
        ${num('pool', 'poolSize', 'Trailers to keep', { min: 1, max: POOL_MAX })}
        ${num('swaps', 'swapsPerDay', 'Swap each day', { min: 0, max: POOL_MAX })}
      </div>
      ${!p.tmdbConfigured && html`<div class="field-hint">Trailers need a TMDB key: add one in <a href="#/settings">Settings</a>.</div>`}
      <div class="field-hint">Each trailer is downloaded and converted, a few minutes each. Trailers it swaps out are deleted.</div>
      ${error && html`<div class="field-error" role="alert">${error}</div>`}
      <div class="panel-actions"><span class="spacer"></span>
        <button type="button" class="btn ghost" onClick=${() => setEditing(false)}>Cancel</button>
        <button type="button" class="btn primary" onClick=${save} disabled=${busy}>Save</button></div>
    </div>`;
  }
  if (!feed) {
    return html`<div class="trailer-feed"><button type="button" class="btn sm ghost" onClick=${open}>Fill with movie trailers…</button></div>`;
  }
  return html`<div class="trailer-feed on">
    <div class="trailer-summary">${feedSummary(feed, p.now)}</div>
    ${feed.lastError && html`<div class="field-error" role="alert">${feed.lastError}${!p.tmdbConfigured ? html` — <a href="#/settings">Settings</a>` : null}</div>`}
    ${result && html`<div class="field-hint">${result}</div>`}
    ${error && html`<div class="field-error" role="alert">${error}</div>`}
    <div class="trailer-actions">
      <button type="button" class="btn sm" onClick=${refresh} disabled=${busy}>${busy ? 'Asking TMDB…' : 'Refresh now'}</button>
      <button type="button" class="btn sm ghost" onClick=${open}>Change</button>
      <button type="button" class="btn sm ghost" onClick=${off}>Turn off</button>
    </div>
  </div>`;
}
