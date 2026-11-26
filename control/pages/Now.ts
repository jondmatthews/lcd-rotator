import { html } from 'htm/preact';
import { useState } from 'preact/hooks';
import { api, type LogEntry, type SlideTypeInfo } from '../api.ts';
import { usePoll } from '../hooks.ts';

export function Now() {
  const state = usePoll(() => api.getState(), 2000);
  const types = usePoll(() => api.getSlideTypes(), 60_000);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [since, setSince] = useState(0);
  const [busy, setBusy] = useState(false);
  usePoll(async () => {
    const fresh = await api.getLogs(since);
    if (fresh.length) {
      setLogs((old) => [...fresh.reverse(), ...old].slice(0, 20));
      setSince(Math.max(since, ...fresh.map((l) => l.at)));
    }
    return fresh.length;
  }, 2000, [since]);

  const s = state.data;
  const device = s?.clients.find((c) => c.role === 'device');
  const cur = s?.current;
  const inst = cur?.slideId ? s?.config.slides.find((x) => x.id === cur.slideId) : undefined;
  const typeName = (t: string) => types.data?.find((x: SlideTypeInfo) => x.type === t)?.name ?? t;
  const showing = !cur ? '—' : cur.slideId === null ? 'Nothing to show' : inst ? typeName(inst.type) : cur.slideId;

  const send = async (name: 'prev' | 'next' | 'pause' | 'resume') => {
    setBusy(true);
    try { await api.command({ name }); state.reload(); } finally { setBusy(false); }
  };

  return html`
    ${state.error && html`<div class="error-banner">${state.error}</div>`}
    <div class="card">
      <h2>On the LCD</h2>
      <div class="row spread">
        <div>
          <div class="big" data-testid="showing">${showing}</div>
          <div class="muted">${cur ? (cur.paused ? 'Paused' : 'Rotating') : 'No status yet'}${cur?.fpsLimit ? html` · ${cur.fpsLimit} fps` : ''}</div>
        </div>
        <span class=${`pill ${device ? 'ok' : 'bad'}`} data-testid="device">${device ? 'LCD connected' : 'LCD not connected'}</span>
      </div>
      <div class="row" style="margin-top:14px">
        <button onClick=${() => send('prev')} disabled=${busy}>Prev</button>
        ${cur?.paused
          ? html`<button class="primary" data-testid="resume" onClick=${() => send('resume')} disabled=${busy}>Resume</button>`
          : html`<button class="primary" data-testid="pause" onClick=${() => send('pause')} disabled=${busy}>Pause</button>`}
        <button onClick=${() => send('next')} disabled=${busy}>Next</button>
      </div>
    </div>
    <div class="card">
      <h2>Recent logs</h2>
      <div class="logs">
        ${logs.length === 0 && html`<div class="muted">Nothing yet.</div>`}
        ${logs.map((l) => html`<div class=${l.level}>${new Date(l.at).toLocaleTimeString()} [${l.role}] ${l.msg}${l.data === undefined ? '' : ' ' + JSON.stringify(l.data)}</div>`)}
      </div>
    </div>`;
}
