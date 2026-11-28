import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { IntegrationsCard } from './Integrations.ts';
import type { Api, Integrations } from './api.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, n = 80) => { for (let i = 0; i < n && !f(); i++) await tick(10); };

async function mount(start: Integrations) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  roots.push(root);
  let state = start;
  const puts: unknown[] = [];
  const api = {
    getIntegrations: async () => state,
    putIntegrations: async (p: Record<string, string | null>) => {
      puts.push(p);
      state = { ...state, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === 'unifiHost' ? v : v === null ? null : String(v).slice(-4)])) } as Integrations;
      return state;
    },
    testUnifi: async () => ({ network: { ok: true, text: '23 clients connected' }, protect: { ok: false, text: 'UniFi refused the Protect key' } }),
  } as unknown as Api;
  render(html`<${IntegrationsCard} api=${api} />`, root as any);
  await until(() => !!root.querySelector('input[data-field="unifiHost"]'));
  const q = (sel: string) => root.querySelector(sel) as unknown as HTMLInputElement;
  const btn = (re: RegExp) => [...root.querySelectorAll('button')].find((b) => re.test(b.textContent ?? '')) as unknown as HTMLButtonElement;
  const set = (sel: string, v: string) => { const el = q(sel); el.value = v; el.dispatchEvent(new (globalThis as any).Event('input', { bubbles: true })); };
  return { root, q, btn, set, puts };
}
const EMPTY: Integrations = { unifiHost: '192.168.0.1', unifiNetworkKey: null, unifiProtectKey: null, nasaKey: null };

test('shows the UniFi address and saved keys only by their last 4 characters', async () => {
  const m = await mount({ ...EMPTY, unifiNetworkKey: 'abcd' });
  assert.equal(m.q('input[data-field="unifiHost"]').value, '192.168.0.1');
  assert.match(m.root.textContent!, /Network key saved \(…abcd\)/);
  assert.equal(m.q('input[data-field="unifiProtectKey"]').type, 'password');
});

test('saving sends only what was typed; keys are not left on the page', async () => {
  const m = await mount(EMPTY);
  m.set('input[data-field="unifiProtectKey"]', 'protect-key-0123456789');
  await tick();
  m.btn(/^Save/).click();
  await until(() => m.puts.length > 0);
  assert.deepEqual(m.puts[0], { unifiProtectKey: 'protect-key-0123456789' });
  await until(() => /Protect key saved \(…6789\)/.test(m.root.textContent!));
  assert.ok(!m.root.innerHTML.includes('protect-key-0123456789'));
});

test('Test connection shows a line per app', async () => {
  const m = await mount({ ...EMPTY, unifiNetworkKey: 'abcd', unifiProtectKey: 'efgh' });
  m.btn(/Test connection/).click();
  await until(() => /23 clients connected/.test(m.root.textContent!));
  assert.match(m.root.textContent!, /UniFi refused the Protect key/);
});

test('a saved key can be removed', async () => {
  const m = await mount({ ...EMPTY, nasaKey: 'wxyz' });
  m.btn(/Remove NASA key/).click();
  await until(() => m.puts.length > 0);
  assert.deepEqual(m.puts[0], { nasaKey: null });
});
