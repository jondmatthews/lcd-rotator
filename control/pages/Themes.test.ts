import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Themes } from './Themes.ts';
import { THEMES } from '../../shared/themes.ts';
import type { Api, State } from '../api.ts';
import type { Backgrounds, Prefs } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const SIGNAL_BG = { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 };
const PREFS: Prefs = { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'signal' };

async function mount(opts: { prefs?: Prefs; backgrounds?: Partial<Backgrounds>; themes?: unknown } = {}) {
  const win = new Window({ settings: { disableIframePageLoading: true } });
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[] = [];
  const state: State = {
    config: { version: 1, slidesVersion: 1, slides: [], prefs: opts.prefs ?? PREFS, sensorMap: {} as State['config']['sensorMap'],
      backgrounds: { instrument: null, signal: null, ...opts.backgrounds } as Backgrounds, playlists: [] },
    clients: [], current: null, displayVersion: null, youtube: true,
  };
  const fake = {
    getState: async () => state,
    patchPrefs: async (p: Partial<Prefs>) => { calls.push(p); return state.config; },
    putBackground: async (theme: string, file: Blob) => { calls.push(['put', theme, file]); return { config: state.config }; },
    patchBackground: async (theme: string, p: unknown) => { calls.push(['patch', theme, p]); return { config: state.config }; },
    deleteBackground: async (theme: string) => { calls.push(['delete', theme]); return { config: state.config }; },
  } as unknown as Api;
  roots.push(root);
  render(html`<${Themes} apiImpl=${fake} pollMs=${60_000} themes=${opts.themes} />`, root as any);
  // cards render at once; wait for the polled state (the Active badge comes from it)
  for (let i = 0; i < 100 && !root.querySelector('[data-theme-card] .theme-head .pill'); i++) await tick(10);
  await tick();
  const card = (id: string) => root.querySelector(`[data-theme-card="${id}"]`) as unknown as HTMLElement;
  const bgRow = (id: string) => root.querySelector(`[data-bg-theme="${id}"]`) as unknown as HTMLElement;
  // record refresh nudges sent to each card's preview
  const posted: [string, unknown][] = [];
  for (const f of root.querySelectorAll('[data-theme-card] iframe')) {
    const id = (f.closest('[data-theme-card]') as unknown as HTMLElement).dataset.themeCard!;
    Object.defineProperty(f, 'contentWindow', { value: { postMessage: (m: unknown) => posted.push([id, m]) } });
  }
  return { root, calls, card, bgRow, posted, win };
}

test('Themes: a card per theme with name, description and a live preview', async () => {
  const { card } = await mount();
  for (const t of THEMES) {
    const c = card(t.id);
    assert.ok(c, t.id);
    assert.ok(c.textContent!.includes(t.name) && c.textContent!.includes(t.description), t.id);
    const f = c.querySelector('iframe')!;
    assert.ok(f.getAttribute('src')!.endsWith(`/display/thumb.html?theme=${t.id}`));
    assert.ok(f.getAttribute('title'));
  }
});

test('Themes: the active theme is marked; another can be chosen', async () => {
  const { card, calls } = await mount();
  assert.match(card('signal').querySelector('.theme-head')!.textContent!, /Active/);
  assert.equal([...card('signal').querySelectorAll('button')].some((b) => b.textContent === 'Use this theme'), false);
  const use = [...card('instrument').querySelectorAll('button')].find((b) => b.textContent === 'Use this theme') as unknown as HTMLButtonElement;
  use.click();
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [{ theme: 'instrument' }]);
});

test('Themes: works for any number of themes', async () => {
  const more = [...THEMES, { id: 'aurora', name: 'Aurora', description: 'One more look.', layout: 'rings' }];
  const { root } = await mount({ themes: more });
  assert.equal(root.querySelectorAll('[data-theme-card]').length, more.length);
  assert.equal(root.querySelectorAll('[data-theme-card] iframe').length, more.length);
  assert.equal(root.querySelectorAll('[data-bg-theme]').length, more.length);
});

