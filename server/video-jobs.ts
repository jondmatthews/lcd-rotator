// The video job queue: one job at a time, in order. A job downloads (YouTube, when there's no original yet),
// converts into DATA_DIR/tmp, makes the poster, then moves both into DATA_DIR/media/videos under a name that
// changes with the content, so the LCD never plays a stale cached copy.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Store } from './store.ts';
import { convert as realConvert, makePoster as realMakePoster, OUT_H, OUT_W, readHead, sniffVideo, VideoError, type Container } from './video-tools.ts';
import { TITLE_MAX, type VideoInfo } from '../shared/videos.ts';

export interface JobTools {
  convert: typeof realConvert;
  makePoster: typeof realMakePoster;
  download(url: string, outDir: string, o: { signal?: AbortSignal; onProgress?(f: number): void }): Promise<{ file: string; title: string }>;
}
export interface ActiveJob { id: string; status: 'downloading' | 'converting'; progress: number }
export interface VideoJobs {
  addUpload(tmpFile: string, name: string, container: Container, playlistId?: string): VideoInfo;
  /** `title` (optional) is shown from the start and kept; without one the downloaded title replaces the link. */
  addYoutube(url: string, playlistId?: string, title?: string): VideoInfo;
  cancel(id: string): void;
  retry(id: string): void;
  reconvert(id: string): void;
  remove(id: string): void;
  active(): ActiveJob | null;
  idle(): Promise<void>;
  close(): void;
}

const PROGRESS_EVERY_MS = 250;
const INTERRUPTED = 'interrupted by a server restart';

export function videoDirs(dataDir: string) {
  return { media: path.join(dataDir, 'media', 'videos'), sources: path.join(dataDir, 'sources'), tmp: path.join(dataDir, 'tmp') };
}

const titleFromName = (name: string): string => {
  const base = path.basename(name).replace(/\.[^.]*$/, '').trim();
  return (base || 'Untitled video').slice(0, TITLE_MAX);
};

function sha12(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex').slice(0, 12);
}

