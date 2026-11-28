import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { SettingsForm } from './SettingsForm.ts';
import type { SettingField } from '../display/slide-api.ts';

const windows: Window[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function mount(fields: SettingField[], value: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const changes: Record<string, unknown>[] = [];
  render(html`<${SettingsForm} fields=${fields} value=${value} onChange=${(v: Record<string, unknown>) => changes.push(v)} ...${extra} />`, root as any);
  const fire = (el: unknown, type: string) => (el as any).dispatchEvent(new win.Event(type, { bubbles: true }));
  return { win, root, changes, fire };
}

const ALL: SettingField[] = [
  { key: 'title', label: 'Title', kind: 'text', default: '' },
  { key: 'fps', label: 'Frame rate', kind: 'number', default: 30, min: 5, max: 60 },
  { key: 'show', label: 'Show it', kind: 'boolean', default: true },
  { key: 'mode', label: 'Mode', kind: 'select', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  { key: 'hold', label: 'Hold', kind: 'duration', default: 10 },
  { key: 'temp', label: 'Sensor', kind: 'sensor', default: null },
  { key: 'list', label: 'Playlist', kind: 'playlist', default: null },
];

test('renders a control for each kind', () => {
  const { root } = mount(ALL, { title: 'x', fps: 30, show: true, mode: 'b', hold: 10, temp: null, list: null },
    { sensorOptions: [{ id: 's1', label: 'Coolant' }] });
  const q = (k: string) => root.querySelector(`[data-key="${k}"]`) as unknown as HTMLInputElement & HTMLSelectElement;
  assert.equal(q('title').type, 'text');
  assert.equal(q('title').value, 'x');
  assert.equal(q('fps').type, 'number');
  assert.equal(q('fps').min, '5');
  assert.equal(q('fps').max, '60');
  assert.equal(q('show').type, 'checkbox');
  assert.equal(q('show').checked, true);
  assert.equal(q('mode').tagName, 'SELECT');
  assert.equal(q('mode').value, 'b');
  assert.equal(q('hold').type, 'number');
  assert.match(root.textContent ?? '', /seconds/);
  assert.ok([...q('temp').querySelectorAll('option')].some((o) => o.textContent === 'Coolant'));
  assert.equal(q('list').tagName, 'SELECT');
  assert.equal(q('list').disabled, false);
  assert.deepEqual([...q('list').querySelectorAll('option')].map((o) => [o.getAttribute('value'), o.textContent]), [['main', 'Main playlist']]);
});

test('reports changes with the whole updated value', async () => {
  const { root, changes, fire } = mount(ALL.slice(0, 4), { title: 'x', fps: 30, show: true, mode: 'a' });
  const q = (k: string) => root.querySelector(`[data-key="${k}"]`) as unknown as HTMLInputElement & HTMLSelectElement;
  q('title').value = 'hello'; fire(q('title'), 'input');
  q('fps').value = '45'; fire(q('fps'), 'input');
  q('show').checked = false; fire(q('show'), 'change');
  q('mode').value = 'b'; fire(q('mode'), 'change');
  await tick();
  assert.deepEqual(changes[0], { title: 'hello', fps: 30, show: true, mode: 'a' });
  assert.equal(changes[1]!.fps, 45);
  assert.equal(changes[2]!.show, false);
  assert.equal(changes[3]!.mode, 'b');
});

test('location field searches and stores {name, lat, lon}', async () => {
  const geocode = async (q: string) => (q.length >= 2 ? [{ name: 'Ann Arbor', admin1: 'Michigan', country: 'United States', lat: 42.27, lon: -83.74 }] : []);
  const { root, changes, fire } = mount([{ key: 'location', label: 'Weather location', kind: 'location', default: null }], { location: null }, { geocode });
  const box = root.querySelector('[data-key="location"]') as unknown as HTMLInputElement;
  box.value = 'Ann'; fire(box, 'input');
  await tick(400);
  const hit = root.querySelector('[data-place]') as unknown as HTMLButtonElement;
  assert.ok(hit, 'a result is shown');
  assert.match(hit.textContent ?? '', /Ann Arbor, Michigan/);
  hit.click();
  await tick();
  assert.deepEqual(changes.at(-1), { location: { name: 'Ann Arbor, Michigan', lat: 42.27, lon: -83.74 } });
});

test('the playlist setting lists every playlist', async () => {
  const { Window } = await import('happy-dom');
  const { html } = await import('htm/preact');
  const { render } = await import('preact');
  const { SettingsForm } = await import('./SettingsForm.ts');
  const win = new Window();
  Object.assign(globalThis, { document: win.document, window: win });
  const root = win.document.createElement('div');
  render(html`<${SettingsForm} fields=${[{ key: 'playlist', label: 'Playlist', kind: 'playlist', default: 'main' }]} value=${{ playlist: 'p1' }}
    onChange=${() => {}} playlistOptions=${[{ id: 'main', name: 'Main' }, { id: 'p1', name: 'Game day' }]} />`, root as any);
  const sel = root.querySelector('select[data-key="playlist"]') as unknown as HTMLSelectElement;
  assert.deepEqual([...sel.querySelectorAll('option')].map((o) => [o.getAttribute('value'), o.textContent]), [['main', 'Main'], ['p1', 'Game day']]);
  assert.equal(sel.value, 'p1');
  render(null, root as any);
  await win.happyDOM.close();
});

test('a field with `when` is hidden while that switch is off', () => {
  const fields: SettingField[] = [
    { key: 'overlay', label: 'Show it', kind: 'boolean', default: false },
    { key: 'role', label: 'Which', kind: 'select', default: 'a', when: 'overlay', options: [{ value: 'a', label: 'A' }] },
  ];
  assert.equal(!!mount(fields, { overlay: false }).root.querySelector('[data-key="role"]'), false);
  assert.equal(!!mount(fields, { overlay: true }).root.querySelector('[data-key="role"]'), true);
});
