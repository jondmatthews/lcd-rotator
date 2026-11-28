import type { SlideModule } from '../../display/slide-api.ts';

// Ambient: something calm and good-looking on a canvas, no data at all. Three styles: a starfield drifting
// toward you, soft gradient blobs flowing, and aurora ribbons. Colours follow the theme's accent. An optional
// clock sits in the corner or the middle. Animates only while on screen (30 fps).
const CSS = `
.am { position: absolute; inset: 0; background: #000; overflow: hidden; }
.am canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.am-clock { position: absolute; font-family: var(--font); font-weight: var(--num-weight); color: rgba(255,255,255,0.92);
            text-shadow: 0 2px 18px rgba(0,0,0,0.6); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.am-clock[data-pos="corner"] { right: 44px; bottom: 30px; font-size: 72px; }
.am-clock[data-pos="center"] { inset: 0; display: flex; align-items: center; justify-content: center; font-size: 220px; }
.am-clock[hidden] { display: none; }
`;
const W = 1256;
const H = 696;

export interface Star { x: number; y: number; z: number }
export const makeStars = (n: number, rand: () => number): Star[] =>
  Array.from({ length: n }, () => ({ x: rand() * 2 - 1, y: rand() * 2 - 1, z: rand() * 0.99 + 0.01 }));
/** Move every star closer by `dz`; one that passes the viewer starts again far away. */
export function stepStars(stars: Star[], dz: number, rand: () => number): void {
  for (const s of stars) {
    s.z -= dz;
    if (s.z <= 0.01) { s.x = rand() * 2 - 1; s.y = rand() * 2 - 1; s.z = 1; }
  }
}
export function clockText(d: Date, h24: boolean): string {
  const m = String(d.getMinutes()).padStart(2, '0');
  return h24 ? `${String(d.getHours()).padStart(2, '0')}:${m}` : `${d.getHours() % 12 || 12}:${m}`;
}

