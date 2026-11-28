// Display entry point. Runs inside the widget page (or /display/dev.html) and wires
// the connection, rotation, stage and sensors together.
import css from './main.css';
import dseg7 from './fonts/DSEG7Classic-Bold.woff2';   // the Digital watch theme's numerals (SIL OFL, see fonts/)
import { Rotation, type Scheduler } from './rotation.ts';
import { Connection } from './connection.ts';
import { loadCachedConfig, saveCachedConfig } from './config-cache.ts';
import { captureGlobalErrors, createLogger } from './log.ts';
import { collectChanged, mockSensorSource, pluginSensorSource, serverSensorSource, waitForSensorPlugin, type SensorSource } from './sensors.ts';
import { Stage } from './stage.ts';
import { shouldReload } from './reload-policy.ts';
import { createMemoryWatch } from './memory-watch.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';
import { registry } from './slides.generated.ts';
import type { SlideContext } from './slide-api.ts';
import { normalizeBackgrounds, normalizePlaylists, normalizePrefs } from '../shared/protocol.ts';
import { createMedia, findVideoSlide, playlistSetting } from './media.ts';
import { applyTheme } from './theme.ts';
import { createBackground, preloadImage } from './background.ts';
import { createThumbSensors, readThumbFlag, thumbConfig, THUMB_CONFIG_EVERY_MS } from './thumb.ts';
import type { BootPath, ClientMessage, Command, DisplayConfig, Playlist, Role, SensorInfo, SensorMap, SlideInstance } from '../shared/protocol.ts';

interface BootInfo { path: BootPath; serverUrl: string; loaderVersion: string; version?: string }
declare global {
  interface Window {
    __rotatorBooted?: boolean;
    __rotatorReady?: boolean;
    __rotatorBoot?: BootInfo;
    __rotator?: unknown;
  }
  // Injected by iCUE in the widget page.
  // eslint-disable-next-line no-var
  var iCUE: { isPreview?: boolean; fpsLimit?: number } | undefined;
  // eslint-disable-next-line no-var
  var device: { deviceId?: string } | undefined;
}

window.__rotatorBooted = true;   // the loader checks this right after running us

const STATUS_EVERY_MS = 10_000;
const MEMORY_EVERY_MS = 60_000;
const SENSOR_NOTIFY_MS = 1000;
const SENSOR_VALUES_EVERY_MS = 5000;   // live readings for the control page's Sensors view
const EMPTY: DisplayConfig = { version: 0, slidesVersion: 0, slides: [], prefs: normalizePrefs(undefined), sensorMap: emptySensorMap(), backgrounds: normalizeBackgrounds(undefined), playlists: [] };

const boot: BootInfo = window.__rotatorBoot ?? { path: 'dev', serverUrl: location.origin, loaderVersion: 'none' };
// A theme card's preview on the control page: never connects as a display, logs to the server or caches.
const thumb = readThumbFlag(window as { __rotatorThumb?: unknown });
const role: Role = typeof iCUE === 'undefined' ? 'browser' : iCUE.isPreview === true ? 'preview' : 'device';
const sched: Scheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h as number),
};

const style = document.createElement('style');
style.textContent = `${css}\n@font-face { font-family: "DSEG7 Classic"; src: url(${dseg7}) format("woff2"); font-weight: 400 900; size-adjust: 72%; }`;   /* 7-segment digits run wide */
document.head.appendChild(style);
let root = document.getElementById('app');
if (!root) { root = document.createElement('div'); root.id = 'app'; document.body.appendChild(root); }
applyTheme(root, undefined);   // the default look until the first config arrives

// --- connection + logging ---------------------------------------------------
let connection: Connection | undefined;   // none in preview mode
const send = thumb
  ? (_m: ClientMessage) => { /* preview: nothing goes to the server (the logger already writes to the console) */ }
  : (m: ClientMessage) => connection?.send(m);
const log = createLogger(send, () => Date.now());
const background = createBackground(root, { serverUrl: boot.serverUrl, preload: preloadImage, log });   // under every slide
captureGlobalErrors(window, log);

