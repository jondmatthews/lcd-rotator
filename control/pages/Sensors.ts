import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { api as defaultApi, type Api, type SensorsState } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { isUsable, ROLE_LABELS } from '../../shared/sensor-roles.ts';
import { SENSOR_ROLES, type SensorInfo, type SensorRole } from '../../shared/protocol.ts';

// One card per stat. By default only the recommended sensor and its siblings on the same device are
// offered; everything else is behind "Show all sensors". Hidden devices never appear in that list.
function RoleCard(p: { role: SensorRole; s: SensorsState; pick(role: SensorRole, id: string): void }) {
  const [all, setAll] = useState(false);
  const c = p.s.choices[p.role];
  const mapped = p.s.map[p.role];
  const mappedInfo = p.s.catalog.find((x) => x.id === mapped);
  const listed = [c.recommended, ...c.alternatives].filter(Boolean) as SensorInfo[];
  if (mappedInfo && !listed.some((x) => x.id === mappedInfo.id) && !(all && c.others.some((x) => x.id === mappedInfo.id))) listed.push(mappedInfo);

  const option = (x: SensorInfo, showDevice: boolean) => html`<label class="choice">
    <input type="radio" name=${`role-${p.role}`} value=${x.id} checked=${x.id === mapped} onChange=${() => p.pick(p.role, x.id)} />
    <span>${showDevice ? html`<span class="muted">${x.device} / </span>` : ''}${x.name}
      ${x.id === c.recommended?.id && html` <span class="pill badge">recommended</span>`}</span>
    <span class="val">${x.value} ${x.units}</span></label>`;

  let lastDevice = '';
  return html`<div class="card" data-role=${p.role}>
    <h2>${ROLE_LABELS[p.role]}</h2>
    ${!mapped && html`<div class="muted">Not set — shows "—" on the LCD.</div>`}
    ${mapped && !mappedInfo && html`<div class="muted">The chosen sensor isn't reported by iCUE right now.</div>`}
    ${listed.map((x) => option(x, x.device !== c.recommended?.device))}
    ${c.others.length > 0 && html`<button type="button" data-show-all onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all sensors (${c.others.length})`}</button>`}
    ${all && c.others.filter((x) => !listed.some((l) => l.id === x.id)).map((x) => {
      const header = x.device !== lastDevice ? html`<div class="muted" style="margin-top:10px">${x.device}</div>` : '';
      lastDevice = x.device;
      return html`${header}${option(x, false)}`;
    })}
  </div>`;
}

export function Sensors(props: { apiImpl?: Api; pollMs?: number }) {
  const api = props.apiImpl ?? defaultApi;
  const st = usePoll(() => api.getSensors(), props.pollMs ?? 2000);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); setError(null); st.reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const s = st.data;
  if (!s) return html`${st.error && html`<div class="error-banner">${st.error}</div>`}<div class="card muted">Loading…</div>`;
  if (!s.catalog.length) return html`<div class="card muted">Waiting for the LCD to report its sensors. Make sure the widget is on the screen.</div>`;

  const devices = [...new Set(s.catalog.filter(isUsable).map((x) => x.device))].sort();
  const toggle = (d: string) => run(() => api.putHiddenDevices(s.hiddenDevices.includes(d) ? s.hiddenDevices.filter((x) => x !== d) : [...s.hiddenDevices, d]));

  return html`
    ${(error ?? st.error) && html`<div class="error-banner">${error ?? st.error}</div>`}
    ${SENSOR_ROLES.map((role) => html`<${RoleCard} role=${role} s=${s} pick=${(r: SensorRole, id: string) => run(() => api.putSensorMap({ [r]: id }))} />`)}
    <div class="card">
      <h2>Hidden devices</h2>
      <p class="muted">Hidden devices are left out of "Show all sensors".</p>
      ${devices.map((d) => html`<label class="choice"><input type="checkbox" data-device=${d} checked=${s.hiddenDevices.includes(d)} onChange=${() => toggle(d)} />${d}</label>`)}
    </div>`;
}