/** "#5cc4f5" or "rgb(…)" → [r, g, b]; anything else → a soft blue. */
function rgbOf(c: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (hex) { const n = parseInt(hex[1]!, 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [92, 196, 245];
}

type Painter = (g: CanvasRenderingContext2D, t: number, dt: number) => void;

const ambient: SlideModule = {
  type: 'ambient',
  name: 'Ambient',
  description: 'Calm animated visuals (stars, flowing colour, aurora) with an optional clock.',
  version: '1.0.0',
  settings: [
    { key: 'style', label: 'Style', kind: 'select', default: 'stars', options: [{ value: 'stars', label: 'Starfield' }, { value: 'flow', label: 'Flowing colour' }, { value: 'aurora', label: 'Aurora' }] },
    { key: 'speed', label: 'Speed', kind: 'select', default: 'normal', options: [{ value: 'slow', label: 'Slow' }, { value: 'normal', label: 'Normal' }] },
    { key: 'clock', label: 'Clock', kind: 'select', default: 'corner', options: [{ value: 'off', label: 'Off' }, { value: 'corner', label: 'In the corner' }, { value: 'center', label: 'Big, in the middle' }] },
  ],
  mount(root, ctx) {
    let settings = ctx.settings;
    let prefs = ctx.prefs;
    let raf = 0;
    let last = 0;
    let clockTimer: ReturnType<typeof setInterval> | undefined;
    const win = root.ownerDocument.defaultView!;
    root.innerHTML = `<style>${CSS}</style><div class="am"><canvas width="${W}" height="${H}"></canvas><div class="am-clock"></div></div>`;
    const canvas = root.querySelector('canvas') as HTMLCanvasElement;
    const clock = root.querySelector('.am-clock') as HTMLElement;
    let g: CanvasRenderingContext2D | null = null;
    try { g = canvas.getContext('2d'); } catch { g = null; }
    const rand = Math.random;
    const stars = makeStars(420, rand);
    // The theme's accent, read when shown or updated (not every frame).
    let accentRgb: [number, number, number] = [92, 196, 245];
    const readAccent = () => { try { accentRgb = rgbOf(win.getComputedStyle(root).getPropertyValue('--accent') || '#5cc4f5'); } catch { /* keep the last */ } };
    const accent = () => accentRgb;
    let paints = 0;
    let lastPaint = -Infinity;
    const speed = () => (settings.speed === 'slow' ? 0.45 : 1);

    const paintStars: Painter = (c, _t, dt) => {
      const [r, gg, b] = accent();
      c.fillStyle = 'rgba(0,0,0,0.35)';   // a short trail
      c.fillRect(0, 0, W, H);
      stepStars(stars, 0.00022 * dt * speed(), rand);
      for (const s of stars) {
        const px = W / 2 + (s.x / s.z) * W * 0.32;
        const py = H / 2 + (s.y / s.z) * H * 0.32;
        if (px < 0 || px > W || py < 0 || py > H) continue;
        const size = Math.max(0.6, (1 - s.z) * 3.2);
        const a = Math.min(1, (1 - s.z) * 1.4);
        c.fillStyle = s.z < 0.35 ? `rgba(${r},${gg},${b},${a})` : `rgba(255,255,255,${a})`;
        c.beginPath(); c.arc(px, py, size, 0, Math.PI * 2); c.fill();
      }
    };
    const paintFlow: Painter = (c, t) => {
      const [r, gg, b] = accent();
      const k = t * 0.00012 * speed();
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = '#04060a';
      c.fillRect(0, 0, W, H);
      c.globalCompositeOperation = 'lighter';
      const blobs: [number, number, number, string][] = [
        [0.3 + 0.2 * Math.sin(k), 0.4 + 0.25 * Math.cos(k * 1.3), 520, `${r},${gg},${b}`],
        [0.7 + 0.2 * Math.cos(k * 0.8), 0.6 + 0.2 * Math.sin(k * 1.1), 480, `${255 - r},${Math.round(gg * 0.4)},${Math.min(255, b + 60)}`],
        [0.5 + 0.3 * Math.sin(k * 0.6 + 2), 0.3 + 0.2 * Math.cos(k * 0.9 + 1), 420, `${Math.min(255, r + 80)},${Math.round(gg * 0.7)},${Math.round(b * 0.5)}`],
      ];
      for (const [x, y, rad, col] of blobs) {
        const grd = c.createRadialGradient(x * W, y * H, 0, x * W, y * H, rad);
        grd.addColorStop(0, `rgba(${col},0.55)`);
        grd.addColorStop(1, `rgba(${col},0)`);
        c.fillStyle = grd;
        c.fillRect(0, 0, W, H);
      }
      c.globalCompositeOperation = 'source-over';
    };
    const paintAurora: Painter = (c, t) => {
      const [r, gg, b] = accent();
      const k = t * 0.0004 * speed();
      c.fillStyle = '#02040a';
      c.fillRect(0, 0, W, H);
      c.globalCompositeOperation = 'lighter';
      const bands: [number, number, string][] = [[0.38, 1, `${r},${gg},${b}`], [0.5, 1.7, '80,230,160'], [0.3, 2.4, '170,110,255']];
      for (const [base, f, col] of bands) {
        for (let layer = 0; layer < 3; layer++) {
          c.beginPath();
          for (let x = 0; x <= W; x += 16) {
            const y = H * base + Math.sin(x * 0.004 * f + k * (1 + layer * 0.3)) * 60 + Math.sin(x * 0.011 + k * 1.7) * 22 + layer * 18;
            if (x === 0) c.moveTo(x, y); else c.lineTo(x, y);
          }
          c.lineTo(W, H); c.lineTo(0, H); c.closePath();
          const grd = c.createLinearGradient(0, H * base - 80, 0, H * base + 220);
          grd.addColorStop(0, `rgba(${col},0)`);
          grd.addColorStop(0.25, `rgba(${col},${0.22 - layer * 0.05})`);
          grd.addColorStop(1, `rgba(${col},0)`);
          c.fillStyle = grd;
          c.fill();
        }
      }
      c.globalCompositeOperation = 'source-over';
    };
    const painter = (): Painter => (settings.style === 'flow' ? paintFlow : settings.style === 'aurora' ? paintAurora : paintStars);

    /** One animation step. The browser may ask 60–120 times a second; paint at most 30 (the LCD's rate). */
    const frame = (t: number) => {
      raf = win.requestAnimationFrame(frame);
      if (t - lastPaint < 1000 / 30 - 1) return;
      const dt = last ? Math.min(100, t - last) : 33;
      last = t;
      lastPaint = t;
      paints++;
      if (g) painter()(g, t, dt);
    };
    const renderClock = () => {
      const pos = settings.clock === 'off' ? null : settings.clock === 'center' ? 'center' : 'corner';
      clock.hidden = pos === null;
      if (pos) { clock.dataset.pos = pos; clock.textContent = clockText(new Date(ctx.now()), prefs.clock24h === true); }
    };
    const stop = () => {
      if (raf) win.cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
      lastPaint = -Infinity;
      clearInterval(clockTimer);
    };
    return {
      fps: 30,
      painted: () => paints,
      show() {
        stop();
        readAccent();
        if (g) { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
        renderClock();
        if (ctx.thumb) {   // a preview on the control page: one still frame, no loop
          if (g) for (let i = 0; i < 40; i++) painter()(g, i * 33, 33);
          return;
        }
        raf = win.requestAnimationFrame(frame);
        clockTimer = setInterval(renderClock, 1000);
      },
      hide: stop,
      update(s, p) { settings = s; prefs = p; readAccent(); renderClock(); },
      destroy: stop,
    };
  },
};
export default ambient;
