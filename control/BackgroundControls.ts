// A theme's background image controls: thumbnail, upload/replace, remove (styled confirm) and brightness/blur
// sliders that save when released. Used on each theme's card.
import { html } from 'htm/preact';
import { useEffect, useState } from 'preact/hooks';
import type { Api } from './api.ts';
import { ConfirmDialog } from './ui.ts';
import { BG_LIMITS, type Background } from '../shared/protocol.ts';
import type { Theme } from '../shared/themes.ts';

/** One theme's background: thumbnail, upload/replace, remove, and brightness/blur sliders that save on release. */
export function BackgroundControls(p: { theme: Theme; name: string; bg: Background | null; api: Api; onSaved(): void; onError(e: unknown): void }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [draft, setDraft] = useState<{ brightness: number; blur: number } | null>(null);   // while dragging
  useEffect(() => { setDraft(null); }, [p.bg?.file, p.bg?.brightness, p.bg?.blur]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); p.onSaved(); } catch (e) { p.onError(e); } finally { setBusy(false); }
  };
  const upload = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (file) void run(() => p.api.putBackground(p.theme, file));
    input.value = '';   // choosing the same file again still uploads
  };
  const values = draft ?? (p.bg ? { brightness: p.bg.brightness, blur: p.bg.blur } : null);
  const slider = (key: 'brightness' | 'blur', label: string, shown: string, min: number, max: number, value: number, toStored: (v: number) => number) => {
    const id = `bg-${p.theme}-${key}`;
    return html`<div class="bg-slider">
      <label for=${id}>${label}</label>
      <input type="range" id=${id} name=${key} min=${min} max=${max} step="1" value=${value} disabled=${busy}
        onInput=${(e: Event) => setDraft({ ...values!, [key]: toStored(Number((e.currentTarget as HTMLInputElement).value)) })}
        onChange=${(e: Event) => { const v = toStored(Number((e.currentTarget as HTMLInputElement).value)); void run(() => p.api.patchBackground(p.theme, { [key]: v })); }} />
      <output for=${id} class="num">${shown}</output>
    </div>`;
  };
  return html`<div class="bg-row" data-bg-theme=${p.theme}>
    <div class="bg-thumb">${p.bg ? html`<img src=${`/media/backgrounds/${p.bg.file}`} alt=${`${p.name} background`} loading="lazy" />` : html`<span class="faint">No image</span>`}</div>
    <div class="bg-body">
      <div class="bg-head">
        <div class="bg-status">${p.bg ? 'Dimmed behind every slide' : 'None: plain black'}</div>
        <span class="bg-actions">
          <label class=${`btn sm${busy ? ' is-busy' : ''}`}>${busy ? 'Saving…' : p.bg ? 'Replace' : 'Upload'}
            <input type="file" class="sr-only" accept="image/jpeg,image/png,image/webp" disabled=${busy} onChange=${upload} /></label>
          ${p.bg && html`<button type="button" class="btn sm ghost danger" disabled=${busy} onClick=${() => setConfirming(true)}>Remove</button>`}
        </span>
      </div>
      ${values && html`<div class="bg-sliders">
        ${slider('brightness', 'Brightness', `${Math.round(values.brightness * 100)}%`, BG_LIMITS.brightness[0] * 100, BG_LIMITS.brightness[1] * 100, Math.round(values.brightness * 100), (v) => v / 100)}
        ${slider('blur', 'Blur', `${values.blur} px`, BG_LIMITS.blur[0], BG_LIMITS.blur[1], values.blur, (v) => v)}
      </div>`}
    </div>
    <${ConfirmDialog} open=${confirming} danger=${true} title=${`Remove the ${p.name} background?`} confirmLabel="Remove"
      onCancel=${() => setConfirming(false)}
      onConfirm=${() => { setConfirming(false); void run(() => p.api.deleteBackground(p.theme)); }}>
      The LCD goes back to plain black for this theme. You can upload another image any time.
    <//>
  </div>`;
}
