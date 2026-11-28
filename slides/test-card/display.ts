import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';

// Diagnostic slide: a bar sweeping across the full width plus the measured frame rate.
// Used to find the highest iCUE.fpsLimit the LCD honors.
const CSS = `
.tc { position: absolute; inset: 0; }
.tc-bar { position: absolute; top: 0; bottom: 0; width: 24px; background: linear-gradient(90deg, #59c2ff, #a78bfa); }
.tc-read { position: absolute; left: 0; right: 0; top: 50%; transform: translateY(-50%); text-align: center; }
.tc-fps { font-size: 200px; font-weight: 200; font-variant-numeric: tabular-nums; line-height: 1; }
.tc-sub { font-size: 36px; color: var(--muted); margin-top: 12px; }
`;
const SWEEP_MS = 2000;

const MIN_FPS = 5;
const MAX_FPS = 60;
const fpsSetting = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_FPS, Math.max(MIN_FPS, Math.round(v))) : 30;

const testCard: SlideModule = {
  type: 'test-card',
  name: 'Frame-rate test card',
  description: "A moving pattern for checking the LCD's frame rate.",
  version: '1.0.0',
  settings: [{ key: 'fps', label: 'Frame rate', kind: 'number', default: 30, min: MIN_FPS, max: MAX_FPS }],
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide {
    const win = root.ownerDocument.defaultView!;
    root.innerHTML = `<style>${CSS}</style><div class="tc"><div class="tc-bar"></div>
      <div class="tc-read"><div class="tc-fps">--</div><div class="tc-sub"></div></div></div>`;
    const bar = root.querySelector('.tc-bar') as HTMLElement;
    const fpsEl = root.querySelector('.tc-fps') as HTMLElement;
    const sub = root.querySelector('.tc-sub') as HTMLElement;
    let raf: number | undefined;
    let frames = 0;
    let windowStart = 0;

    const slide: MountedSlide = {
      fps: fpsSetting(ctx.settings.fps),
      // show() can be called while already visible (a one-slide rotation re-shows on every advance).
      show() {
        if (raf !== undefined) win.cancelAnimationFrame(raf);
        sub.textContent = `measured fps  (requested ${slide.fps})`;
        frames = 0;
        windowStart = win.performance.now();
        const frame = (t: number) => {
          const width = root.clientWidth || 1256;
          bar.style.transform = `translateX(${((t % SWEEP_MS) / SWEEP_MS) * (width - 24)}px)`;
          frames++;
          if (t - windowStart >= 1000) {
            fpsEl.textContent = ((frames * 1000) / (t - windowStart)).toFixed(1);
            frames = 0;
            windowStart = t;
          }
          raf = win.requestAnimationFrame(frame);
        };
        raf = win.requestAnimationFrame(frame);
      },
      hide() { if (raf !== undefined) win.cancelAnimationFrame(raf); raf = undefined; },
      update(settings) {
        slide.fps = fpsSetting(settings.fps);
        sub.textContent = `measured fps  (requested ${slide.fps})`;
      },
      destroy() { slide.hide(); root.innerHTML = ''; },
    };
    return slide;
  },
};

export default testCard;
