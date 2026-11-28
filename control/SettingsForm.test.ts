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

// --- Plan 5: checkbox lists, options from the slide's server, photo albums -----------------------
test('multi: a checkbox per option; the value is the list of ticked ones', async () => {
  const fields: SettingField[] = [{ key: 'cams', label: 'Cameras', kind: 'multi', default: [], options: [{ value: 'a', label: 'Front' }, { value: 'b', label: 'Back' }] }];
  const { root, changes, fire } = mount(fields, { cams: ['b'] });
  const boxes = [...root.querySelectorAll('input[data-multi="cams"]')] as unknown as HTMLInputElement[];
  assert.deepEqual(boxes.map((b) => [b.value, b.checked]), [['a', false], ['b', true]]);
  boxes[0]!.checked = true;
  fire(boxes[0], 'change');
  await tick();
  assert.deepEqual(changes.at(-1), { cams: ['a', 'b'] });
});

test('options can come from the slide\'s server part (select and multi)', async () => {
  const fields: SettingField[] = [
    { key: 'cam', label: 'Camera', kind: 'select', default: '', source: '/cameras' },
    { key: 'cams', label: 'Cameras', kind: 'multi', default: [], source: '/cameras' },
  ];
  const asked: string[] = [];
  const { root } = mount(fields, { cam: 'b' }, { loadOptions: async (src: string) => { asked.push(src); return [{ value: 'a', label: 'Front door' }, { value: 'b', label: 'Garage' }]; } });
  for (let i = 0; i < 30 && !root.querySelector('input[data-multi="cams"]'); i++) await tick(10);
  const sel = root.querySelector('select[data-key="cam"]') as unknown as HTMLSelectElement;
  assert.deepEqual([...sel.querySelectorAll('option')].map((o) => o.textContent), ['Choose…', 'Front door', 'Garage']);
  assert.equal(sel.value, 'b');
  assert.equal(root.querySelectorAll('input[data-multi="cams"]').length, 2);
  assert.ok(asked.length >= 1 && asked.every((x) => x === '/cameras'));
});

test('multi from sensors: only the sensors in those units', () => {
  const fields: SettingField[] = [{ key: 'hide', label: 'Hide', kind: 'multi', default: [], source: 'sensors:rpm' }];
  const { root } = mount(fields, {}, { sensorOptions: [{ id: 'f1', label: 'Fan 1', units: 'rpm' }, { id: 't1', label: 'Temp', units: '°C' }] });
  assert.deepEqual([...root.querySelectorAll('input[data-multi="hide"]')].map((b) => (b as unknown as HTMLInputElement).value), ['f1']);
});

test('photos: the album field is drawn by the page (it needs the slide)', () => {
  const fields: SettingField[] = [{ key: 'album', label: 'Photos', kind: 'photos', default: null }];
  const { root } = mount(fields, {}, { renderPhotos: () => html`<div data-testid="album">album here</div>` });
  assert.equal(root.querySelector('[data-testid="album"]')?.textContent, 'album here');
});

test('options that fail to load say why; a loaded select starts with a "choose" placeholder', async () => {
  const fields: SettingField[] = [
    { key: 'cam', label: 'Camera', kind: 'select', default: '', source: '/cameras' },
    { key: 'cams', label: 'Cameras', kind: 'multi', default: [], source: '/bad' },
  ];
  const { root } = mount(fields, {}, { loadOptions: async (src: string) => { if (src === '/bad') throw new Error('Add a UniFi Protect key in Settings'); return [{ value: 'a', label: 'Front' }]; } });
  for (let i = 0; i < 30 && !/Protect key/.test(root.textContent ?? ''); i++) await tick(10);
  assert.match(root.textContent!, /Add a UniFi Protect key in Settings/);
  const sel = root.querySelector('select[data-key="cam"]') as unknown as HTMLSelectElement;
  assert.deepEqual([...sel.querySelectorAll('option')].map((o) => o.textContent), ['Choose…', 'Front']);
});
