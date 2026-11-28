// NASA Astronomy Picture of the Day (Plan 5): fetched once per APOD day (US Eastern), the image downloaded
// and kept on disk with its details, so the LCD never talks to NASA and a restart or an outage still shows
// the last picture. A video day falls back to the most recent picture (up to 10 days back).
import fs from 'node:fs';
import path from 'node:path';
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';

const LOOK_BACK_DAYS = 10;
const RETRY_MS = 30 * 60_000;
const MAX_IMAGE = 25 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface Apod { date: string; title: string; explanation: string; credit: string | null; file: string; contentType: string; forDay: string }

/** The APOD day: it turns over at midnight US Eastern. */
export function easternDate(t: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}
const dayBefore = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

export function createApodServer(o: { baseUrl?: string } = {}): SlideServerPart {
  const base = (o.baseUrl ?? 'https://api.nasa.gov').replace(/\/+$/, '');
  let ctx: SlidePartContext | null = null;
  let dir = '';
  let current: Apod | null = null;
  let lastTry = 0;
  let inflight: Promise<void> | null = null;

  const metaFile = () => path.join(dir, 'current.json');
  const load = () => {
    try {
      const m = JSON.parse(fs.readFileSync(metaFile(), 'utf8')) as Apod;
      if (DATE_RE.test(m.date) && fs.existsSync(path.join(dir, m.file))) current = m;
    } catch { /* nothing cached yet */ }
  };

  async function entry(date: string | null): Promise<Record<string, unknown> | null> {
    const q = new URLSearchParams({ api_key: ctx!.secret('nasaKey') ?? 'DEMO_KEY' });
    if (date) q.set('date', date);
    const r = await ctx!.fetch(`${base}/planetary/apod?${q}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    return await r.json() as Record<string, unknown>;
  }

  async function refresh(today: string): Promise<void> {
    lastTry = ctx!.now();
    let date: string | null = null;
    for (let i = 0; i <= LOOK_BACK_DAYS; i++) {
      const e = await entry(date);
      if (!e) { date = dayBefore(date ?? today); continue; }
      const d = typeof e.date === 'string' && DATE_RE.test(e.date) ? e.date : today;
      if (e.media_type === 'image' && typeof e.url === 'string' && /^https:\/\//.test(e.url)) {
        if (current?.date === d) { current = { ...current, forDay: today }; break; }
        const img = await ctx!.fetch(e.url, { signal: AbortSignal.timeout(20_000) });
        const type = img.headers.get('content-type') ?? '';
        if (!img.ok || !/^image\//.test(type)) throw new Error(`the picture didn't download (HTTP ${img.status})`);
        const bytes = Buffer.from(await img.arrayBuffer());
        if (bytes.length > MAX_IMAGE) throw new Error('the picture is too large');
        const file = `${d}${type.includes('png') ? '.png' : '.jpg'}`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, file), bytes);
        const old = current;
        current = {
          date: d, title: String(e.title ?? ''), explanation: String(e.explanation ?? ''),
          credit: typeof e.copyright === 'string' ? e.copyright.replace(/\s+/g, ' ').trim() : null, file, contentType: type, forDay: today,
        };
        fs.writeFileSync(metaFile(), JSON.stringify(current));
        if (old && old.file !== file) fs.rmSync(path.join(dir, old.file), { force: true });
        break;
      }
      date = dayBefore(d);   // a video (or anything not a picture): look at the day before
    }
  }

  return {
    type: 'nasa-apod',
    init(c) {
      ctx = c;
      dir = path.join(c.dataDir, 'slides', 'nasa-apod');
      load();
    },
    async handle(req) {
      if (!ctx) return { status: 503, body: { error: 'not started' } };
      if (req.method === 'GET' && req.path === '/today') {
        const today = easternDate(ctx.now());
        const due = current?.forDay !== today && (current === null || ctx.now() - lastTry > RETRY_MS);
        if (due) {
          inflight ??= refresh(today).catch((e) => ctx!.log(`NASA: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { inflight = null; });
          await inflight;
        }
        if (!current) return { status: 503, body: { error: "couldn't get NASA's picture yet" } };
        const { date, title, explanation, credit } = current;
        return { status: 200, body: { date, title, explanation, credit, image: `/image?d=${date}` } };
      }
      if (req.method === 'GET' && req.path === '/image') {
        if (!current) return { status: 404, body: { error: 'no picture' } };
        try {
          return { status: 200, bytes: fs.readFileSync(path.join(dir, current.file)), contentType: current.contentType, cacheSeconds: 86_400 };
        } catch { return { status: 404, body: { error: 'no picture' } }; }
      }
      return { status: 404, body: { error: 'not found' } };
    },
  };
}

export default createApodServer();