export function createVideoJobs(o: {
  store: Store; dataDir: string; ffmpegPath: string; ffprobePath: string;
  tools?: Partial<JobTools>; onConfigChange(): void; log?(msg: string): void;
}): VideoJobs {
  const { store } = o;
  const dirs = videoDirs(o.dataDir);
  const tools: JobTools = {
    convert: o.tools?.convert ?? realConvert,
    makePoster: o.tools?.makePoster ?? realMakePoster,
    download: o.tools?.download ?? (async () => { throw new VideoError('YouTube downloads are not set up'); }),
  };
  const log = o.log ?? ((m: string) => console.log(`[videos] ${m}`));
  const queue: string[] = [];
  const requeue = new Set<string>();   // cancelled only to start again (framing changed mid-job)
  let running: (ActiveJob & { ac: AbortController }) | null = null;
  let closed = false;
  let waiters: (() => void)[] = [];

  // Start-up: nothing survives in tmp/; a job a restart cut short is failed (retryable); queued ones continue.
  fs.rmSync(dirs.tmp, { recursive: true, force: true });
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  for (const v of [...store.listVideos()].sort((a, b) => a.createdAt - b.createdAt)) {
    if (v.status === 'downloading' || v.status === 'converting') store.setVideoJob(v.id, { status: 'failed', error: INTERRUPTED });
    else if (v.status === 'queued') queue.push(v.id);
  }

  const sourceOf = (id: string): string | null => {
    const f = fs.readdirSync(dirs.sources).find((n) => n.startsWith(`${id}.`));
    return f ? path.join(dirs.sources, f) : null;
  };
  const removeTmp = (id: string) => {
    for (const n of fs.readdirSync(dirs.tmp)) if (n.startsWith(id)) fs.rmSync(path.join(dirs.tmp, n), { recursive: true, force: true });
  };
  const removeMedia = (...names: (string | null)[]) => {
    for (const n of names) if (n) fs.rmSync(path.join(dirs.media, n), { force: true });
  };
  const wake = () => {
    if (running || queue.length) return;
    const w = waiters;
    waiters = [];
    for (const f of w) f();
  };

  function enqueue(id: string): void {
    if (!queue.includes(id) && running?.id !== id) queue.push(id);
    pump();
  }

  function pump(): void {
    if (closed || running) return;
    const id = queue.shift();
    if (id === undefined) { wake(); return; }
    void runJob(id).finally(() => { running = null; pump(); });
  }

  async function runJob(id: string): Promise<void> {
    const v = store.getVideo(id);
    if (!v) return;
    const ac = new AbortController();
    running = { id, status: 'converting', progress: 0, ac };
    const job = running;
    let lastWrite = 0;
    const progress = (status: ActiveJob['status'], f: number, force = false) => {
      job.status = status;
      job.progress = f;
      const now = Date.now();
      if (force || now - lastWrite >= PROGRESS_EVERY_MS) { lastWrite = now; if (store.getVideo(id)) store.setVideoJob(id, { status, progress: f }); }
    };
    const check = () => { if (ac.signal.aborted) throw new VideoError('cancelled'); };
    try {
      let src = sourceOf(id);
      if (!src) {
        if (v.source !== 'youtube' || !v.sourceUrl) throw new VideoError('the original file is missing');
        progress('downloading', 0, true);
        const dlDir = path.join(dirs.tmp, `${id}-dl`);
        fs.mkdirSync(dlDir, { recursive: true });
        const dl = await tools.download(v.sourceUrl, dlDir, { signal: ac.signal, onProgress: (f) => progress('downloading', f) });
        check();
        if (!sniffVideo(readHead(dl.file))) throw new VideoError("the download isn't a video file this can read");
        src = path.join(dirs.sources, `${id}${path.extname(dl.file).toLowerCase() || '.bin'}`);
        fs.renameSync(dl.file, src);
        fs.rmSync(dlDir, { recursive: true, force: true });
        const now = store.getVideo(id);
        if (dl.title.trim() && now && now.title === v.sourceUrl) store.setVideoTitle(id, dl.title.trim().slice(0, TITLE_MAX));
      }
      const container = sniffVideo(readHead(src));
      if (!container) throw new VideoError("this isn't a video file this can read");
      progress('converting', 0, true);
      const fit = store.getVideo(id)?.fit ?? v.fit;
      const out = path.join(dirs.tmp, `${id}.webm`);
      const posterTmp = path.join(dirs.tmp, `${id}.jpg`);
      const info = await tools.convert(src, container, out, {
        ffmpegPath: o.ffmpegPath, ffprobePath: o.ffprobePath, fit, signal: ac.signal, onProgress: (f) => progress('converting', f),
      });
      check();
      await tools.makePoster(out, posterTmp, info.durationSec * 0.1, { ffmpegPath: o.ffmpegPath, signal: ac.signal });
      check();
      if (!store.getVideo(id)) throw new VideoError('cancelled');   // deleted meanwhile
      const hash = sha12(out);
      const file = `${id}-${hash}.webm`, poster = `${id}-${hash}.jpg`;
      fs.renameSync(out, path.join(dirs.media, file));
      fs.renameSync(posterTmp, path.join(dirs.media, poster));
      const bytes = fs.statSync(path.join(dirs.media, file)).size + fs.statSync(src).size;
      const { previous } = store.setVideoOutput(id, { file, poster, durationSec: info.durationSec, width: OUT_W, height: OUT_H, bytes });
      if (previous.file !== file) removeMedia(previous.file);
      if (previous.poster !== poster) removeMedia(previous.poster);
      store.setVideoJob(id, { status: 'ready', progress: 1, error: null });
      log(`ready: ${id} (${file})`);
      o.onConfigChange();
    } catch (e) {
      removeTmp(id);
      if (!store.getVideo(id)) return;   // removed while running
      if (requeue.delete(id)) { store.setVideoJob(id, { status: 'queued', progress: 0, error: null }); queue.push(id); return; }
      const msg = e instanceof VideoError ? e.message : 'conversion failed';
      if (!(e instanceof VideoError)) log(`job ${id} failed: ${e instanceof Error ? e.stack : String(e)}`);
      store.setVideoJob(id, { status: 'failed', error: msg });
    }
  }

  pump();   // carry on with anything queued before a restart

  return {
    addUpload(tmpFile, name, _container, playlistId) {
      const v = store.addVideo({ title: titleFromName(name), source: 'upload', sourceUrl: null, playlistId });
      const ext = (path.extname(name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/)?.[0]) ?? '.bin';
      fs.renameSync(tmpFile, path.join(dirs.sources, `${v.id}${ext}`));
      enqueue(v.id);
      return v;
    },
    addYoutube(url, playlistId, title) {
      // Until the download says otherwise the title is the link; a given title (a playlist import) is kept.
      const v = store.addVideo({ title: title?.trim().slice(0, TITLE_MAX).trim() || url, source: 'youtube', sourceUrl: url, playlistId });
      enqueue(v.id);
      return v;
    },
    cancel(id) {
      requeue.delete(id);
      if (running?.id === id) { running.ac.abort(); return; }
      const i = queue.indexOf(id);
      if (i >= 0) { queue.splice(i, 1); store.setVideoJob(id, { status: 'failed', error: 'cancelled' }); wake(); }
    },
    retry(id) {
      const v = store.getVideo(id);
      if (!v || v.status !== 'failed') return;
      store.setVideoJob(id, { status: 'queued', progress: 0, error: null });
      enqueue(id);
    },
    reconvert(id) {
      if (!store.getVideo(id) || queue.includes(id)) return;   // a queued job reads the framing when it starts
      if (running?.id === id) { requeue.add(id); running.ac.abort(); return; }
      store.setVideoJob(id, { status: 'queued', progress: 0, error: null });
      enqueue(id);
    },
    remove(id) {
      const v = store.getVideo(id);
      if (!v) return;
      const i = queue.indexOf(id);
      if (i >= 0) queue.splice(i, 1);
      requeue.delete(id);
      if (running?.id === id) running.ac.abort();
      store.deleteVideo(id);
      removeMedia(v.file, v.poster);
      const src = sourceOf(id);
      if (src) fs.rmSync(src, { force: true });
      removeTmp(id);
      o.onConfigChange();
      wake();
    },
    active: () => (running ? { id: running.id, status: running.status, progress: running.progress } : null),
    idle: () => new Promise<void>((resolve) => { waiters.push(resolve); wake(); }),
    close() {
      closed = true;
      queue.length = 0;
      running?.ac.abort();
      wake();
    },
  };
}