// --- media (video playlists) --------------------------------------------------
// The "next video" cursor is shared by every video slide and kept across reloads (not in preview mode).
const media = createMedia({ serverUrl: boot.serverUrl, storage: thumb ? null : localStorage, onPlaying: () => sendStatus() });
let configSlides: SlideInstance[] = [];
let configPlaylists: Playlist[] = [];
const playlistOf = (s: SlideInstance): string => media.resolve(playlistSetting(s));

// --- sensors ----------------------------------------------------------------
let sensors: SensorSource | null = null;
let sensorInfo = new Map<string, SensorInfo>();
const lastSentValues = new Map<string, string>();
let sensorMap: SensorMap = emptySensorMap();
const sensorListeners = new Set<() => void>();
let sensorNotifyTimer: number | undefined;
function onSensorChange(): void {
  if (sensorNotifyTimer !== undefined) return;   // at most one notification per second
  sensorNotifyTimer = window.setTimeout(() => {
    sensorNotifyTimer = undefined;
    for (const cb of sensorListeners) cb();
  }, SENSOR_NOTIFY_MS);
}

// --- stage + rotation --------------------------------------------------------
let reportedFps: number | null = null;
function setFps(n: number): void {
  if (typeof iCUE === 'undefined') return;
  try {
    iCUE.fpsLimit = n;
    reportedFps = typeof iCUE.fpsLimit === 'number' ? iCUE.fpsLimit : null;
  } catch (err) {
    log.warn('could not set iCUE.fpsLimit', err);
  }
}

let rotation: Rotation;
function makeContext(inst: SlideInstance, prefs: DisplayConfig['prefs']): SlideContext {
  return {
    slideId: inst.id,
    settings: inst.settings,
    prefs,
    sensors: {
      value: (id) => sensors?.value(id) ?? null,
      onChange: (cb) => { sensorListeners.add(cb); return () => { sensorListeners.delete(cb); }; },
    },
    sensor: (r) => {
      const id = sensorMap[r];
      const info = id ? sensorInfo.get(id) : undefined;
      if (!id || !info) return null;
      return { value: sensors?.value(id) ?? info.value ?? null, units: info.units, name: info.name };
    },
    sensorList: () => [...sensorInfo.values()].map((x) => ({ ...x, value: sensors?.value(x.id) ?? x.value })),
    api: (path, init) => fetch(`${boot.serverUrl}/api/slides/${inst.type}${path}`, init),
    apiUrl: (path) => `${boot.serverUrl}/api/slides/${inst.type}${path}`,
    durationSec: () => configSlides.find((s) => s.id === inst.id)?.durationSec ?? inst.durationSec,
    done: () => rotation.done(inst.id),
    log,
    now: () => Date.now(),
    media,
    thumb: thumb !== null,
    isPaused: () => rotation.paused,
  };
}
const stage = new Stage({ root, registry, makeContext, setFps, log });

function sendStatus(): void {
  send({ t: 'status', slideId: rotation.current, paused: rotation.paused, fpsLimit: reportedFps, videoId: media.nowPlaying(), video: media.videoStatus() });
}

let skipTimer: number | undefined;
const memoryWatch = createMemoryWatch({ storage: localStorage, now: () => Date.now(), log });   // checked by startDisplay only
rotation = new Rotation(sched, (id) => {
  window.clearTimeout(skipTimer);
  if (memoryWatch.reloadDue()) { log.warn('reloading: memory too high'); location.reload(); return; }   // between slides
  if (stage.show(id)) {
    window.__rotatorReady = true;   // the loader caches this bundle as last-known-good only after this
  } else if (!stage.allFailed()) {
    // The stage logged it and kept something on screen; move on (never a tight loop).
    skipTimer = window.setTimeout(() => rotation.next(), 1000);
  } else {
    window.__rotatorReady = true;   // the "nothing" card is showing; stop retrying until the next config
  }
  sendStatus();
});

