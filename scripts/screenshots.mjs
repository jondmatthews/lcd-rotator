// The README's pictures (docs/screenshots/): the real display and control page in headless Chrome, on a temporary
// server with made-up data. Never reads data/. Run via `npm run screenshots` (builds first).
// Only the radar slide uses the internet: public map tiles, and the radar of one stormy evening in 2024.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'docs/screenshots');
const chrome = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-shots-'));
const LCD = { width: 1256, height: 696 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- made-up data -------------------------------------------------------------
const PLACE = { name: 'New York, New York', lat: 40.7128, lon: -74.006 };
const NOW = Date.parse('2026-06-18T10:09:00-04:00');   // what the LCD's clock says
const HUB = 'iCUE LINK System Hub';
const CPU = 'AMD Ryzen 9 9900X';
const GPU = 'NVIDIA GeForce RTX 4070 Ti SUPER';
const SENSORS = [
  [CPU, 'Package', 'temperature', 'package', '°C', '58.00'],
  [CPU, 'Load', 'load', 'default', '%', '34.00'],
  [GPU, 'Temp #1', 'temperature', 'default', '°C', '63.00'],
  [GPU, 'Load', 'load', 'gpu-load', '%', '71.00'],
  [HUB, 'iCUE LINK TITAN II: Coolant Temp', 'temperature', 'default', '°C', '31.40'],
  [HUB, 'iCUE LINK TITAN II: Pump', 'pump', 'default', 'RPM', '2068.00'],
  [HUB, 'iCUE LINK RX360 II RGB: Fan', 'fan', 'default', 'RPM', '1204.00'],
  [HUB, 'iCUE LINK LX RGB #1: Fan', 'fan', 'default', 'RPM', '1159.00'],
  [HUB, 'iCUE LINK LX RGB #2: Fan', 'fan', 'default', 'RPM', '1140.00'],
  [HUB, 'iCUE LINK LX RGB #3: Fan', 'fan', 'default', 'RPM', '987.00'],
].map(([device, name, type, kind, units, value], i) => ({ id: `demo-${i}`, device, name, type, kind, units, value }));

/** n points ending now at `end`: a line that wanders by up to about `swing` (the same one every run). */
const wave = (n, stepMs, end, swing, k) => {
  let seed = k * 7919;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const raw = Array.from({ length: n }, (_, i) => 0.6 * Math.sin(i / k + k) + 0.3 * Math.sin(i / (k * 0.41)) + 0.16 * rand());
  return raw.map((v, i) => [NOW - (n - 1 - i) * stepMs, Math.max(0, end + (v - raw[n - 1]) * swing)]);
};
const down = wave(120, 5000, 386e6, 240e6, 9);
const up = wave(120, 5000, 48e6, 26e6, 13);
const hour = (h) => `${String(h).padStart(2, '0')}:00`;
const ANSWERS = {
  'clock-weather/weather': { tempNow: 76, code: 1, label: 'Mostly clear', glyph: '🌤', high: 84, low: 67, fetchedAt: NOW, stale: false },
  'weather-detail/detail': {
    now: { temp: 76, feels: 78, code: 1, label: 'Mostly clear', humidity: 54, wind: 7 },
    hours: [[11, 78, 1, 0], [12, 80, 2, 0], [13, 82, 2, 0], [14, 84, 2, 10], [15, 83, 80, 40], [16, 79, 95, 70], [17, 76, 61, 50], [18, 75, 3, 20], [19, 74, 2, 10], [20, 72, 1, 0], [21, 71, 0, 0], [22, 70, 0, 0]]
      .map(([h, temp, code, rain]) => ({ time: hour(h), temp, code, rain })),
    day: { high: 84, low: 67, uv: 7, sunrise: '05:24', sunset: '20:30' }, aqi: { value: 38, label: 'Good' },
  },
  'weather-forecast/daily': { days: [['18', 80, 84, 67, 70], ['19', 2, 79, 64, 10], ['20', 0, 82, 63, 0], ['21', 1, 88, 69, 0], ['22', 95, 86, 72, 60]]
    .map(([d, code, high, low, rain]) => ({ date: `2026-06-${d}`, code, high, low, rain })) },
  // A summer storm reaching New York, 2024-07-17 01:00 UTC.
  'weather-radar/frames': { frames: ['202407170100'] },
  'sensor-history/history': { now: NOW, minutes: 30, series: { cpuTemp: wave(180, 10_000, 58, 10, 11), gpuTemp: wave(180, 10_000, 63, 9, 17), coolant: wave(180, 10_000, 31.4, 1.5, 29) } },
  'unifi-network/status': {
    ok: true, error: null, wan: { down: down.at(-1)[1], up: up.at(-1)[1] }, history: down.map(([t, d], i) => [t, d, up[i][1]]), clients: 42,
    devices: { online: 7, total: 7 }, gateway: { name: 'Gateway', model: 'Gateway', uptimeSec: 19 * 86400 + 4 * 3600, cpu: 12, mem: 48 },
  },
};

const SLIDES = [
  ['clock-weather', 15], ['system-stats', 20], ['weather-forecast', 12], ['weather-radar', 20], ['cooling', 12],
  ['sensor-history', 15], ['weather-detail', 12], ['unifi-network', 12], ['ambient', 30],
];
const SETTINGS = { ambient: { style: 'flow', clock: 'center' }, 'weather-radar': { zoom: 'wider', loop: false } };
// slide → theme, for the one-slide pictures
const SHOTS = [
  ['clock-weather', 'instrument'], ['system-stats', 'signal'], ['weather-forecast', 'slate'], ['weather-radar', 'instrument'],
  ['cooling', 'blueprint'], ['sensor-history', 'graphite'], ['weather-detail', 'editorial'], ['unifi-network', 'instrument'], ['ambient', 'instrument'],
];
// The theme sheet: every theme but the default, which the first picture shows.
const THEMES = ['signal', 'graphite', 'mono', 'slate', 'daylight', 'blueprint', 'swiss', 'glass', 'editorial', 'synthwave', 'phosphor', 'watch'];

// --- in the page ----------------------------------------------------------------
/** Runs before the display: iCUE's sensor plugin, faked, and a clock that starts at NOW. */
function fakeIcue(sensors, start) {
  const RealDate = Date;
  const offset = start - RealDate.now();
  window.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  };
  const byId = (id) => sensors.find((s) => s.id === id);
  let answer = () => {};
  const reply = (f) => (req, id) => { const v = f(id); setTimeout(() => answer(req, v), 0); };
  window.iCUE = { isPreview: false, fpsLimit: 30 };
  window.plugins = { Sensorsdataprovider: {
    asyncResponse: { connect(cb) { answer = cb; } },
    sensorValueChanged: { connect() {} },
    getAllSensorIds: reply(() => sensors.map((s) => s.id)),
    getSensorName: reply((id) => byId(id).name), getSensorDeviceName: reply((id) => byId(id).device), getSensorType: reply((id) => byId(id).type),
    getSensorKind: reply((id) => byId(id).kind), getSensorUnits: reply((id) => byId(id).units), getSensorValue: reply((id) => byId(id).value),
  } };
  window.pluginSensorsdataprovider_initialized = true;
}

