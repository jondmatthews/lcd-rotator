import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import type { Scheduler } from '../../display/rotation.ts';
import { ROLE_LABELS } from '../../shared/sensor-roles.ts';
import { formatTemp } from '../../shared/units.ts';
import { SENSOR_ROLES, type Prefs, type SensorRole } from '../../shared/protocol.ts';
import { VisitPlayer } from './player.ts';

// Full-bleed video from the shared playlist (always muted). Each visit plays `itemsPerVisit` videos, then the
// rotation moves on; the next visit (of any video slide) continues the playlist. Black behind the video: a
// theme's background image doesn't show through. In a theme card's preview it shows the next video's poster.
const CSS = `
.vs { position: absolute; inset: 0; background: #000; overflow: hidden; }
.vs video, .vs-poster { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.vs-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
            font-size: 44px; letter-spacing: 0.08em; color: var(--muted); }
.vs-overlay { position: absolute; right: 36px; bottom: 28px; display: flex; gap: 28px; align-items: baseline;
              font-family: var(--font); font-size: 52px; font-weight: var(--num-weight); color: var(--fg);
              font-variant-numeric: tabular-nums; text-shadow: 0 2px 6px rgba(0,0,0,0.85), 0 0 2px rgba(0,0,0,0.9); }
.vs-overlay .vs-temp { color: var(--accent); }
.vs [hidden] { display: none; }   /* the display:flex rules above would otherwise beat [hidden] */
`;

const ITEMS_MIN = 1;
const ITEMS_MAX = 20;
const itemsSetting = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? Math.min(ITEMS_MAX, Math.max(ITEMS_MIN, v)) : 1);
const roleSetting = (v: unknown): SensorRole => (SENSOR_ROLES.includes(v as SensorRole) ? v as SensorRole : 'gpuTemp');
const playlistSetting = (v: unknown) => (typeof v === 'string' && v ? v : 'main');

function clock(d: Date, h24: boolean): string {
  const m = String(d.getMinutes()).padStart(2, '0');
  return h24 ? `${String(d.getHours()).padStart(2, '0')}:${m}` : `${d.getHours() % 12 || 12}:${m}`;
}

const video: SlideModule = {
  type: 'video',
  name: 'Video',
  description: 'Videos from one of your playlists, full screen.',
  version: '1.0.0',
  settings: [
    { key: 'playlist', label: 'Playlist', kind: 'playlist', default: 'main' },
    { key: 'itemsPerVisit', label: 'Videos per visit', kind: 'number', default: 1, min: ITEMS_MIN, max: ITEMS_MAX },
    { key: 'overlay', label: 'Show time and a temperature', kind: 'boolean', default: false },
    { key: 'overlayRole', label: 'Temperature shown', kind: 'select', default: 'gpuTemp', when: 'overlay',
      options: SENSOR_ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] })) },
  ],
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide {
    const doc = root.ownerDocument;
    const win = doc.defaultView!;
    let settings = ctx.settings;
    let prefs: Prefs = ctx.prefs;
    let visible = false;
    let overlayTimer: number | undefined;

    root.innerHTML = `<style>${CSS}</style><div class="vs">${ctx.thumb ? '<img class="vs-poster" alt="">' : '<video muted playsinline preload="auto"></video>'}
      <div class="vs-empty" hidden>No videos yet</div>
      <div class="vs-overlay" hidden><span class="vs-time"></span><span class="vs-temp"></span></div></div>`;
    const $ = (sel: string) => root.querySelector(sel) as HTMLElement;
    const empty = $('.vs-empty');
    const overlay = $('.vs-overlay');

    const renderOverlay = () => {
      overlay.hidden = settings.overlay !== true;
      if (overlay.hidden) return;
      $('.vs-time').textContent = clock(new Date(ctx.now()), prefs.clock24h);
      const s = ctx.sensor(roleSetting(settings.overlayRole));
      $('.vs-temp').textContent = formatTemp(s?.value ?? null, s?.units ?? 'C', prefs.sensorUnits);
    };
    const startOverlay = () => {
      win.clearInterval(overlayTimer);
      renderOverlay();
      if (settings.overlay === true) overlayTimer = win.setInterval(renderOverlay, 1000);
    };

    // ---- preview: a poster, no playback ----
    if (ctx.thumb) {
      const img = $('.vs-poster') as HTMLImageElement;
      const renderPoster = () => {
        const next = ctx.media.peek(ctx.media.resolve(playlistSetting(settings.playlist)));
        empty.hidden = next !== null;
        img.hidden = next === null;
        if (next) img.setAttribute('src', ctx.media.url(next.poster));
      };
      const off = ctx.media.onChange(renderPoster);
      return {
        fps: 5,
        selfTimed: false,
        show() { visible = true; renderPoster(); startOverlay(); },
        hide() { visible = false; win.clearInterval(overlayTimer); },
        update(s, p) { settings = s; prefs = p; if (visible) { renderPoster(); startOverlay(); } },
        destroy() { off(); win.clearInterval(overlayTimer); },
      };
    }

    // ---- the LCD: play the playlist ----
    const el = root.querySelector('video') as HTMLVideoElement;
    el.muted = true;
    const sched: Scheduler = {
      now: () => ctx.now(),
      setTimeout: (fn, ms) => win.setTimeout(fn, ms),
      clearTimeout: (h) => win.clearTimeout(h as number),
    };
    const player = new VisitPlayer({
      video: el, sched, media: ctx.media,
      playlistId: () => ctx.media.resolve(playlistSetting(settings.playlist)),
      itemsPerVisit: () => itemsSetting(settings.itemsPerVisit),
      maxItemSec: () => ctx.durationSec(),
      isPaused: () => ctx.isPaused(),
      onDone: () => ctx.done(),
      log: ctx.log,
    });
    const mine = () => ctx.media.resolve(playlistSetting(settings.playlist));
    const offJump = ctx.media.onJump((pl) => { if (visible && pl === mine()) player.restart(); });
    const offChange = ctx.media.onChange(() => { empty.hidden = ctx.media.items(mine()).length > 0; });
    empty.hidden = ctx.media.items(mine()).length > 0;

    return {
      fps: 30,
      selfTimed: true,
      skip() { if (visible) player.skip(); },
      show() { visible = true; player.start(); startOverlay(); },
      hide() { visible = false; player.stop(); win.clearInterval(overlayTimer); },
      update(s, p) {
        const before = mine();
        settings = s;
        prefs = p;
        empty.hidden = ctx.media.items(mine()).length > 0;
        if (visible) { startOverlay(); if (mine() !== before) player.restart(); }   // a new playlist starts now
      },
      destroy() { visible = false; offJump(); offChange(); player.stop(); win.clearInterval(overlayTimer); },
    };
  },
};

export default video;
