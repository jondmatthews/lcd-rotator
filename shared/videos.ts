// Videos on the server and the control page: what a video is, and the rules for its play settings.
import type { PlayMode, PlaySettings } from './protocol.ts';

export type VideoStatus = 'queued' | 'downloading' | 'converting' | 'ready' | 'failed';
export type VideoFit = 'whole' | 'fill';
export interface VideoInfo extends PlaySettings {
  id: string;
  title: string;
  source: 'upload' | 'youtube';
  sourceUrl: string | null;
  status: VideoStatus;
  progress: number;
  error: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  /** the converted WebM; null until the first conversion succeeds (playable = file !== null) */
  file: string | null;
  poster: string | null;
  /** converted file + original */
  bytes: number;
  fit: VideoFit;
  createdAt: number;
}
export type VideoPatch = Partial<PlaySettings & { title: string; fit: VideoFit }>;

export const PLAY_DEFAULTS: PlaySettings = { mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false };
export const PLAY_SEC_LIMITS = [3, 600] as const;
export const TITLE_MAX = 120;
export const VIDEO_ID_RE = /^[0-9a-f]{10}$/;
export const MEDIA_FILE_RE = /^[0-9a-f]{10}-[0-9a-f]{12}\.(webm|jpg)$/;

const MODES: readonly PlayMode[] = ['full', 'segment', 'duration'];
const KEYS = new Set(['mode', 'startSec', 'endSec', 'playSec', 'random', 'resume', 'title', 'fit']);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Check a change to a video's title, framing or play settings against the video as it stands.
 * Returns the patch to apply (title trimmed; `random` switched off when leaving duration mode).
 * Values are refused, never clamped. `durationSec` null (not converted yet) skips the upper bounds.
 */
export function validateVideoPatch(patch: unknown, durationSec: number | null, current: PlaySettings & { title: string; fit: string }): VideoPatch {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('changes must be an object');
  const p = patch as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!KEYS.has(k)) throw new Error(`"${k}" can't be changed`);
  const out: VideoPatch = {};

  if ('title' in p) {
    const t = typeof p.title === 'string' ? p.title.trim() : '';
    if (t.length < 1 || t.length > TITLE_MAX) throw new Error(`title must be 1–${TITLE_MAX} characters`);
    out.title = t;
  }
  if ('fit' in p) {
    if (p.fit !== 'whole' && p.fit !== 'fill') throw new Error('framing (fit) must be "whole" or "fill"');
    out.fit = p.fit;
  }
  if ('mode' in p) {
    if (!MODES.includes(p.mode as PlayMode)) throw new Error('mode must be full, segment or duration');
    out.mode = p.mode as PlayMode;
  }
  if ('startSec' in p) {
    if (!isNum(p.startSec)) throw new Error('start must be a number of seconds');
    out.startSec = p.startSec;
  }
  if ('endSec' in p) {
    if (p.endSec !== null && !isNum(p.endSec)) throw new Error('end must be a number of seconds');
    out.endSec = p.endSec as number | null;
  }
  if ('playSec' in p) {
    const [lo, hi] = PLAY_SEC_LIMITS;
    if (!isNum(p.playSec) || !Number.isInteger(p.playSec) || p.playSec < lo || p.playSec > hi) throw new Error(`playSec must be a whole number of seconds from ${lo} to ${hi}`);
    out.playSec = p.playSec;
  }
  if ('random' in p) {
    if (typeof p.random !== 'boolean') throw new Error('random must be true or false');
    out.random = p.random;
  }
  if ('resume' in p) {
    if (typeof p.resume !== 'boolean') throw new Error('resume must be true or false');
    out.resume = p.resume;
  }

  // Check the settings as they'd stand after the change.
  const next = { ...current, ...out };
  if (current.random && next.mode !== 'duration' && !('random' in p)) { out.random = false; next.random = false; }
  if (current.resume && next.mode === 'duration' && !('resume' in p)) { out.resume = false; next.resume = false; }
  if (next.startSec < 0 || (durationSec !== null && next.startSec >= durationSec)) throw new Error('start must be within the video');
  if (next.mode === 'segment') {
    if (next.endSec === null || next.endSec <= next.startSec) throw new Error('end must be after the start');
    if (durationSec !== null && next.endSec > durationSec) throw new Error('end must be within the video');
  }
  if (next.random && next.mode !== 'duration') throw new Error('random start only works with the "play N seconds" mode');
  if (next.resume && next.mode === 'duration') throw new Error('continue across visits only works with "The whole video" or "From a start to an end"');
  return out;
}