// ---- background controls on each card (moved from Settings) ----
test('Themes: a card with an image shows its thumbnail and both sliders; one without offers Upload', async () => {
  const { bgRow, root } = await mount({ backgrounds: { signal: SIGNAL_BG } });
  const img = bgRow('signal').querySelector('img') as unknown as HTMLImageElement;
  assert.ok(img.getAttribute('src')!.endsWith('/media/backgrounds/signal-aaaaaaaaaaaa.jpg'));
  const range = (name: string) => bgRow('signal').querySelector(`input[type=range][name="${name}"]`) as unknown as HTMLInputElement;
  assert.deepEqual([range('brightness').min, range('brightness').max, range('brightness').value], ['5', '40', '15']);
  assert.deepEqual([range('blur').min, range('blur').max, range('blur').value], ['0', '24', '6']);
  for (const r of [range('brightness'), range('blur')]) assert.ok(root.querySelector(`label[for="${r.id}"]`), 'each slider has a label');
  assert.ok(bgRow('instrument').querySelector('input[type=file]'));
  assert.equal(bgRow('instrument').querySelector('input[type=range]'), null);
});

test('Themes: releasing a slider saves it and refreshes that card\'s preview only', async () => {
  const { bgRow, calls, posted, win } = await mount({ backgrounds: { signal: SIGNAL_BG } });
  const r = bgRow('signal').querySelector('input[name="brightness"]') as unknown as HTMLInputElement;
  r.value = '25';
  r.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  assert.equal(calls.length, 0, 'dragging alone saves nothing');
  r.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  for (let i = 0; i < 50 && posted.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [['patch', 'signal', { brightness: 0.25 }]]);
  assert.deepEqual(posted, [['signal', { t: 'refresh' }]]);
});

test('Themes: choosing a file uploads it to that theme', async () => {
  const { bgRow, calls, win } = await mount();
  const input = bgRow('instrument').querySelector('input[type=file]') as unknown as HTMLInputElement;
  const file = new win.File(['x'], 'photo.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual((calls[0] as unknown[]).slice(0, 2), ['put', 'instrument']);
  assert.equal((calls[0] as unknown[])[2], file);
});

test('Themes: Remove asks in a styled dialog; Cancel keeps it, Confirm deletes', async () => {
  const { bgRow, root, calls } = await mount({ backgrounds: { signal: SIGNAL_BG } });
  const remove = () => [...bgRow('signal').querySelectorAll('button')].find((b) => b.textContent === 'Remove') as unknown as HTMLButtonElement;
  remove().click(); await tick();
  assert.ok(root.querySelector('[role="dialog"]'));
  (root.querySelector('[data-cancel]') as unknown as HTMLButtonElement).click(); await tick();
  assert.equal(root.querySelector('[role="dialog"]'), null);
  assert.equal(calls.length, 0);
  remove().click(); await tick();
  (root.querySelector('[data-confirm]') as unknown as HTMLButtonElement).click();
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [['delete', 'signal']]);
});

// ---- more themes: a preview runs only while its card is on screen ----
test('Themes: previews load only while their card is on screen (IntersectionObserver)', async () => {
  const observers: { cb: (e: { isIntersecting: boolean }[]) => void; el: unknown; gone: boolean }[] = [];
  class FakeIO {
    o: (typeof observers)[number];
    constructor(cb: (e: { isIntersecting: boolean }[]) => void) { this.o = { cb, el: null, gone: false }; observers.push(this.o); }
    observe(el: unknown) { this.o.el = el; }
    disconnect() { this.o.gone = true; }
  }
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
  try {
    const { root } = await mount();
    const frames = () => root.querySelectorAll('[data-theme-card] iframe').length;
    assert.equal(frames(), 0, 'nothing runs until a card is seen');
    const live = observers.filter((o) => !o.gone && o.el);
    assert.equal(live.length, THEMES.length);
    live[0]!.cb([{ isIntersecting: true }]);
    live[1]!.cb([{ isIntersecting: true }]);
    await tick();
    assert.equal(frames(), 2);
    live[0]!.cb([{ isIntersecting: false }]);
    await tick();
    assert.equal(frames(), 1, 'scrolled away: that preview stops');
  } finally {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  }
});

test('Themes: a fast scroll past a card ([in, out] in one callback) leaves its preview stopped', async () => {
  const observers: { cb: (e: { isIntersecting: boolean }[]) => void }[] = [];
  class FakeIO { constructor(cb: (e: { isIntersecting: boolean }[]) => void) { observers.push({ cb }); } observe() {} disconnect() {} }
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
  try {
    const { root } = await mount();
    observers[0]!.cb([{ isIntersecting: true }, { isIntersecting: false }]);
    await tick();
    assert.equal(root.querySelectorAll('[data-theme-card] iframe').length, 0);
  } finally {
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  }
});
