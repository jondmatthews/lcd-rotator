// End-to-end smoke test: the packaged widget page in headless Chrome against a real server.
// Run via `npm run smoke` (builds the display and packages the widget first).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '..');
const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-smoke-'));
const bundlePath = path.join(root, 'dist/display/display.js');
const widgetPage = path.join(root, 'dist/widget-src/index.html');
const TIMEOUT = 15_000;

// A fake Open-Meteo so the weather row can be tested without the internet.
const fakeMeteo = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ current: { temperature_2m: 71.6, weather_code: 2 }, daily: { temperature_2m_max: [75.2], temperature_2m_min: [59.9] } }));
});
await new Promise((r) => fakeMeteo.listen(0, '127.0.0.1', r));
const meteoUrl = `http://127.0.0.1:${fakeMeteo.address().port}`;

const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const base = `http://127.0.0.1:${port}`;
const pageUrl = `${pathToFileURL(widgetPage).href}?server=${encodeURIComponent(base)}&retry=2000`;

let server = null;
function startServer() {
  server = spawn(process.execPath, ['server/main.ts'], {
    cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, OPEN_METEO_URL: meteoUrl }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { if (process.env.SMOKE_VERBOSE) process.stdout.write(`[server] ${d}`); });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  return waitFor('server up', async () => (await fetch(`${base}/api/state`).catch(() => null))?.ok);
}
async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise((r) => { s.once('exit', r); s.kill('SIGTERM'); });
}

