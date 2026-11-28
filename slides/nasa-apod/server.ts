// NASA Astronomy Picture of the Day (Plan 5): fetched once per APOD day (US Eastern), the image downloaded
// and kept on disk with its details, so the LCD never talks to NASA and a restart or an outage still shows
// the last picture. A video day falls back to the most recent picture (a few days back). When APOD has nothing
// usable (in Nov 2026 its service answered every date with the NASA website's logo), a picture from NASA's
// Image Library is used instead: one per day, from a rotating set of space topics.
import fs from 'node:fs';
import path from 'node:path';
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';

const LOOK_BACK_DAYS = 3;
const TOPICS = ['nebula', 'galaxy', 'aurora', 'earth from space', 'saturn', 'jupiter', 'hubble', 'webb telescope', 'mars surface', 'star cluster', 'milky way', 'solar flare'];
const RETRY_MS = 30 * 60_000;
const MAX_IMAGE = 25 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface Apod { date: string; title: string; explanation: string; credit: string | null; source: string; file: string; contentType: string; forDay: string }

/** APOD's broken answers: the NASA website's logo where the picture should be. */
const isPlaceholder = (e: Record<string, unknown>) => /\/assets\/images\/nasa-logo/i.test(String(e.url ?? '')) || e.title === 'NASA Science';
const plain = (html: string) => html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const dayNumber = (d: string) => Math.floor(Date.parse(`${d}T12:00:00Z`) / 86_400_000);

/** The APOD day: it turns over at midnight US Eastern. */
export function easternDate(t: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}
const dayBefore = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

export function createApodServer(o: { baseUrl?: string; libraryUrl?: string } = {}): SlideServerPart {
  const base = (o.baseUrl ?? 'https://api.nasa.gov').replace(/\/+$/, '');
  const library = (o.libraryUrl ?? 'https://images-api.nasa.gov').replace(/\/+$/, '');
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

  /** One APOD entry; `stop` when asking about other days won't help either (rate limit, NASA down). */
  async function entry(date: string | null): Promise<{ e: Record<string, unknown> | null; stop: boolean }> {
    const q = new URLSearchParams({ api_key: ctx!.secret('nasaKey') ?? 'DEMO_KEY' });
    if (date) q.set('date', date);
    let r: Response;
    try { r = await ctx!.fetch(`${base}/planetary/apod?${q}`, { signal: AbortSignal.timeout(10_000) }); }
    catch { return { e: null, stop: true }; }
    if (r.status === 429 || r.status >= 500) return { e: null, stop: true };
    if (!r.ok) return { e: null, stop: false };
    try { return { e: await r.json() as Record<string, unknown>, stop: false }; }
    catch { return { e: null, stop: true }; }   // not JSON: APOD is having trouble
  }

  /** Download a picture and make it current (the old file is removed). */
  async function save(url: string, meta: Omit<Apod, 'file' | 'contentType'>): Promise<void> {
    const img = await ctx!.fetch(url, { signal: AbortSignal.timeout(20_000) });
    const type = img.headers.get('content-type') ?? '';
    if (!img.ok || !/^image\//.test(type)) throw new Error(`the picture didn't download (HTTP ${img.status})`);
    const bytes = Buffer.from(await img.arrayBuffer());
    if (bytes.length > MAX_IMAGE) throw new Error('the picture is too large');
    const file = `${meta.date}${type.includes('png') ? '.png' : '.jpg'}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), bytes);
    const old = current;
    current = { ...meta, file, contentType: type };
    fs.writeFileSync(metaFile(), JSON.stringify(current));
    if (old && old.file !== file) fs.rmSync(path.join(dir, old.file), { force: true });
  }

  /** Today's APOD, or the most recent usable one; false when APOD has nothing usable. */
  async function fromApod(today: string): Promise<boolean> {
    let date: string | null = null;
    for (let i = 0; i <= LOOK_BACK_DAYS; i++) {
      const { e, stop } = await entry(date);
      if (stop) return false;
      const d = e && typeof e.date === 'string' && DATE_RE.test(e.date) ? e.date : (date ?? today);
      if (e && e.media_type === 'image' && typeof e.url === 'string' && /^https:\/\//.test(e.url) && !isPlaceholder(e)) {
        // An older day (today's isn't posted yet, or was a video) is shown but looked at again later.
        const forDay = d === today ? today : '';
        if (current?.date === d && current.source === 'NASA APOD') { current = { ...current, forDay }; return true; }
        await save(e.url, { date: d, title: String(e.title ?? ''), explanation: String(e.explanation ?? ''),
          credit: typeof e.copyright === 'string' ? e.copyright.replace(/\s+/g, ' ').trim() : null, source: 'NASA APOD', forDay });
        return true;
      }
      date = dayBefore(d);   // a video, a placeholder, or no answer: look at the day before
    }
    return false;
  }

  /** A picture from NASA's Image Library, the same one all day: a topic and an item chosen by the date. */
  async function fromLibrary(today: string): Promise<void> {
    const n = dayNumber(today);
    const topic = TOPICS[n % TOPICS.length]!;
    const r = await ctx!.fetch(`${library}/search?${new URLSearchParams({ q: topic, media_type: 'image', page_size: '100' })}`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`NASA's image library answered HTTP ${r.status}`);
    const items = (((await r.json()) as { collection?: { items?: unknown[] } }).collection?.items ?? []).filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
    if (!items.length) throw new Error("NASA's image library had nothing");
    for (let k = 0; k < Math.min(5, items.length); k++) {
      const it = items[(n * 7 + k) % items.length]!;
      const data = (Array.isArray(it.data) ? it.data[0] : null) as Record<string, unknown> | null;
      if (!data || typeof it.href !== 'string') continue;
      try {
        const href = it.href.replace(/^http:\/\//, 'https://');
        const files = await (await ctx!.fetch(href, { signal: AbortSignal.timeout(10_000) })).json() as unknown;
        // The library lists http:// links; the same files are served over https.
        const list = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && /^https?:\/\/.*\.jpe?g$/i.test(f)).map((f) => f.replace(/^http:\/\//, 'https://')) : [];
        const pick = list.find((f) => /~large\.jpe?g$/i.test(f)) ?? list.find((f) => /~medium\.jpe?g$/i.test(f)) ?? list.find((f) => /~orig\.jpe?g$/i.test(f));
        if (!pick) continue;
        const date = typeof data.date_created === 'string' && DATE_RE.test(data.date_created.slice(0, 10)) ? data.date_created.slice(0, 10) : today;
        const who = typeof data.photographer === 'string' ? data.photographer : typeof data.center === 'string' ? `NASA/${data.center}` : 'NASA';
        await save(pick, { date, title: plain(String(data.title ?? '')), explanation: plain(String(data.description ?? '')), credit: who, source: 'NASA Image Library', forDay: today });
        return;
      } catch { /* that one didn't work out: try the next */ }
    }
    throw new Error("no usable picture in NASA's image library");
  }

  async function refresh(today: string): Promise<void> {
    lastTry = ctx!.now();
    if (!(await fromApod(today))) await fromLibrary(today);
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
        return { status: 200, body: { date, title, explanation, credit, source: current.source ?? 'NASA APOD', image: `/image?d=${date}` } };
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
