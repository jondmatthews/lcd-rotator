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
  /** the playlists a Video slide can play */
  playlistOptions?: { id: string; name: string }[];
}

/** A field with `when` applies only while that boolean setting is on. */
export function isActive(f: SettingField, fields: SettingField[], value: Record<string, unknown>): boolean {
  if (!f.when) return true;
  return (value[f.when] ?? fields.find((x) => x.key === f.when)?.default) === true;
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
  return html`<div class="field">
    <span class="field-label">${p.field.label}</span>
    ${current?.name
      ? html`<div class="place-current"><span>${current.name}</span>
          <button type="button" class="btn sm ghost" onClick=${() => p.set(null)}>Clear</button></div>`
      : html`<div class="field-hint">Not set, so the weather is hidden.</div>`}
    <input data-key=${p.field.key} type="search" placeholder=${current?.name ? 'Search for a different city' : 'Search for a city'} value=${q}
      autocomplete="off" aria-label=${p.field.label} onInput=${(e: Event) => search((e.target as HTMLInputElement).value)} />
    ${error && html`<div class="field-hint" style="color:var(--danger)">${error}</div>`}
    ${results.length > 0 && html`<div class="place-results">${results.map((r) => html`<button type="button" data-place
      onClick=${() => { p.set({ name: placeLabel(r), lat: r.lat, lon: r.lon }); setResults([]); setQ(''); }}>
      <span>${placeLabel(r)}</span><span class="faint">${r.country}</span></button>`)}</div>`}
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
        return html`<span class="with-suffix"><input data-key=${f.key} type="number" inputmode="numeric" min=${f.min} max=${f.max} value=${String(v ?? '')}
          onInput=${(e: Event) => set(f.key, num(e))} />${f.min !== undefined && f.max !== undefined && html`<span class="suffix">${f.min}–${f.max}</span>`}</span>`;
      case 'duration':
        return html`<span class="with-suffix"><input data-key=${f.key} type="number" inputmode="numeric" min="0" value=${String(v ?? '')}
          onInput=${(e: Event) => set(f.key, num(e))} /><span class="suffix">seconds</span></span>`;
      case 'boolean':
        return html`<input data-key=${f.key} type="checkbox" class="switch" checked=${v === true} onChange=${(e: Event) => set(f.key, (e.target as HTMLInputElement).checked)} />`;
      case 'select':
        return html`<select data-key=${f.key} value=${String(v ?? '')} onChange=${(e: Event) => set(f.key, (e.target as HTMLSelectElement).value)}>
          ${(f.options ?? []).map((o) => html`<option value=${o.value} selected=${o.value === v}>${o.label}</option>`)}</select>`;
      case 'sensor':
        return html`<select data-key=${f.key} value=${String(v ?? '')} onChange=${(e: Event) => set(f.key, (e.target as HTMLSelectElement).value || null)}>
          <option value="">(none)</option>
          ${(props.sensorOptions ?? []).map((o) => html`<option value=${o.id} selected=${o.id === v}>${o.label}</option>`)}</select>`;
      case 'location':
        return null;   // rendered as its own field below
      case 'playlist':
      {
        const opts = props.playlistOptions?.length ? props.playlistOptions : [{ id: 'main', name: 'Main playlist' }];
        // A playlist that was deleted plays Main, so show Main.
        const cur = opts.some((o) => o.id === v) ? v : 'main';
        return html`<select data-key=${f.key} value=${cur} onChange=${(e: Event) => set(f.key, (e.target as HTMLSelectElement).value)}>
          ${opts.map((o) => html`<option value=${o.id} selected=${o.id === cur}>${o.name}</option>`)}</select>`;
      }
    }
  };

  const field = (f: SettingField) => {
    if (f.kind === 'location') {
      return html`<${LocationField} field=${f} value=${props.value[f.key] ?? f.default} set=${(x: unknown) => set(f.key, x)} geocode=${props.geocode} />`;
    }
    if (f.kind === 'boolean') return html`<label class="field inline"><span class="field-label">${f.label}</span>${control(f)}</label>`;
    return html`<label class="field"><span class="field-label">${f.label}</span>${control(f)}</label>`;
  };

  if (!props.fields.length) return html`<div class="field-hint">No other settings for this slide.</div>`;
  return html`<div class="form">${props.fields.filter((f) => isActive(f, props.fields, props.value)).map(field)}</div>`;
}
