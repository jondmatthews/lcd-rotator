// Renders a slide's declared settings (SettingField[]) as form controls.
import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { SettingField } from '../display/slide-api.ts';
import type { Place } from './api.ts';

export interface SensorOption { id: string; label: string }

interface Props {
  fields: SettingField[];
  value: Record<string, unknown>;
  onChange(v: Record<string, unknown>): void;
  geocode?: (q: string) => Promise<Place[]>;
  sensorOptions?: SensorOption[];
}

const placeLabel = (p: Place) => [p.name, p.admin1].filter(Boolean).join(', ');

function LocationField(p: { field: SettingField; value: unknown; set(v: unknown): void; geocode?: Props['geocode'] }) {
  const current = p.value as { name?: string } | null;
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const search = (text: string) => {
    setQ(text);
    clearTimeout(timer.current);
    if (!p.geocode || text.trim().length < 2) { setResults([]); return; }
    timer.current = setTimeout(async () => {
      try { setResults(await p.geocode!(text)); setError(null); }
      catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    }, 300);
  };
  return html`<div>
    <div class="muted">${current?.name ? `Current: ${current.name}` : 'Not set (weather hidden)'}</div>
    <input data-key=${p.field.key} type="search" placeholder="Search for a city" value=${q}
      onInput=${(e: Event) => search((e.target as HTMLInputElement).value)} />
    ${error && html`<div class="muted">${error}</div>`}
    <div>${results.map((r) => html`<button type="button" data-place class="choice" style="width:100%"
      onClick=${() => { p.set({ name: placeLabel(r), lat: r.lat, lon: r.lon }); setResults([]); setQ(''); }}>
      ${placeLabel(r)}<span class="val">${r.country}</span></button>`)}</div>
    ${current?.name && html`<button type="button" onClick=${() => p.set(null)}>Clear</button>`}
  </div>`;
}

export function SettingsForm(props: Props) {
  const set = (key: string, v: unknown) => props.onChange({ ...props.value, [key]: v });
  const num = (e: Event) => {
    const n = Number((e.target as HTMLInputElement).value);
    return Number.isFinite(n) ? n : 0;
  };

  const control = (f: SettingField) => {
    const v = props.value[f.key] ?? f.default;
    switch (f.kind) {
      case 'text':
        return html`<input data-key=${f.key} type="text" value=${String(v ?? '')} onInput=${(e: Event) => set(f.key, (e.target as HTMLInputElement).value)} />`;
      case 'number':
        return html`<input data-key=${f.key} type="number" min=${f.min} max=${f.max} value=${String(v ?? '')} onInput=${(e: Event) => set(f.key, num(e))} />`;
      case 'duration':
        return html`<span class="row"><input data-key=${f.key} type="number" min="0" value=${String(v ?? '')} onInput=${(e: Event) => set(f.key, num(e))} /> <span class="muted">seconds</span></span>`;
      case 'boolean':
        return html`<input data-key=${f.key} type="checkbox" checked=${v === true} onChange=${(e: Event) => set(f.key, (e.target as HTMLInputElement).checked)} />`;
      case 'select':
        return html`<select data-key=${f.key} value=${String(v ?? '')} onChange=${(e: Event) => set(f.key, (e.target as HTMLSelectElement).value)}>
          ${(f.options ?? []).map((o) => html`<option value=${o.value} selected=${o.value === v}>${o.label}</option>`)}</select>`;
      case 'sensor':
        return html`<select data-key=${f.key} value=${String(v ?? '')} onChange=${(e: Event) => set(f.key, (e.target as HTMLSelectElement).value || null)}>
          <option value="">(none)</option>
          ${(props.sensorOptions ?? []).map((o) => html`<option value=${o.id} selected=${o.id === v}>${o.label}</option>`)}</select>`;
      case 'location':
        return html`<${LocationField} field=${f} value=${v} set=${(x: unknown) => set(f.key, x)} geocode=${props.geocode} />`;
      case 'playlist':
        return html`<select data-key=${f.key} disabled><option>Playlists arrive in Plan 3</option></select>`;
    }
  };

  if (!props.fields.length) return html`<div class="muted">This slide has no settings.</div>`;
  return html`<div>${props.fields.map((f) => html`<label class="field"><span>${f.label}</span>${control(f)}</label>`)}</div>`;
}
