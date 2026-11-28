import type { SlideModule } from '../../display/slide-api.ts';

// Photo frame: this slide's own album (added on the Slides page), one photo at a time with a crossfade and a
// slow pan and zoom. A photo far from the LCD's shape (portrait) is shown whole over a blurred copy. The order
// and place in the album are kept by the server, so the next visit carries on.
const CSS = `
.pf { position: absolute; inset: 0; background: #000; overflow: hidden; }
.pf-layer { position: absolute; inset: 0; opacity: 0; transition: opacity 1.4s ease; }
.pf-layer[data-on] { opacity: 1; }
.pf-bg { position: absolute; inset: -40px; width: calc(100% + 80px); height: calc(100% + 80px); object-fit: cover; filter: blur(30px) brightness(0.4); }
.pf-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center; }
.pf-layer[data-fit="cover"] .pf-bg { display: none; }
.pf-layer[data-fit="contain"] .pf-img { object-fit: contain; }
.pf-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 34px; color: var(--muted); text-align: center; padding: 0 80px; }
.pf-empty[hidden] { display: none; }
@keyframes pf-kb { from { transform: scale(1.02) translate(var(--fx), var(--fy)); } to { transform: scale(1.14) translate(var(--tx), var(--ty)); } }
`;
const SCREEN = 1256 / 696;
const fitFor = (w: number, h: number) => (w > 0 && h > 0 && Math.abs(Math.log((w / h) / SCREEN)) >= 0.22 ? 'contain' : 'cover');

const photoFrame: SlideModule = {
  type: 'photo-frame',
  name: 'Photo frame',
  description: 'Your photos, one at a time, with a slow pan and zoom.',
  version: '1.0.0',
  settings: [
    { key: 'album', label: 'Photos', kind: 'photos', default: null },
    { key: 'seconds', label: 'Seconds per photo', kind: 'number', default: 12, min: 4, max: 600 },
    { key: 'order', label: 'Order', kind: 'select', default: 'shuffle', options: [{ value: 'shuffle', label: 'Shuffle' }, { value: 'order', label: 'In the order added' }] },
    { key: 'motion', label: 'Slow pan and zoom', kind: 'boolean', default: true },
  ],
  mount(root, ctx) {
    let settings = ctx.settings;
    const win = root.ownerDocument.defaultView!;
    let timer: number | undefined;
    let visible = false;
    let front = 0;
    root.innerHTML = `<style>${CSS}</style><div class="pf">
      <div class="pf-layer"><img class="pf-bg" alt=""><img class="pf-img" alt=""></div>
      <div class="pf-layer"><img class="pf-bg" alt=""><img class="pf-img" alt=""></div>
      <div class="pf-empty" hidden></div></div>`;
    const layers = [...root.querySelectorAll('.pf-layer')] as HTMLElement[];
    const empty = root.querySelector('.pf-empty') as HTMLElement;
    const seconds = () => Math.min(600, Math.max(4, Number(settings.seconds) || 12));

    const motion = (img: HTMLElement) => {
      if (settings.motion === false) { img.style.animation = 'none'; img.style.transform = 'none'; return; }
      const r = () => `${(Math.random() * 4 - 2).toFixed(2)}%`;
      img.style.setProperty('--fx', r()); img.style.setProperty('--fy', r());
      img.style.setProperty('--tx', r()); img.style.setProperty('--ty', r());
      img.style.animation = 'none';
      void img.offsetWidth;   // restart the animation
      img.style.animation = `pf-kb ${seconds() + 2}s linear forwards`;
    };
    const schedule = () => {
      win.clearTimeout(timer);
      if (visible) timer = win.setTimeout(() => { void advance(); }, seconds() * 1000);
    };
    const advance = async () => {
      let id: string | null = null;
      try {
        const r = await ctx.api(`/next/${encodeURIComponent(ctx.slideId)}?order=${settings.order === 'order' ? 'order' : 'shuffle'}`);
        if (r.ok) id = (await r.json() as { id: string | null }).id;
      } catch (e) { ctx.log.warn('photo-frame: next failed', { error: e instanceof Error ? e.message : String(e) }); }
      if (!visible) return;
      if (!id) {
        if (!layers.some((l) => l.hasAttribute('data-on'))) { empty.hidden = false; empty.textContent = 'Add photos to this slide on the Slides page'; }
        schedule();
        return;
      }
      empty.hidden = true;
      const back = layers[1 - front]!;
      const img = back.querySelector('.pf-img') as HTMLImageElement;
      const bg = back.querySelector('.pf-bg') as HTMLImageElement;
      const src = ctx.apiUrl(`/photo/${encodeURIComponent(ctx.slideId)}/${encodeURIComponent(id)}`);
      let swapped = false;
      // A photo already in memory is `complete` at once and still fires `load` later: swap it in only once.
      const swap = () => {
        if (swapped) return;
        swapped = true;
        img.onload = null;
        back.dataset.fit = fitFor(img.naturalWidth, img.naturalHeight);
        motion(img);
        back.setAttribute('data-on', '');
        layers[front]!.removeAttribute('data-on');
        front = 1 - front;
      };
      img.onload = swap;
      img.setAttribute('src', src);
      bg.setAttribute('src', src);
      if (img.complete && img.naturalWidth) swap();
      schedule();
    };
    return {
      show() { visible = true; void advance(); },
      hide() { visible = false; win.clearTimeout(timer); },
      update(s) { settings = s; if (visible) schedule(); },
      destroy() { visible = false; win.clearTimeout(timer); },
      skip() { if (visible) { win.clearTimeout(timer); void advance(); } },
    };
  },
};
export default photoFrame;
