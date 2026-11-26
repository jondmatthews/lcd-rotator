import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { api as defaultApi, type Api } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { Icon } from '../icons.ts';
import { formatClock } from '../format.ts';
import { ConfirmDialog, Notice, explain } from '../ui.ts';
import { BG_LIMITS, type Background, type Prefs } from '../../shared/protocol.ts';
import { THEMES, type Theme } from '../../shared/themes.ts';

function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** One theme's background: thumbnail, upload/replace, remove, and brightness/blur sliders that save on release. */
function BackgroundRow(p: { theme: Theme; name: string; bg: Background | null; api: Api; onSaved(): void; onError(e: unknown): void }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState<{ brightness: number; blur: number } | null>(null);   // while dragging
  useEffect(() => { setDraft(null); }, [p.bg?.file, p.bg?.brightness, p.bg?.blur]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); p.onSaved(); } catch (e) { p.onError(e); } finally { setBusy(false); }
  };
  const upload = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) void run(() => p.api.putBackground(p.theme, file));
    input.value = '';   // choosing the same file again still uploads
  };
  const values = draft ?? (p.bg ? { brightness: p.bg.brightness, blur: p.bg.blur } : null);
  const slider = (key: 'brightness' | 'blur', label: string, shown: string, min: number, max: number, value: number, toStored: (v: number) => number) => {
    const id = `bg-${p.theme}-${key}`;
    return html`<div class="bg-slider">
      <label for=${id}>${label}</label>
      <input type="range" id=${id} name=${key} min=${min} max=${max} step="1" value=${value} disabled=${busy}
        onInput=${(e: Event) => setDraft({ ...values!, [key]: toStored(Number((e.currentTarget as HTMLInputElement).value)) })}
        onChange=${(e: Event) => { const v = toStored(Number((e.currentTarget as HTMLInputElement).value)); void run(() => p.api.patchBackground(p.theme, { [key]: v })); }} />
      <output for=${id} class="num">${shown}</output>
    </div>`;
  };
  return html`<div class="bg-row" data-bg-theme=${p.theme}>
    <div class="bg-thumb">${p.bg ? html`<img src=${`/media/backgrounds/${p.bg.file}`} alt=${`${p.name} background`} loading="lazy" />` : html`<span class="faint">No image</span>`}</div>
    <div class="bg-body">
      <div class="bg-head">
        <div class="setting-label">${p.name}</div>
        <span class="bg-actions">
          <label class=${`btn sm${busy ? ' is-busy' : ''}`}>${busy ? 'Saving…' : p.bg ? 'Replace' : 'Upload'}
            <input type="file" class="sr-only" accept="image/jpeg,image/png,image/webp" disabled=${busy} onChange=${upload} /></label>
          ${p.bg && html`<button type="button" class="btn sm ghost danger" disabled=${busy} onClick=${() => setConfirming(true)}>Remove</button>`}
        </span>
      </div>
      ${values && html`<div class="bg-sliders">
        ${slider('brightness', 'Brightness', `${Math.round(values.brightness * 100)}%`, BG_LIMITS.brightness[0] * 100, BG_LIMITS.brightness[1] * 100, Math.round(values.brightness * 100), (v) => v / 100)}
        ${slider('blur', 'Blur', `${values.blur} px`, BG_LIMITS.blur[0], BG_LIMITS.blur[1], values.blur, (v) => v)}
      </div>`}
    </div>
    <${ConfirmDialog} open=${confirming} danger=${true} title=${`Remove the ${p.name} background?`} confirmLabel="Remove"
      onCancel=${() => setConfirming(false)}
      onConfirm=${() => { setConfirming(false); void run(() => p.api.deleteBackground(p.theme)); }}>
      The LCD goes back to plain black for this theme. You can upload another image any time.
    <//>
  </div>`;
}

