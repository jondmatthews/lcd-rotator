// The theme's background image: two stacked layers under the slides so a new image cross-fades in (CSS does
// the 400 ms fade). Brightness is the layer's opacity and blur a CSS filter, both live from the sliders. The
// layer reaches 2x the blur past each edge so the blur doesn't leave a dark rim. Nothing here runs per frame.
import type { Background } from '../shared/protocol.ts';
import type { Logger } from './log.ts';

export function bgLayerStyle(bg: Background, serverUrl: string): { image: string; opacity: string; filter: string; inset: string } {
  return {
    image: `url("${serverUrl}/media/backgrounds/${bg.file}")`,
    opacity: String(bg.brightness),
    filter: `blur(${bg.blur}px)`,
    inset: `${-(bg.blur * 2)}px`,   // "-12px"; "0px" (not "-0px") without blur
  };
}

/** Resolves once the image has loaded (so a layer never fades in half-drawn); rejects if it can't. */
export function preloadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(`couldn't load ${url}`));
    img.src = url;
  });
}

export function createBackground(root: HTMLElement, opts: { serverUrl: string; preload(url: string): Promise<void>; log: Logger }): { apply(bg: Background | null): void } {
  const doc = root.ownerDocument;
  const layers = [0, 1].map(() => {
    const el = doc.createElement('div');
    el.className = 'bg-layer';
    el.setAttribute('aria-hidden', 'true');
    return el;
  });
  root.insertBefore(layers[1]!, root.firstChild);
  root.insertBefore(layers[0]!, layers[1]!);

  let shown: { layer: HTMLElement; file: string } | null = null;
  let pending: { file: string; bg: Background } | null = null;
  let request = 0;   // only the newest apply may switch layers

  const style = (layer: HTMLElement, bg: Background) => {
    const s = bgLayerStyle(bg, opts.serverUrl);
    layer.style.backgroundImage = s.image;
    layer.style.setProperty('--bg-opacity', s.opacity);
    layer.style.filter = s.filter;
    layer.style.inset = s.inset;
  };

  return {
    apply(bg) {
      if (!bg) {
        request++; pending = null; shown = null;
        for (const l of layers) l.removeAttribute('data-on');
        return;
      }
      if (shown && shown.file === bg.file) { request++; pending = null; style(shown.layer, bg); return; }
      if (pending && pending.file === bg.file) { pending.bg = bg; return; }   // same image still loading: just newer sliders
      const mine = ++request;
      const target = { file: bg.file, bg };
      pending = target;
      const url = bgLayerStyle(bg, opts.serverUrl).image.slice(5, -2);
      opts.preload(url).then(() => {
        if (mine !== request) return;
        const next = layers.find((l) => l !== shown?.layer)!;
        style(next, target.bg);
        next.setAttribute('data-on', '');
        for (const l of layers) if (l !== next) l.removeAttribute('data-on');
        shown = { layer: next, file: target.file };
        pending = null;
      }, (e: unknown) => {
        if (mine !== request) return;
        // Go black rather than leave the previous image up: after a theme switch that would be the wrong theme's.
        pending = null; shown = null;
        for (const l of layers) l.removeAttribute('data-on');
        opts.log.warn('background image failed to load', { url, error: e instanceof Error ? e.message : String(e) });
      });
    },
  };
}
