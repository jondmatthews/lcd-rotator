import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { api } from '../api.ts';
import { usePoll } from '../hooks.ts';
import type { Prefs } from '../../shared/protocol.ts';

export function Settings() {
  const state = usePoll(() => api.getState(), 5000);
  const [error, setError] = useState<string | null>(null);
  const prefs = state.data?.config.prefs;
  const set = async (p: Partial<Prefs>) => {
    try { await api.patchPrefs(p); setError(null); state.reload(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const seg = (on: boolean, label: string, onClick: () => void) => html`<button class=${on ? 'on' : ''} onClick=${onClick}>${label}</button>`;

  return html`
    ${(error ?? state.error) && html`<div class="error-banner">${error ?? state.error}</div>`}
    <div class="card">
      <h2>Display</h2>
      <div class="row spread item"><span>Temperature</span>
        <span class="seg">${seg(prefs?.units === 'C', '°C', () => set({ units: 'C' }))}${seg(prefs?.units === 'F', '°F', () => set({ units: 'F' }))}</span></div>
      <div class="row spread item"><span>Clock</span>
        <span class="seg">${seg(prefs?.clock24h === false, '12-hour', () => set({ clock24h: false }))}${seg(prefs?.clock24h === true, '24-hour', () => set({ clock24h: true }))}</span></div>
    </div>
    <div class="card">
      <h2>Widget</h2>
      <p class="muted">Install once in iCUE (Widgets → +). Everything else is controlled from this page.</p>
      <a class="btn" href="/widget/lcd-rotator.icuewidget">Download lcd-rotator.icuewidget</a>
      <p class="muted">Display build ${state.data?.displayVersion ?? '—'}</p>
    </div>`;
}
