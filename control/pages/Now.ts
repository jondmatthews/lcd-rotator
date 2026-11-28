import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api as defaultApi, type Api, type LogEntry, type SlideTypeInfo } from '../api.ts';
import { formatTime } from '../time.ts';
import { usePoll } from '../hooks.ts';
import { Icon } from '../icons.ts';
import { formatClock, formatDuration } from '../format.ts';
import { Empty, Notice, explain } from '../ui.ts';

/** The real display, scaled into the card, following whatever the LCD shows (/display/thumb.html?follow=1). */
function LivePreview() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => el.style.setProperty('--preview-scale', String(el.clientWidth / 1256 || 0.4));
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return html`<div class="theme-preview np-frame" ref=${box}>
    <iframe src="/display/thumb.html?follow=1" title="What the LCD shows" tabindex="-1" scrolling="no"></iframe>
  </div>`;
}

export function Now(p: { apiImpl?: Api; now?: () => number } = {}) {
  const api = p.apiImpl ?? defaultApi;
  const clock = p.now ?? Date.now;
  const state = usePoll(() => api.getState(), 2000);
  const types = usePoll(() => api.getSlideTypes(), 60_000);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [since, setSince] = useState(0);
  const [busy, setBusy] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);
  usePoll(async () => {
    const fresh = await api.getLogs(since);
    if (fresh.length) {
      setLogs((old) => [...fresh.reverse(), ...old].slice(0, 50));
      setSince(Math.max(since, ...fresh.map((l) => l.at)));
    }
    return fresh.length;
  }, 2000, [since]);

  const s = state.data;
  const device = s?.clients.find((c) => c.role === 'device');
  const cur = s?.current;
  const enabled = s?.config.slides.filter((x) => x.enabled) ?? [];
  const inst = cur?.slideId ? s?.config.slides.find((x) => x.id === cur.slideId) : undefined;
  const typeName = (t: string) => types.data?.find((x: SlideTypeInfo) => x.type === t)?.name ?? t;
  const showing = !cur ? (device ? 'No status yet' : 'Waiting for the LCD') : cur.slideId === null ? 'Nothing to show' : inst ? typeName(inst.type) : cur.slideId;
  const pos = inst ? enabled.findIndex((x) => x.id === inst.id) : -1;
  const upNext = pos >= 0 && enabled.length > 1 ? enabled[(pos + 1) % enabled.length] : undefined;
  const clock24h = s?.config.prefs.clock24h ?? false;
  const items = s?.config.playlists.flatMap((pl) => pl.items) ?? [];
  const playingTitle = cur?.videoId ? items.find((x) => x.id === cur.videoId)?.title : undefined;
  // On a video: where it is now (the LCD said where it was at `at`). Pause stops the rotation, not the video: it
  // keeps playing (and loops), and the LCD reports again at each loop.
  const video = cur?.video && inst?.type === 'video' ? cur.video : null;
  const vItem = video ? items.find((x) => x.id === video.id) : undefined;
  const nextItem = video?.nextId ? items.find((x) => x.id === video.nextId) : undefined;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!video) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [video?.id, cur?.at]);
  const posSec = video ? Math.min(video.endSec, Math.max(video.startSec, video.posSec + (clock() - cur!.at) / 1000)) : 0;
  const total = vItem?.durationSec || video?.endSec || 0;

  const send = async (name: 'prev' | 'next' | 'pause' | 'resume' | 'nextVideo') => {
    setBusy(true);
    try { await api.command({ name }); setCmdError(null); state.reload(); }
    catch (e) { setCmdError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const goto = async (slideId: string) => {
    try { await api.command({ name: 'goto', slideId }); setCmdError(null); state.reload(); }
    catch (e) { setCmdError(e instanceof Error ? e.message : String(e)); }
  };

  const errors = logs.filter((l) => l.level === 'error').length;
  const warnings = logs.filter((l) => l.level === 'warn').length;
  const error = cmdError ?? state.error;
  const heroState = !device ? 'off' : cur?.paused ? 'paused' : 'live';

  return html`<div class="page wide now">
    ${error && html`<${Notice}>${explain(error)}<//>`}

    <section class=${`card hero ${heroState} ${cur ? 'with-preview' : ''}`} aria-label="On the LCD">
      ${cur && (video && vItem
        ? html`<div class="theme-preview np-frame np-video">
            ${vItem.poster && html`<img class="np-poster" src=${`/media/videos/${vItem.poster}`} alt="" />`}
            <div class="np-overlay">
              <div class="np-title">${vItem.title}</div>
              <div class="np-progress"><div class="bar"><i style=${`width:${total ? Math.round((posSec / total) * 1000) / 10 : 0}%`}></i></div>
                <span class="num" data-testid="np-time">${formatTime(Math.floor(posSec))} / ${formatTime(Math.round(total))}</span></div>
            </div>
          </div>`
        : html`<${LivePreview} />`)}
      <div class="hero-top">
        <span class="eyebrow">On the LCD</span>
        <span class=${`pill ${device ? 'ok' : 'bad'}`} data-testid="device"><span class="dot"></span>${device ? 'LCD connected' : 'LCD not connected'}</span>
      </div>
      <div class=${`hero-title ${cur?.slideId ? '' : 'dim'}`} data-testid="showing">${showing}</div>
      ${playingTitle && html`<div class="hero-sub" data-testid="playing">Playing: ${playingTitle}</div>`}
      ${nextItem && html`<div class="hero-meta">Next video: <strong style="color:var(--text)">${nextItem.title}</strong></div>`}
      ${cur && html`<div class="hero-meta">
        ${cur.paused ? html`<span class="pill warn">Paused</span>` : html`<span>Rotating</span>`}
        ${pos >= 0 && html`<span class="sep">·</span><span class="num">${pos + 1} of ${enabled.length}</span>`}
        ${inst && !cur.paused && inst.type !== 'video' && html`<span class="sep">·</span><span class="num">${formatDuration(inst.durationSec)} on screen</span>`}
        ${cur.fpsLimit ? html`<span class="sep">·</span><span class="num">${cur.fpsLimit} fps</span>` : ''}
      </div>`}
      ${upNext && !cur?.paused && html`<div class="hero-meta">Up next <strong style="color:var(--text)">${typeName(upNext.type)}</strong></div>`}
      ${!device && html`<div class="hero-hint">Open iCUE and check that the LCD Rotator widget is on the screen. This page updates by itself.</div>`}
      <div class="transport">
        <button class="btn" onClick=${() => send('prev')} disabled=${busy} aria-label="Previous slide" title="Previous"><${Icon} name="prev" /></button>
        ${cur?.paused
          ? html`<button class=${`btn ${device ? 'primary' : ''}`} data-testid="resume" onClick=${() => send('resume')} disabled=${busy}><${Icon} name="play" />Resume</button>`
          : html`<button class=${`btn ${device ? 'primary' : ''}`} data-testid="pause" onClick=${() => send('pause')} disabled=${busy}><${Icon} name="pause" />Pause</button>`}
        <button class="btn" onClick=${() => send('next')} disabled=${busy} aria-label="Next slide" title="Next slide"><${Icon} name="next" /></button>
        ${video && html`<button class="btn" data-testid="skip-video" onClick=${() => send('nextVideo')} disabled=${busy} title="Next video in the playlist">
          <${Icon} name="skip" />Skip video</button>`}
      </div>
    </section>

    <section class="card flush" aria-label="Rotation">
      <div class="card-head"><span class="eyebrow">Rotation</span><a class="btn sm ghost" href="#/slides">Edit</a></div>
      ${s && enabled.length === 0 && html`<${Empty} title="Nothing in rotation">Turn on a slide on the <a href="#/slides">Slides</a> page.<//>`}
      <div class="rows">
        ${enabled.map((x, i) => {
          const on = x.id === cur?.slideId;
          return html`<button class=${`queue-item ${on ? 'current' : ''}`} onClick=${() => goto(x.id)} disabled=${on}
            title=${on ? 'On the LCD now' : 'Show this now'}>
            <span class="q-index">${i + 1}</span>
            <span class="q-name">${typeName(x.type)}</span>
            ${on ? html`<span class="pill accent">On screen</span>` : html`<span class="q-dur">${formatDuration(x.durationSec)}</span>`}
          </button>`;
        })}
      </div>
      ${enabled.length > 1 && html`<div class="queue-foot">Click a slide to show it now.</div>`}
    </section>

    <details class="card flush disclosure logs-card">
      <summary>
        <span class="title">Activity log</span>
        ${errors > 0 && html`<span class="pill bad">${errors} ${errors === 1 ? 'error' : 'errors'}</span>`}
        ${warnings > 0 && html`<span class="pill warn">${warnings} ${warnings === 1 ? 'warning' : 'warnings'}</span>`}
        <span class="chev"><${Icon} name="chevron" size=${18} /></span>
      </summary>
      <div class="disclosure-body">
        <div class="logs">
          ${logs.length === 0 && html`<div class="faint">Nothing yet.</div>`}
          ${logs.map((l) => html`<div class=${`log ${l.level}`}>
            <span class="t">${formatClock(new Date(l.at), clock24h, true)}</span><span class="lvl" title=${l.level}></span>
            <span class="m">${l.role === 'device' ? '' : html`<span class="faint">[${l.role}] </span>`}${l.msg}${l.data === undefined ? '' : html` <span class="faint">${JSON.stringify(l.data)}</span>`}</span>
          </div>`)}
        </div>
      </div>
    </details>
  </div>`;
}
