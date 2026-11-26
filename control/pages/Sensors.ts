import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { api as defaultApi, type Api, type SensorsState } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { isUsable, ROLE_LABELS } from '../../shared/sensor-roles.ts';
import { SENSOR_ROLES, type SensorInfo, type SensorRole } from '../../shared/protocol.ts';
import { formatReading, splitName } from '../format.ts';
import { Icon } from '../icons.ts';
import { Empty, Notice, explain } from '../ui.ts';

type Units = 'C' | 'F';

// One card per stat. By default only the recommended sensor and its siblings on the same device are
// offered; everything else is behind "Show all sensors". Hidden devices never appear in that list.
function RoleCard(p: { role: SensorRole; s: SensorsState; units: Units; pick(role: SensorRole, id: string): void }) {
  const [all, setAll] = useState(false);
  const c = p.s.choices[p.role];
  const mapped = p.s.map[p.role];
  const mappedInfo = p.s.catalog.find((x) => x.id === mapped);
  const listed = [c.recommended, ...c.alternatives].filter(Boolean) as SensorInfo[];
  if (mappedInfo && !listed.some((x) => x.id === mappedInfo.id) && !(all && c.others.some((x) => x.id === mappedInfo.id))) listed.push(mappedInfo);

  const option = (x: SensorInfo, showDevice: boolean) => {
    const n = splitName(x.name);
    const source = [showDevice ? x.device : '', n.source ?? ''].filter(Boolean).join(' · ');
    return html`<label class="choice">
      <input type="radio" name=${`role-${p.role}`} value=${x.id} checked=${x.id === mapped} onChange=${() => p.pick(p.role, x.id)} />
      <span class="choice-text">
        <span class="choice-name">${n.title}${x.id === c.recommended?.id && html`<span class="pill badge">recommended</span>`}</span>
        ${source && html`<span class="choice-src">${source}</span>`}
      </span>
      <span class="val">${formatReading(x, p.units)}</span>
    </label>`;
  };

  const extra = c.others.filter((x) => !listed.some((l) => l.id === x.id));
  return html`<section class=${`card sensor-card ${all ? 'expanded' : ''}`} data-role=${p.role}>
    <div class="sensor-head">
      <span class="title">${ROLE_LABELS[p.role]}</span>
      <span class=${`sensor-reading ${mappedInfo ? '' : 'none'}`}>${mappedInfo ? formatReading(mappedInfo, p.units) : mapped ? 'Unavailable' : 'Not set'}</span>
    </div>
    ${!mapped && html`<div class="sensor-note">The LCD shows “—” for this until you pick a sensor.</div>`}
    ${mapped && !mappedInfo && html`<div class="sensor-note">The chosen sensor isn't reported by iCUE right now.</div>`}
    ${listed.length > 0 && html`<div class="choices">${listed.map((x) => option(x, x.device !== c.recommended?.device))}</div>`}
    ${c.others.length > 0 && html`<div class="show-all">
      <button type="button" class="btn sm ghost" data-show-all aria-expanded=${all} onClick=${() => setAll(!all)}>
        ${all ? 'Show fewer' : `Show all sensors (${c.others.length})`}</button></div>`}
    ${all && extra.length > 0 && html`<div class="extra">${[...new Set(extra.map((x) => x.device))].map((d) => html`<div class="device-group">
      <div class="device-head eyebrow">${d}</div>
      ${extra.filter((x) => x.device === d).map((x) => option(x, false))}
    </div>`)}</div>`}
  </section>`;
}

export function Sensors(props: { apiImpl?: Api; pollMs?: number }) {
  const api = props.apiImpl ?? defaultApi;
  const st = usePoll(() => api.getSensors(), props.pollMs ?? 2000);
  // °C/°F preference for the readings; quietly falls back to °C if the state can't be read.
  const prefs = usePoll(async () => (await api.getState()).config.prefs, Math.max(props.pollMs ?? 2000, 10_000));
  const units: Units = prefs.data?.sensorUnits ?? 'C';
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); setError(null); st.reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const s = st.data;
  if (!s) {
    return html`<div class="page">${st.error ? html`<${Notice}>${explain(st.error)}<//>` : html`<div class="loading">Loading sensors…</div>`}</div>`;
  }
  if (!s.catalog.length) {
    return html`<div class="page"><div class="card"><${Empty} title="Waiting for the LCD to report its sensors">
      Make sure the LCD Rotator widget is on the screen in iCUE. This page fills in by itself.<//></div></div>`;
  }

  const usable = s.catalog.filter(isUsable);
  const devices = [...new Set(usable.map((x) => x.device))].sort((a, b) => a.localeCompare(b));
  const toggle = (d: string) => run(() => api.putHiddenDevices(s.hiddenDevices.includes(d) ? s.hiddenDevices.filter((x) => x !== d) : [...s.hiddenDevices, d]));
  const hiddenCount = devices.filter((d) => s.hiddenDevices.includes(d)).length;

  return html`<div class="page wide">
    ${(error ?? st.error) && html`<${Notice}>${explain((error ?? st.error)!)}<//>`}
    <p class="lead">Which sensor feeds each reading on the LCD. The recommended one is usually right.</p>
    <div class="sensor-grid">
      ${SENSOR_ROLES.map((role) => html`<${RoleCard} role=${role} s=${s} units=${units} pick=${(r: SensorRole, id: string) => run(() => api.putSensorMap({ [r]: id }))} />`)}
    </div>
    <details class="card flush disclosure">
      <summary>
        <span class="title">Hide devices</span>
        <span class="pill">${hiddenCount} hidden</span>
        <span class="chev"><${Icon} name="chevron" size=${18} /></span>
      </summary>
      <div class="sensor-note">Hidden devices are left out of “Show all sensors”.</div>
      <div class="rows" style="border-top:1px solid var(--line)">
        ${devices.map((d) => {
          const count = usable.filter((x) => x.device === d).length;
          return html`<label class="device-row">
            <span class="choice-text"><span>${d}</span><span class="choice-src">${count} ${count === 1 ? 'sensor' : 'sensors'}</span></span>
            <input type="checkbox" class="switch" data-device=${d} checked=${s.hiddenDevices.includes(d)} onChange=${() => toggle(d)} />
          </label>`;
        })}
      </div>
    </details>
  </div>`;
}