/** Answer the slides' data requests ourselves; everything else goes to the server. */
async function withDemoData(page) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const m = /^\/api\/slides\/([a-z-]+\/[a-z]+)$/.exec(new URL(req.url()).pathname);
    const body = m && ANSWERS[m[1]];
    if (body) void req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    else void req.continue();
  });
}

// --- the server -------------------------------------------------------------------
const port = await new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server/main.ts'], {
  // Weather is answered above; a made-up address makes sure nothing asks Open-Meteo.
  cwd: root, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, OPEN_METEO_URL: 'http://127.0.0.1:9', YOUTUBE: '0' }, stdio: ['ignore', 'ignore', 'inherit'],
});
const api = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${p} -> ${r.status} ${await r.text()}`);
  return r.json();
};
let browser;
try {
  for (let i = 0; i < 50 && !(await fetch(`${base}/api/state`).catch(() => null))?.ok; i++) await sleep(100);
  const types = await api('GET', '/api/slide-types');
  const slides = SLIDES.map(([type, durationSec]) => ({
    id: type, type, enabled: true, durationSec,
    settings: { ...Object.fromEntries((types.find((t) => t.type === type).settings ?? []).map((f) => [f.key, f.default])), ...SETTINGS[type] },
  }));
  await api('PUT', '/api/slides', { version: (await api('GET', '/api/state')).config.slidesVersion, slides });
  await api('PATCH', '/api/prefs', { location: PLACE, weatherUnits: 'F', sensorUnits: 'C', clock24h: false });

  fs.mkdirSync(outDir, { recursive: true });
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, env: { ...process.env, TZ: 'America/New_York' } });

  // A background picture for the Glass theme: soft lights, drawn here.
  const art = await browser.newPage();
  await art.setViewport(LCD);
  await art.setContent(`<body style="margin:0;height:100vh;background:radial-gradient(circle at 20% 25%,#ff7a59 0,transparent 45%),radial-gradient(circle at 80% 20%,#7a5cff 0,transparent 50%),radial-gradient(circle at 60% 90%,#00c2a8 0,transparent 55%),#1b1033">`);
  const png = await art.screenshot();
  await art.close();
  const put = await fetch(`${base}/api/backgrounds/glass`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: png });
  if (!put.ok) throw new Error(`glass background -> ${put.status} ${await put.text()}`);
  await api('PATCH', '/api/backgrounds/glass', { brightness: 0.4, blur: 6 });

  // The LCD.
  const lcd = await browser.newPage();
  await lcd.setViewport({ width: LCD.width + 80, height: LCD.height + 80 });
  await lcd.evaluateOnNewDocument(fakeIcue, SENSORS, NOW);
  await withDemoData(lcd);
  await lcd.goto(`${base}/display/dev.html`);
  for (let i = 0; i < 50 && !(await api('GET', '/api/sensors')).map.cpuTemp; i++) await sleep(100);
  await api('POST', '/api/commands', { name: 'pause' });
  const snap = async (slide, theme) => {
    await api('PATCH', '/api/prefs', { theme });
    await api('POST', '/api/commands', { name: 'goto', slideId: slide });
    await lcd.waitForFunction((id) => document.querySelector('#app .slide.active')?.dataset.slideId === id, {}, slide);
    if (slide === 'weather-radar') await lcd.waitForFunction(() => { const i = [...document.querySelectorAll('.slide.active .wr img')]; return i.length > 0 && i.every((x) => x.complete); }, { timeout: 60_000 });
    await sleep(slide === 'ambient' ? 4000 : 1800);   // the crossfade, then the data
    return (await lcd.$('#app')).screenshot({ type: 'png' });
  };
  for (const [slide, theme] of SHOTS) {
    fs.writeFileSync(path.join(outDir, `slide-${slide}.png`), await snap(slide, theme));
    console.log(`  slide-${slide}.png`);
  }

  // Every theme on one sheet.
  const tiles = [];
  for (const t of THEMES) {
    const shot = Buffer.from(await snap(THEMES.indexOf(t) % 2 ? 'clock-weather' : 'system-stats', t)).toString('base64');
    tiles.push(`<figure><img src="data:image/png;base64,${shot}"><figcaption>${t === 'watch' ? 'Digital watch' : t[0].toUpperCase() + t.slice(1)}</figcaption></figure>`);
  }
  const sheet = await browser.newPage();
  await sheet.setViewport({ width: 1440, height: 900 });
  await sheet.setContent(`<style>body{margin:0;padding:28px;background:#0d1117;display:grid;grid-template-columns:repeat(3,1fr);gap:24px;font:500 17px -apple-system,sans-serif;color:#c9d1d9}
    figure{margin:0}img{width:100%;display:block;border-radius:10px;box-shadow:0 0 0 1px #30363d}figcaption{padding-top:8px;text-align:center}</style>${tiles.join('')}`);
  await sheet.screenshot({ path: path.join(outDir, 'themes.png'), fullPage: true });
  await sheet.close();
  console.log('  themes.png');

  // The control page (its previews are the display itself, so they get the demo data too).
  await snap('system-stats', 'instrument');
  ANSWERS['clock-weather/weather'].fetchedAt = Date.now();   // these previews run on the real clock
  const control = await browser.newPage();
  await withDemoData(control);
  for (const [name, hash, w, h] of [['now', 'now', 1180, 820], ['slides', 'slides', 1180, 900], ['themes', 'themes', 1180, 900], ['phone', 'now', 390, 844]]) {
    await control.setViewport({ width: w, height: h, deviceScaleFactor: w < 500 ? 2 : 1 });
    await api('POST', '/api/commands', { name: 'goto', slideId: 'system-stats' });
    await api('POST', '/api/commands', { name: 'resume' });
    await control.goto(`${base}/control/#/${hash}`);
    await control.reload();
    await sleep(5000);   // previews load their own copy of the display
    await control.screenshot({ path: path.join(outDir, `control-${name}.png`) });
    console.log(`  control-${name}.png`);
  }
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
  fs.rmSync(dataDir, { recursive: true, force: true });
}