let started = false;
function applyConfig(raw: DisplayConfig): void {
  const config = { ...raw, prefs: normalizePrefs(raw.prefs) };   // a cached config may have the old single units
  applyTheme(root!, config.prefs.theme);
  background.apply(normalizeBackgrounds(raw.backgrounds)[config.prefs.theme]);   // a cached config may have none
  sensorMap = { ...emptySensorMap(), ...(config.sensorMap ?? {}) };   // a config cached by Plan 1 has no sensorMap
  configPlaylists = normalizePlaylists(raw.playlists);
  media.setPlaylists(configPlaylists);   // before the slides update; a cached config may have none
  configSlides = config.slides;
  const enabled = config.slides.filter((s) => s.enabled);
  stage.sync(enabled, config.prefs);
  rotation.setSlides(enabled.map((s) => ({ id: s.id, durationMs: s.durationSec * 1000, selfTimed: stage.selfTimed(s.id) })));
  if (!started) { started = true; rotation.start(); }
  sendStatus();
}

function runCommand(c: Command): void {
  switch (c.name) {
    case 'pause': rotation.pause(); break;
    case 'resume': rotation.resume(); break;
    case 'next': rotation.next(); break;
    case 'prev': rotation.prev(); break;
    case 'goto': rotation.goto(c.slideId); break;
    case 'interrupt': rotation.interrupt(c.slideId, c.holdSec * 1000); break;
    case 'playVideo': {
      const pl = configPlaylists.find((p) => p.items.some((x) => x.id === c.videoId))?.id;
      if (!pl) { log.warn('play now: that video is not in a playlist (yet)', { videoId: c.videoId }); break; }
      const target = findVideoSlide(configSlides, pl, media.resolve);
      if (!target) { log.warn('play now: no enabled video slide for that playlist', { playlist: pl }); break; }
      if (!media.jumpTo(pl, c.videoId)) { log.warn('play now: that video is not in the playlist (yet)', { videoId: c.videoId }); break; }
      // A video slide of the same playlist already on screen restarts itself (onJump); otherwise go to the target.
      const shown = configSlides.find((s) => s.id === rotation.current);
      if (!(shown && shown.type === 'video' && playlistOf(shown) === pl)) rotation.goto(target.id);
      break;
    }
    case 'nextVideo':
      if (!stage.skip()) log.info('skip video: the slide on screen is not playing videos');
      break;
    case 'reload':
      if (shouldReload(localStorage, boot.path, Date.now())) { log.info('reload requested'); location.reload(); }
      else log.warn('ignoring reload: running the cached bundle and a reload was already tried recently');
      return;
  }
  sendStatus();
}

// --- wire up -----------------------------------------------------------------
if (thumb) startThumb(thumb.theme, thumb.follow);
else startDisplay();