async function waitFor(what, fn, ms = TIMEOUT) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out: ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
const api = async (method, p, body) => {
  const r = await fetch(base + p, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status}`);
  return r.json();
};

let step = 'setup';
const pass = (name) => console.log(`  ok  ${name}`);
const originalBundle = fs.readFileSync(bundlePath, 'utf8');
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1256, height: 696 });
  const activeSlide = () => page.evaluate(() => document.querySelector('#app .slide.active')?.dataset.slideId ?? null);
  const bootPath = () => page.evaluate(() => window.__rotatorBoot?.path ?? null);
  const fallbackVisible = () => page.evaluate(() => { const f = document.getElementById('fallback'); return !!f && !f.hidden; });

  step = '1 live boot';
  await startServer();
  await page.goto(pageUrl);
  await waitFor('bootPath live', async () => (await bootPath()) === 'live');
  await waitFor('browser client registered live', async () => (await api('GET', '/api/state')).clients.some((c) => c.role === 'browser' && c.bootPath === 'live'));
  await waitFor('clock visible', async () => (await activeSlide()) === 'clock-1');
  pass(step);

  step = '2 command';
  const { config } = await api('GET', '/api/state');
  await api('PUT', '/api/slides', { version: config.slidesVersion, slides: config.slides.map((s) => ({ ...s, enabled: true, durationSec: 3 })) });
  await api('POST', '/api/commands', { name: 'goto', slideId: 'clock-1' });
  await api('POST', '/api/commands', { name: 'next' });
  await waitFor('current is test-card-1', async () => (await api('GET', '/api/state')).current?.slideId === 'test-card-1');
  pass(step);

  step = '3 logs';
  // Throw from an inline script, like the display bundle runs. Errors from puppeteer's own
  // evaluate() script are sanitized to "Script error." on a file:// page.
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = "setTimeout(function () { throw new Error('smoke-boom'); });";
    document.body.appendChild(s);
  });
  await waitFor('smoke-boom in logs', async () => (await api('GET', '/api/logs')).some((l) => l.msg.includes('smoke-boom')));
  pass(step);

  step = '9 control page pause';
  const control = await browser.newPage();
  await control.setViewport({ width: 390, height: 844 });
  await control.goto(`${base}/control/#/now`);
  await control.waitForSelector('[data-testid="pause"]', { timeout: TIMEOUT });
  await control.click('[data-testid="pause"]');
  await waitFor('current paused', async () => (await api('GET', '/api/state')).current?.paused === true);
  pass(step);

  step = '10 system stats from the Slides page';
  await control.goto(`${base}/control/#/slides`);
  await control.waitForSelector('select[aria-label="Slide type"] option[value="system-stats"]', { timeout: TIMEOUT });
  await control.select('select[aria-label="Slide type"]', 'system-stats');
  await new Promise((r) => setTimeout(r, 100));   // let the page re-render with the new choice
  await control.click('[data-testid="add"]');
  await control.waitForSelector('[data-slide="system-stats-1"]', { timeout: TIMEOUT }).catch(async (e) => {
    const ids = await control.evaluate(() => [...document.querySelectorAll('[data-slide]')].map((n) => n.getAttribute('data-slide')));
    throw new Error(`${e.message}; slides on page: ${ids.join(', ')}`);
  });
  await control.waitForSelector('[data-testid="save"]:not([disabled])', { timeout: TIMEOUT });
  await control.click('[data-testid="save"]');
  await waitFor('system-stats saved', async () => (await api('GET', '/api/state')).config.slides.some((s) => s.type === 'system-stats'));
  await waitFor('sensor roles defaulted from the mock catalog', async () => (await api('GET', '/api/state')).config.sensorMap.coolant !== null);
  await api('POST', '/api/commands', { name: 'goto', slideId: 'system-stats-1' });
  await waitFor('coolant reading on the LCD', async () => /^\d+°$/.test(await page.evaluate(() =>
    document.querySelector('.slide.active[data-slide-type="system-stats"] [data-role="coolant"] .ss-value')?.textContent ?? '')));
  pass(step);

  step = '11 weather row';
  const st = await api('GET', '/api/state');
  await api('PUT', '/api/slides', { version: st.config.slidesVersion, slides: st.config.slides.map((s) =>
    s.id === 'clock-1' ? { ...s, settings: { ...s.settings, location: { name: 'Ann Arbor, Michigan', lat: 42.27, lon: -83.74 } } } : s) });
  await api('POST', '/api/commands', { name: 'goto', slideId: 'clock-1' });
  await waitFor('weather row shows a temperature', async () => /72°/.test(await page.evaluate(() =>
    document.querySelector('.slide.active[data-slide-type="clock-weather"] .cw-weather:not([hidden])')?.textContent ?? '')));
  await api('POST', '/api/commands', { name: 'resume' });
  await control.close();
  pass(step);

  step = '4 server down keeps rotating';
  await stopServer();
  const before = await activeSlide();
  await waitFor('slide changes with server down', async () => { const now = await activeSlide(); return now && now !== before; }, 10_000);
  pass(step);

  step = '5 cached boot';
  await page.reload();
  await waitFor('bootPath cached', async () => (await bootPath()) === 'cached');
  await waitFor('a slide is visible', async () => (await activeSlide()) !== null);
  pass(step);

  step = '6 fallback';
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await waitFor('fallback visible', fallbackVisible);
  pass(step);

  step = '7 recovery';
  await startServer();
  await waitFor('fallback hidden and live', async () => !(await fallbackVisible()) && (await bootPath()) === 'live', 10_000);
  pass(step);

  step = '8 reload on new bundle';
  await waitFor('connected', async () => (await api('GET', '/api/state')).clients.length > 0);
  await page.evaluate(() => { window.__smokeMarker = 1; });
  fs.appendFileSync(bundlePath, '\n// smoke touch\n');
  await waitFor('page reloaded', async () => (await page.evaluate(() => window.__smokeMarker)) === undefined);
  await waitFor('live again and reconnected', async () => (await bootPath()) === 'live' && (await api('GET', '/api/state')).clients.length > 0);
  pass(step);

  console.log('SMOKE PASS');
} catch (e) {
  console.error(`SMOKE FAIL at step "${step}": ${e.message}`);
  process.exitCode = 1;
} finally {
  fs.writeFileSync(bundlePath, originalBundle);
  await browser.close();
  await stopServer();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fakeMeteo.close();
}
