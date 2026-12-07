import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import { api as defaultApi, type Api } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { Icon } from '../icons.ts';
import { formatClock } from '../format.ts';
import { Notice, explain } from '../ui.ts';
import { TmdbKeyCard } from '../Trailers.ts';
import { IntegrationsCard } from '../Integrations.ts';
import { LocationField } from '../SettingsForm.ts';
import type { Location, Prefs } from '../../shared/protocol.ts';

const WEATHER_PLACE = { key: 'location', label: 'Weather location', kind: 'location', default: null } as const;

function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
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
      <div class="card-head"><span class="eyebrow">On the LCD</span><a class="faint" href="#/themes" style="font-size:var(--t-sm)">Themes and backgrounds →</a></div>
      <div class="rows">
        <div class="setting">
          <div><div class="setting-label">PC sensors</div><div class="setting-sub">CPU, GPU and coolant temperatures</div></div>
          <span class="seg" role="group" aria-label="Sensor temperature units">
            ${seg(prefs?.sensorUnits === 'C', '°C', () => set({ sensorUnits: 'C' }))}${seg(prefs?.sensorUnits === 'F', '°F', () => set({ sensorUnits: 'F' }))}</span>
        </div>
        <div class="setting">
          <div><div class="setting-label">Weather</div><div class="setting-sub">Units for the clock and weather slides. Data from <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a></div></div>
          <span class="seg" role="group" aria-label="Weather temperature units">
            ${seg(prefs?.weatherUnits === 'C', '°C', () => set({ weatherUnits: 'C' }))}${seg(prefs?.weatherUnits === 'F', '°F', () => set({ weatherUnits: 'F' }))}</span>
        </div>
        <div class="setting setting-place">
          <${LocationField} field=${WEATHER_PLACE} value=${prefs?.location ?? null} geocode=${api.geocode}
            set=${(v: unknown) => set({ location: v as Location | null })} />
        </div>
        <div class="setting">
          <div><div class="setting-label">Clock</div><div class="setting-sub num">${prefs ? formatClock(now, prefs.clock24h) : '—'}</div></div>
          <span class="seg" role="group" aria-label="Clock format">
            ${seg(prefs?.clock24h === false, '12-hour', () => set({ clock24h: false }))}${seg(prefs?.clock24h === true, '24-hour', () => set({ clock24h: true }))}</span>
        </div>
      </div>
    </section>

    ${state.data?.youtube && html`<${TmdbKeyCard} api=${api} />`}

    <${IntegrationsCard} api=${api} />

    <section class="card widget-card" aria-label="iCUE widget">
      <span class="eyebrow">iCUE widget</span>
      <p>Install it once in iCUE (Widgets → +) and put it on the LCD. Everything else is controlled from this page.</p>
      <div><a class="btn" href="/widget/lcd-rotator.icuewidget" download><${Icon} name="download" size=${18} />Download widget</a></div>
      <div class="faint" style="font-size:var(--t-xs)">lcd-rotator.icuewidget${state.data?.displayVersion && html` · display build <span class="mono">${state.data.displayVersion}</span>`}</div>
    </section>
  </div>`;
}