/** Preview mode: config and sensors over GET, the card's theme forced, nothing sent back. */
function startThumb(theme: unknown, follow: boolean): void {
  const fromServer = serverSensorSource(
    () => fetch(`${boot.serverUrl}/api/sensors`, { cache: 'no-store' }).then((r) => r.json() as Promise<{ catalog: SensorInfo[] }>).then((b) => b.catalog),
    sched,
  );
  const thumbSensors = createThumbSensors(fromServer, () => mockSensorSource(sched));
  let raw: DisplayConfig = EMPTY;
  let appliedKey = '';
  let unsubscribe: (() => void) | null = null;
  // Re-derive and apply only when what the card shows would change (config, sensor map or catalog).
  const show = () => {
    const next = thumbConfig(raw, theme, thumbSensors.catalog, follow);
    const key = JSON.stringify(next);
    if (key === appliedKey) return;
    appliedKey = key;
    applyConfig(next);
  };
  let seq = 0;
  let newest = 0;   // drop a slow poll's answer once a newer one has landed
  const poll = () => {
    const mine = ++seq;
    void fetch(`${boot.serverUrl}/api/state`, { cache: 'no-store' })
      .then((r) => r.json() as Promise<{ config: DisplayConfig; current?: { slideId: string | null } | null }>)
      .then(({ config, current }) => {
        if (mine < newest) return;
        newest = mine;
        raw = config;
        show();
        // Follow mode stays on whatever the LCD shows; its own rotation never moves on.
        if (follow) {
          if (!rotation.paused) rotation.pause();
          const id = current?.slideId;
          if (id && rotation.current !== id) rotation.goto(id);
        }
      })
      .catch(() => { /* keep showing the last config */ });
  };
  const checkSensors = () => {
    void thumbSensors.refresh().then((changed) => {
      if (!changed) return;
      unsubscribe?.();
      sensors = thumbSensors.source;
      unsubscribe = sensors?.subscribe(onSensorChange) ?? null;
      sensorInfo = new Map(thumbSensors.catalog.map((x) => [x.id, x]));
      show();
      for (const cb of sensorListeners) cb();
    }).catch(() => { /* try again next time */ });
  };
  show();
  poll();
  checkSensors();
  window.setInterval(poll, follow ? 1500 : THUMB_CONFIG_EVERY_MS);
  window.setInterval(checkSensors, THUMB_CONFIG_EVERY_MS);
  // The control page nudges a card right after a change on it.
  window.addEventListener('message', (e) => {
    if (e.source === window.parent && (e.data as { t?: unknown } | null)?.t === 'refresh') poll();
  });
}

/** The LCD (or a desktop dev display): connect, report, cache. */
function startDisplay(): void {
  connection = new Connection({
    url: `${boot.serverUrl.replace(/^http/, 'ws')}/ws`,
    sched,
    onOpen() {
      send({
        t: 'hello', role, displayVersion: boot.version ?? 'dev', loaderVersion: boot.loaderVersion, bootPath: boot.path,
        viewport: [window.innerWidth, window.innerHeight], deviceId: typeof device === 'undefined' ? null : device.deviceId ?? null,
      });
      lastSentValues.clear();   // the server may have restarted: resend everything
      if (sensors && role !== 'preview') void sensors.list().then((list) => send({ t: 'sensorCatalog', sensors: list }));
    },
    onMessage(m) {
      if (m.t === 'config') { saveCachedConfig(localStorage, m.config); applyConfig(m.config); }
      else runCommand(m.command);
    },
  });

  applyConfig(loadCachedConfig(localStorage) ?? EMPTY);
  connection.start();
  log.info('display booted', { role, path: boot.path, version: boot.version ?? 'dev', viewport: [window.innerWidth, window.innerHeight] });

  // Outside iCUE there is no plugin to wait for: use the mock sensors right away.
  const pluginReady = role === 'browser' ? Promise.resolve(null) : waitForSensorPlugin(window, sched, 10_000);
  void pluginReady.then((plugin) => {
    sensors = plugin ? pluginSensorSource(plugin, sched) : role === 'browser' ? mockSensorSource(sched) : null;
    if (!sensors) { log.warn('no sensor plugin available'); return; }
    sensors.subscribe(onSensorChange);
    void sensors.list().then((list) => {
      sensorInfo = new Map(list.map((s) => [s.id, s]));
      for (const cb of sensorListeners) cb();
      log.info('sensors ready', { count: list.length, source: plugin ? 'plugin' : 'mock' });
      if (role !== 'preview' && connection?.connected) send({ t: 'sensorCatalog', sensors: list });
    });
  });

  window.setInterval(sendStatus, STATUS_EVERY_MS);
  window.setInterval(() => {
    if (!sensors || role === 'preview' || !connection?.connected) return;
    const values = collectChanged([...sensorInfo.keys()], (id) => sensors!.value(id), lastSentValues);
    if (Object.keys(values).length) send({ t: 'sensorValues', values });
  }, SENSOR_VALUES_EVERY_MS);
  window.setInterval(() => {
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    if (mem) memoryWatch.check(mem.usedJSHeapSize);
  }, MEMORY_EVERY_MS);
}

window.__rotator = { rotation, stage, connection };
