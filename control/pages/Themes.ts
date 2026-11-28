// Themes: one card per theme with a live preview (the real display in preview mode, scaled into the card),
// Active / Use this theme, and that theme's background. Nothing here assumes how many themes there are.
import { html } from 'htm/preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { api as defaultApi, type Api } from '../api.ts';
import { usePoll } from '../hooks.ts';
import { BackgroundControls } from '../BackgroundControls.ts';
import { Notice, explain } from '../ui.ts';
import type { Background } from '../../shared/protocol.ts';
import { THEMES, type Theme } from '../../shared/themes.ts';

const PANEL_W = 1256;

/**
 * Whether an element is on screen (within a margin). Each preview runs a whole display, so with many themes only
 * the visible ones run. Without IntersectionObserver everything counts as visible.
 */
function useOnScreen(el: { current: Element | null }): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !el.current) return;
    // the last entry is the current state (a fast scroll can queue [in, out])
    const io = new IntersectionObserver((entries) => setSeen(entries[entries.length - 1]!.isIntersecting), { rootMargin: '200px 0px' });
    io.observe(el.current);
    return () => io.disconnect();
  }, []);
  return seen;
}

/** The real display in preview mode, scaled to the card's width; it runs only while the card is on screen. */
function Preview(p: { theme: Theme; name: string; frame: { current: HTMLIFrameElement | null } }) {
  const box = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(box);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => el.style.setProperty('--preview-scale', String(el.clientWidth / PANEL_W || 0.25));
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return html`<div class="theme-preview" ref=${box}>
    ${onScreen && html`<iframe ref=${p.frame} src=${`/display/thumb.html?theme=${encodeURIComponent(p.theme)}`} title=${`${p.name} preview`}
      tabindex="-1" scrolling="no"></iframe>`}
  </div>`;
}

function ThemeCard(p: {
  theme: { id: Theme; name: string; description: string }; active: boolean; bg: Background | null; api: Api;
  onUse(): void; onSaved(): void; onError(e: unknown): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const refreshPreview = () => {
    try { frame.current?.contentWindow?.postMessage({ t: 'refresh' }, '*'); } catch { /* the 4 s poll catches up */ }
  };
  return html`<section class="card flush theme-card" data-theme-card=${p.theme.id} aria-label=${`${p.theme.name} theme`}>
    <${Preview} theme=${p.theme.id} name=${p.theme.name} frame=${frame} />
    <div class="theme-info">
      <div class="theme-head">
        <h2 class="theme-name">${p.theme.name}</h2>
        ${p.active
          ? html`<span class="pill accent">Active</span>`
          : html`<button type="button" class="btn sm primary" onClick=${p.onUse}>Use this theme</button>`}
      </div>
      <p class="theme-desc">${p.theme.description}</p>
    </div>
    <div class="theme-bg">
      <span class="eyebrow">Background</span>
      <${BackgroundControls} theme=${p.theme.id} name=${p.theme.name} bg=${p.bg} api=${p.api}
        onSaved=${() => { p.onSaved(); refreshPreview(); }} onError=${p.onError} />
    </div>
  </section>`;
}

export function Themes(props: { apiImpl?: Api; pollMs?: number; themes?: readonly { id: Theme; name: string; description: string }[] }) {
  const api = props.apiImpl ?? defaultApi;
  const themes = props.themes ?? THEMES;
  const state = usePoll(() => api.getState(), props.pollMs ?? 5000);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<Theme | null>(null);   // shows the choice at once, before the poll catches up
  const active = choosing ?? state.data?.config.prefs.theme ?? null;
  const onError = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const use = async (id: Theme) => {
    setChoosing(id);
    try { await api.patchPrefs({ theme: id }); setError(null); state.reload(); }
    catch (e) { onError(e); }
    finally { setChoosing(null); }
  };
  return html`<div class="page wide">
    ${(error ?? state.error) && html`<${Notice}>${explain((error ?? state.error)!)}<//>`}
    <p class="lead">A theme styles every slide on the LCD. Each preview runs your slides with live readings.</p>
    <div class="theme-grid">
      ${themes.map((t) => html`<${ThemeCard} key=${t.id} theme=${t} active=${active === t.id} api=${api}
        bg=${state.data?.config.backgrounds?.[t.id] ?? null}
        onUse=${() => void use(t.id)}
        onSaved=${() => { setError(null); state.reload(); }}
        onError=${onError} />`)}
    </div>
  </div>`;
}