export function Settings(props: { apiImpl?: Api; pollMs?: number }) {
  const api = props.apiImpl ?? defaultApi;
  const state = usePoll(() => api.getState(), props.pollMs ?? 5000);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<Prefs>>({});   // shows the choice at once, before the poll catches up
  const now = useMinute();
  const prefs = state.data ? { ...state.data.config.prefs, ...pending } : null;
  const set = async (p: Partial<Prefs>) => {
    setPending({ ...pending, ...p });
    try { await api.patchPrefs(p); setError(null); state.reload(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setPending({}); }
  };
  const seg = (on: boolean, label: string, onClick: () => void) =>
    html`<button type="button" class=${on ? 'on' : ''} aria-pressed=${on} onClick=${onClick}>${label}</button>`;

  return html`<div class="page">
    ${(error ?? state.error) && html`<${Notice}>${explain((error ?? state.error)!)}<//>`}
    <section class="card flush" aria-label="Display">
      <div class="card-head"><span class="eyebrow">On the LCD</span></div>
      <div class="rows">
        <div class="setting">
          <div><div class="setting-label">Theme</div><div class="setting-sub">How every slide looks</div></div>
          <span class="seg" role="group" aria-label="Theme">
            ${THEMES.map((t) => seg(prefs?.theme === t.id, t.name, () => set({ theme: t.id })))}</span>
        </div>
        <div class="setting">
          <div><div class="setting-label">PC sensors</div><div class="setting-sub">CPU, GPU and coolant temperatures</div></div>
          <span class="seg" role="group" aria-label="Sensor temperature units">
            ${seg(prefs?.sensorUnits === 'C', '°C', () => set({ sensorUnits: 'C' }))}${seg(prefs?.sensorUnits === 'F', '°F', () => set({ sensorUnits: 'F' }))}</span>
        </div>
        <div class="setting">
          <div><div class="setting-label">Weather</div><div class="setting-sub">Temperature on the clock slide</div></div>
          <span class="seg" role="group" aria-label="Weather temperature units">
            ${seg(prefs?.weatherUnits === 'C', '°C', () => set({ weatherUnits: 'C' }))}${seg(prefs?.weatherUnits === 'F', '°F', () => set({ weatherUnits: 'F' }))}</span>
        </div>
        <div class="setting">
          <div><div class="setting-label">Clock</div><div class="setting-sub num">${prefs ? formatClock(now, prefs.clock24h) : '—'}</div></div>
          <span class="seg" role="group" aria-label="Clock format">
            ${seg(prefs?.clock24h === false, '12-hour', () => set({ clock24h: false }))}${seg(prefs?.clock24h === true, '24-hour', () => set({ clock24h: true }))}</span>
        </div>
      </div>
    </section>

    <section class="card flush" aria-label="Backgrounds">
      <div class="card-head"><span class="eyebrow">Backgrounds</span></div>
      <p class="card-note">One image per theme, dimmed behind every slide. JPEG, PNG or WebP up to 15 MB.</p>
      <div class="rows">
        ${THEMES.map((t) => html`<${BackgroundRow} key=${t.id} theme=${t.id} name=${t.name} api=${api}
          bg=${state.data ? state.data.config.backgrounds?.[t.id] ?? null : null}
          onSaved=${() => { setError(null); state.reload(); }}
          onError=${(e: unknown) => setError(e instanceof Error ? e.message : String(e))} />`)}
      </div>
    </section>

    <section class="card widget-card" aria-label="iCUE widget">
      <span class="eyebrow">iCUE widget</span>
      <p>Install it once in iCUE (Widgets → +) and put it on the LCD. Everything else is controlled from this page.</p>
      <div><a class="btn" href="/widget/lcd-rotator.icuewidget" download><${Icon} name="download" size=${18} />Download widget</a></div>
      <div class="faint" style="font-size:var(--t-xs)">lcd-rotator.icuewidget${state.data?.displayVersion && html` · display build <span class="mono">${state.data.displayVersion}</span>`}</div>
    </section>
  </div>`;
}
