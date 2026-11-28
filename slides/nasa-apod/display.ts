import type { SlideModule } from '../../display/slide-api.ts';

// NASA's Astronomy Picture of the Day, full screen. A picture close to the LCD's shape fills it; anything else
// (tall, square) is shown whole over a blurred, dimmed copy of itself. Title, date and credit sit at the bottom,
// with the explanation as a short caption (optional). The picture comes through the server (ctx.apiUrl).
const CSS = `
.ap { position: absolute; inset: 0; background: #000; overflow: hidden; }
.ap-bg { position: absolute; inset: -40px; width: calc(100% + 80px); height: calc(100% + 80px); object-fit: cover; filter: blur(28px) brightness(0.45); }
.ap-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.ap[data-fit="contain"] .ap-img { object-fit: contain; }
.ap[data-fit="cover"] .ap-bg { display: none; }
.ap-cap { position: absolute; left: 0; right: 0; bottom: 0; padding: 120px 48px 36px; background: linear-gradient(transparent, rgba(0,0,0,0.82));
          font-family: var(--font); color: #fff; }
.ap-title { font-size: 44px; font-weight: 650; line-height: 1.1; text-shadow: 0 2px 8px rgba(0,0,0,0.7); }
.ap-meta { font-size: 22px; color: rgba(255,255,255,0.72); margin-top: 8px; letter-spacing: 0.02em; }
.ap-expl { font-size: 21px; line-height: 1.35; color: rgba(255,255,255,0.86); margin-top: 14px; max-width: 1080px;
           display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.ap-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 36px; color: var(--muted); }
.ap [hidden] { display: none; }
`;
const SCREEN = 1256 / 696;
const REFRESH_MS = 30 * 60_000;

/** Fill the screen unless that would crop more than about a fifth of the picture. */
export function fitFor(w: number, h: number): 'cover' | 'contain' {
  if (!(w > 0 && h > 0)) return 'cover';
  return Math.abs(Math.log((w / h) / SCREEN)) < 0.22 ? 'cover' : 'contain';
}

const prettyDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

interface Today { date: string; title: string; explanation: string; credit: string | null; source?: string; image: string }

const nasaApod: SlideModule = {
  type: 'nasa-apod',
  name: 'NASA picture of the day',
  description: "NASA's astronomy picture of the day, full screen, with its title.",
  version: '1.0.0',
  settings: [{ key: 'caption', label: 'Show the explanation', kind: 'boolean', default: true }],
  mount(root, ctx) {
    let settings = ctx.settings;
    let timer: ReturnType<typeof setInterval> | undefined;
    let shown: Today | null = null;
    root.innerHTML = `<style>${CSS}</style><div class="ap" data-fit="cover">
      <img class="ap-bg" alt=""><img class="ap-img" alt="">
      <div class="ap-cap" hidden><div class="ap-title"></div><div class="ap-meta"></div><div class="ap-expl"></div></div>
      <div class="ap-empty">Looking up today's picture…</div></div>`;
    const $ = <T extends HTMLElement>(s: string) => root.querySelector(s) as T;
    const box = $('.ap');
    const img = $<HTMLImageElement>('.ap-img');
    const bg = $<HTMLImageElement>('.ap-bg');
    img.addEventListener('load', () => { box.dataset.fit = fitFor(img.naturalWidth, img.naturalHeight); });

    const render = () => {
      const t = shown;
      $('.ap-empty').hidden = t !== null;
      $('.ap-cap').hidden = t === null;
      if (!t) return;
      const src = ctx.apiUrl(t.image);
      if (img.getAttribute('src') !== src) { img.setAttribute('src', src); bg.setAttribute('src', src); }
      $('.ap-title').textContent = t.title;
      const apod = (t.source ?? 'NASA APOD') === 'NASA APOD';
      $('.ap-meta').textContent = (apod ? [prettyDate(t.date), t.credit ? `© ${t.credit}` : 'NASA APOD'] : [prettyDate(t.date), t.credit, t.source]).filter(Boolean).join(' · ');
      $('.ap-expl').textContent = t.explanation;
      $('.ap-expl').hidden = settings.caption === false || !t.explanation;
    };
    const load = async () => {
      try {
        const r = await ctx.api('/today');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        shown = await r.json() as Today;
      } catch (e) {
        if (!shown) $('.ap-empty').textContent = "Couldn't get NASA's picture yet";
        ctx.log.warn('nasa-apod: no picture', { error: e instanceof Error ? e.message : String(e) });
      }
      render();
    };
    return {
      show() { void load(); clearInterval(timer); timer = setInterval(() => { void load(); }, REFRESH_MS); },
      hide() { clearInterval(timer); },
      update(s) { settings = s; render(); },
      destroy() { clearInterval(timer); },
    };
  },
};
export default nasaApod;
