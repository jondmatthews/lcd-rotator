import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Window } from 'happy-dom';

const LOADER = fs.readFileSync(path.join(import.meta.dirname, 'loader.js'), 'utf8').replaceAll('__SERVER_URL__', 'http://srv');
const windows: Window[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });

const GOOD = 'window.__rotatorBooted = true; window.__rotatorReady = true;';
const BOOTS_THEN_THROWS = "window.__rotatorBooted = true; throw new Error('render failed');";

function boot(code: string, cached?: { version: string; code: string }) {
  const win = new Window({ url: 'http://localhost/?readyWait=300&retry=600000', settings: { enableJavaScriptEvaluation: true } });
  windows.push(win);
  win.document.body.innerHTML = '<div id="app"></div><div id="fallback" hidden><div class="fb-time"></div><div class="fb-date"></div><div class="fb-msg"></div></div>';
  if (cached) win.localStorage.setItem('rotator.bundle', JSON.stringify(cached));
  (win as any).fetch = async (url: string) => {
    if (url.endsWith('/display/manifest.json')) return { ok: true, json: async () => ({ version: 'v2', url: '/display/display.js?v=v2' }) };
    if (url.includes('/display/display.js')) return { ok: true, text: async () => code };
    return { ok: false, status: 404 };
  };
  const s = win.document.createElement('script');
  s.textContent = LOADER;
  win.document.body.appendChild(s);
  (win as any).icueEvents.onICUEInitialized();
  return win;
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cachedVersion = (win: Window) => JSON.parse(win.localStorage.getItem('rotator.bundle') ?? 'null')?.version ?? null;

test('a bundle that boots and renders is cached as last known good', async () => {
  const win = boot(GOOD);
  await settle(500);
  assert.equal((win as any).__rotatorBoot.path, 'live');
  assert.equal(cachedVersion(win), 'v2');
});

test('a bundle that boots but throws before rendering does not replace the cache', async () => {
  const win = boot(BOOTS_THEN_THROWS, { version: 'v1', code: GOOD });
  await settle(500);
  assert.equal(cachedVersion(win), 'v1');
});

test('a bundle that never signals ready is not cached', async () => {
  const win = boot('window.__rotatorBooted = true;');
  await settle(500);
  assert.equal(cachedVersion(win), null);
});
