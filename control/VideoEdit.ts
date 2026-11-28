// Editing one video: title, framing, and how much of it plays on each visit. The converted file plays here
// (desktop browsers) so start and end points can be picked by watching; phones that can't play VP9 type times.
import { html } from 'htm/preact';
import { useRef, useState } from 'preact/hooks';
import type { Api } from './api.ts';
import { floorTenth, formatTime, parseTime } from './time.ts';
import type { PlayMode } from '../shared/protocol.ts';
import type { VideoFit, VideoInfo, VideoPatch } from '../shared/videos.ts';

const MODES: { value: PlayMode; label: string }[] = [
  { value: 'full', label: 'The whole video' },
  { value: 'segment', label: 'From a start to an end' },
  { value: 'duration', label: 'A number of seconds' },
];

export function VideoEdit(p: { video: VideoInfo; api: Api; canPlay: boolean; onSaved(): void; onClose(): void }) {
  const v = p.video;
  const [title, setTitle] = useState(v.title);
  const [fit, setFit] = useState<VideoFit>(v.fit);
  const [mode, setMode] = useState<PlayMode>(v.mode);
  const [start, setStart] = useState(formatTime(v.startSec));
  // Offered times are rounded down: rounding 19.97 s up to "0:20" would be refused as past the end.
  const [end, setEnd] = useState(v.endSec !== null ? formatTime(v.endSec) : v.durationSec ? formatTime(floorTenth(v.durationSec)) : '');
  const [playSec, setPlaySec] = useState(String(v.playSec));
  const [random, setRandom] = useState(v.random);
  const [resume, setResume] = useState(v.resume);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);

  const here = () => formatTime(floorTenth(player.current?.currentTime ?? 0));
  const preview = () => {
    const el = player.current;
    const s = parseTime(start);
    if (!el || s === null) return;
    const e = mode === 'segment' ? parseTime(end) : mode === 'duration' ? s + Number(playSec) : null;
    stopAt.current = e;
    el.currentTime = s;
    void el.play().catch(() => {});
  };
  const onTime = () => {
    const el = player.current;
    if (el && stopAt.current !== null && el.currentTime >= stopAt.current) { el.pause(); stopAt.current = null; }
  };

  const save = async () => {
    const patch: VideoPatch = {};
    if (title.trim() !== v.title) patch.title = title.trim();
    if (fit !== v.fit) patch.fit = fit;
    if (mode !== v.mode) patch.mode = mode;
    if (mode === 'segment' || (mode === 'duration' && !random)) {
      const s = parseTime(start);
      if (s === null) { setError('Times look like 1:23 or 83.'); return; }
      if (s !== v.startSec) patch.startSec = s;
    }
    if (mode === 'segment') {
      const e = parseTime(end);
      if (e === null) { setError('Times look like 1:23 or 83.'); return; }
      if (e !== v.endSec) patch.endSec = e;
    }
    if (mode === 'duration') {
      const n = Number(playSec);
      if (!Number.isInteger(n)) { setError('Seconds must be a whole number.'); return; }
      if (n !== v.playSec) patch.playSec = n;
      if (random !== v.random) patch.random = random;
    }
    if (mode !== 'duration' && v.random) patch.random = false;
    if (mode !== 'duration' && resume !== v.resume) patch.resume = resume;
    if (mode === 'duration' && v.resume) patch.resume = false;
    if (!Object.keys(patch).length) { p.onClose(); return; }
    setSaving(true);
    try {
      await p.api.patchVideo(v.id, patch);
      setError(null);
      p.onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setSaving(false); }
  };

  const timeInput = (field: 'startSec' | 'endSec', value: string, set: (s: string) => void, label: string) =>
    html`<label class="field"><span class="field-label">${label}</span>
      <input type="text" inputmode="decimal" data-field=${field} value=${value} placeholder="0:00"
        onInput=${(e: Event) => set((e.target as HTMLInputElement).value)} /></label>`;

  return html`<div class="video-edit">
    ${v.file && (p.canPlay
      ? html`<div class="video-player">
          <video ref=${player} src=${`/media/videos/${v.file}`} controls muted playsinline preload="metadata" onTimeUpdate=${onTime}></video>
          <div class="player-actions">
            ${mode !== 'full' && html`<button type="button" class="btn sm" onClick=${() => setStart(here())} disabled=${mode === 'duration' && random}>Set start here</button>`}
            ${mode === 'segment' && html`<button type="button" class="btn sm" onClick=${() => setEnd(here())}>Set end here</button>`}
            ${mode !== 'full' && html`<button type="button" class="btn sm ghost" onClick=${preview}>Preview</button>`}
          </div>
        </div>`
      : html`<div class="field-hint">This browser can't play the preview — type the times instead.</div>`)}
    <div class="form">
      <label class="field"><span class="field-label">Title</span>
        <input type="text" data-field="title" value=${title} maxlength="120" onInput=${(e: Event) => setTitle((e.target as HTMLInputElement).value)} /></label>
      <fieldset class="field">
        <legend class="field-label">Framing</legend>
        <div class="seg">
          ${(['whole', 'fill'] as const).map((f) => html`<label class=${`seg-opt ${fit === f ? 'on' : ''}`}>
            <input type="radio" name=${`fit-${v.id}`} data-field="fit" value=${f} checked=${fit === f} onChange=${() => setFit(f)} />
            ${f === 'whole' ? 'Show whole video' : 'Fill screen'}</label>`)}
        </div>
        ${fit !== v.fit && html`<span class="field-hint">Changing this re-converts the video. The current version keeps playing until it's done.</span>`}
      </fieldset>
      <label class="field"><span class="field-label">Each visit plays</span>
        <select data-field="mode" value=${mode} onChange=${(e: Event) => setMode((e.target as HTMLSelectElement).value as PlayMode)}>
          ${MODES.map((m) => html`<option value=${m.value} selected=${m.value === mode}>${m.label}</option>`)}
        </select></label>
      ${mode === 'segment' && html`<div class="field-pair">${timeInput('startSec', start, setStart, 'Start')}${timeInput('endSec', end, setEnd, 'End')}</div>`}
      ${mode === 'duration' && html`<div class="field-pair">
        <label class="field"><span class="field-label">Seconds</span>
          <input type="number" inputmode="numeric" min="3" max="600" data-field="playSec" value=${playSec} onInput=${(e: Event) => setPlaySec((e.target as HTMLInputElement).value)} /></label>
        ${!random && timeInput('startSec', start, setStart, 'Starting at')}
      </div>
      <label class="field inline"><span class="field-label">Start at a random point each time</span>
        <input type="checkbox" class="switch" data-field="random" checked=${random} onChange=${(e: Event) => setRandom((e.target as HTMLInputElement).checked)} /></label>`}
      ${mode !== 'duration' && html`<label class="field inline"><span class="field-label">Continue across visits</span>
        <input type="checkbox" class="switch" data-field="resume" checked=${resume} onChange=${(e: Event) => setResume((e.target as HTMLInputElement).checked)} /></label>
      <span class="field-hint">Each visit plays up to the slide's Duration, then the next visit picks up where it stopped.</span>`}
    </div>
    ${error && html`<div class="field-error" role="alert">${error}</div>`}
    <div class="panel-actions">
      <span class="spacer"></span>
      <button type="button" class="btn ghost" onClick=${p.onClose}>Close</button>
      <button type="button" class="btn primary" onClick=${save} disabled=${saving}>Save</button>
    </div>
  </div>`;
}
