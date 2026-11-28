// Settings → Integrations (Plan 5): the UniFi console (address, Network and Protect API keys) for the
// Camera and Network slides, and an optional NASA key. Keys are write-only: saved ones show as "…abcd".
import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import type { Api, Integrations, UnifiTest } from './api.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
type KeyField = 'unifiNetworkKey' | 'unifiProtectKey' | 'nasaKey';
const KEY_LABEL: Record<KeyField, string> = { unifiNetworkKey: 'Network key', unifiProtectKey: 'Protect key', nasaKey: 'NASA key' };

export function IntegrationsCard(p: { api: Api }) {
  const [state, setState] = useState<Integrations | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<UnifiTest | null>(null);
  const [testing, setTesting] = useState(false);
  useEffect(() => { p.api.getIntegrations().then((s) => { setState(s); setForm({ unifiHost: s.unifiHost }); }, (e) => setError(errText(e))); }, []);

  const set = (k: string) => (e: Event) => { const v = (e.target as HTMLInputElement).value; setForm((f) => ({ ...f, [k]: v })); };
  const changes = () => {
    const out: Record<string, string | null> = {};
    if (state && (form.unifiHost ?? '').trim() !== state.unifiHost) out.unifiHost = (form.unifiHost ?? '').trim();
    for (const k of ['unifiNetworkKey', 'unifiProtectKey', 'nasaKey'] as const) if ((form[k] ?? '').trim()) out[k] = form[k]!.trim();
    return out;
  };
  const save = async (e?: Event) => {
    e?.preventDefault();
    const c = changes();
    if (!Object.keys(c).length) return;
    setBusy(true);
    try {
      const s = await p.api.putIntegrations(c);
      setState(s);
      setForm({ unifiHost: s.unifiHost });
      setError(null);
      setTest(null);
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  const remove = async (k: KeyField) => {
    try { const s = await p.api.putIntegrations({ [k]: null }); setState(s); setTest(null); } catch (err) { setError(errText(err)); }
  };
  const runTest = async () => {
    setTesting(true);
    try { setTest(await p.api.testUnifi()); setError(null); } catch (err) { setError(errText(err)); } finally { setTesting(false); }
  };

  const keyRow = (k: KeyField, placeholder: string) => html`<div class="integ-row">
    <span class="field-label">${KEY_LABEL[k]}</span>
    ${state?.[k]
      ? html`<span class="integ-saved">${KEY_LABEL[k]} saved (…${state[k]})</span>
          <button type="button" class="btn sm ghost danger" onClick=${() => remove(k)}>Remove ${KEY_LABEL[k]}</button>`
      : html`<input type="password" autocomplete="off" data-field=${k} aria-label=${KEY_LABEL[k]} placeholder=${placeholder}
          value=${form[k] ?? ''} onInput=${set(k)} />`}
  </div>`;

  return html`<section class="card" aria-label="Integrations">
    <div class="card-head"><span class="eyebrow">Integrations</span></div>
    ${state && html`<form class="integ" onSubmit=${save}>
      <div class="integ-group">
        <div class="setting-label">UniFi</div>
        <div class="setting-sub">For the Camera and Network slides. Make the keys on the console: Settings → Control Plane → Integrations.</div>
        <div class="integ-row"><span class="field-label">Console address</span>
          <input type="text" data-field="unifiHost" aria-label="UniFi console address" value=${form.unifiHost ?? ''} onInput=${set('unifiHost')} /></div>
        ${(form.unifiHost ?? '').trim() !== state.unifiHost && (state.unifiNetworkKey || state.unifiProtectKey)
          && html`<div class="field-hint">A new address clears the saved keys: add them again for the new console.</div>`}
        ${keyRow('unifiNetworkKey', 'UniFi Network API key')}
        ${keyRow('unifiProtectKey', 'UniFi Protect API key')}
        <div class="integ-actions">
          <button type="button" class="btn sm" onClick=${runTest} disabled=${testing}>${testing ? 'Testing…' : 'Test connection'}</button>
          ${test && html`<span class=${`integ-test ${test.network.ok ? 'ok' : 'bad'}`}>Network: ${test.network.text}</span>
            <span class=${`integ-test ${test.protect.ok ? 'ok' : 'bad'}`}>Protect: ${test.protect.text}</span>`}
        </div>
      </div>
      <div class="integ-group">
        <div class="setting-label">NASA</div>
        <div class="setting-sub">Optional for the picture of the day: a free key from api.nasa.gov. Without one, a shared demo key is used.</div>
        ${keyRow('nasaKey', 'NASA API key (optional)')}
      </div>
      ${error && html`<div class="field-error" role="alert">${error}</div>`}
      <div class="panel-actions"><span class="spacer"></span>
        <button type="submit" class="btn primary" disabled=${busy || !Object.keys(changes()).length}>${busy ? 'Saving…' : 'Save'}</button></div>
    </form>`}
  </section>`;
}
