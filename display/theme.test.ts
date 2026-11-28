import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { applyTheme } from './theme.ts';

test('applyTheme sets #app[data-theme] and falls back to instrument for unknown values', async () => {
  const win = new Window();
  const el = win.document.createElement('div') as unknown as HTMLElement;
  assert.equal(applyTheme(el, 'signal'), 'signal');
  assert.equal(el.dataset.theme, 'signal');
  assert.equal(applyTheme(el, 'neon'), 'instrument');
  assert.equal(el.dataset.theme, 'instrument');
  assert.equal(applyTheme(el, undefined), 'instrument');
  assert.equal(el.dataset.theme, 'instrument');
  await win.happyDOM.close();
});

test('every theme has a description for its card', async () => {
  const { THEMES } = await import('../shared/themes.ts');
  for (const t of THEMES) assert.ok(t.description.trim(), `${t.id} has no description`);
});

test('the theme list and display/main.css stay in step', async () => {
  const fs = await import('node:fs');
  const { THEMES, DEFAULT_THEME } = await import('../shared/themes.ts');
  const css = fs.readFileSync(new URL('./main.css', import.meta.url), 'utf8');
  const blocks = [...css.matchAll(/#app\[data-theme="([^"]+)"\]\s*\{/g)].map((m) => m[1]);
  for (const t of THEMES) {
    if (t.id === DEFAULT_THEME) continue;   // the default's values are the base #app block
    assert.equal(blocks.filter((b) => b === t.id).length, 1, `${t.id} needs one #app[data-theme="${t.id}"] block in main.css`);
  }
  for (const b of blocks) assert.ok(THEMES.some((t) => t.id === b), `main.css styles "${b}", which isn't in THEMES`);
});

// ---- more themes (2026-11-28) ----
test('the eleven new themes are listed after Instrument and Signal', async () => {
  const { THEMES } = await import('../shared/themes.ts');
  assert.deepEqual(THEMES.map((t) => t.id), ['instrument', 'signal', 'graphite', 'mono', 'slate', 'daylight', 'blueprint', 'swiss', 'glass',
    'editorial', 'synthwave', 'phosphor', 'watch']);
});

test('applyTheme also sets the layout family the slides key on', async () => {
  const win = new Window();
  const el = win.document.createElement('div') as unknown as HTMLElement;
  for (const [theme, layout] of [['instrument', 'rings'], ['signal', 'panels'], ['blueprint', 'panels'], ['mono', 'rings'], ['neon', 'rings']] as const) {
    applyTheme(el, theme);
    assert.equal(el.dataset.layout, layout, theme);
  }
  await win.happyDOM.close();
});

// WCAG relative luminance of #rgb / #rrggbb
const lum = (hex: string) => {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };

test('every theme keeps its text colours at least 4.5:1 on its background', async () => {
  const fs = await import('node:fs');
  const { THEMES, DEFAULT_THEME } = await import('../shared/themes.ts');
  const css = fs.readFileSync(new URL('./main.css', import.meta.url), 'utf8');
  const block = (sel: RegExp) => css.match(sel)?.[1] ?? '';
  const vars = (body: string) => Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => [m[1], m[2]]));
  const base = vars(block(/#app\s*\{([^}]*)\}/));
  for (const t of THEMES) {
    const v = t.id === DEFAULT_THEME ? base : { ...base, ...vars(block(new RegExp(`#app\\[data-theme="${t.id}"\\]\\s*\\{([^}]*)\\}`))) };
    for (const k of ['fg', 'muted', 'faint']) {
      const c = contrast(v[k]!, v.bg!);
      assert.ok(c >= 4.5, `${t.id}: --${k} ${v[k]} on --bg ${v.bg} is ${c.toFixed(2)}:1`);
    }
  }
});

test('slides key their alternative layout on data-layout, never on a theme name', async () => {
  const fs = await import('node:fs');
  for (const f of ['../slides/clock-weather/display.ts', '../slides/system-stats/display.ts']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!src.includes('[data-theme='), `${f} still keys on a theme name`);
    assert.ok(src.includes('[data-layout="panels"]'), `${f} has no panels layout`);
  }
});

// ---- review fixes ----
test('a background photo replaces the theme backdrop (decor hidden while a photo is on)', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('./main.css', import.meta.url), 'utf8');
  assert.match(css, /#app:has\(\.bg-layer\[data-on\]\)\s+\.decor\s*\{[^}]*opacity:\s*0/);
});

test('text stays at least 4.5:1 on every colour of a theme backdrop gradient, not just --bg', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('./main.css', import.meta.url), 'utf8');
  const vars = (body: string) => Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{3,6})\b/g)].map((m) => [m[1], m[2]]));
  const base = vars(css.match(/#app\s*\{([^}]*)\}/)![1]!);
  for (const m of css.matchAll(/#app\[data-theme="([^"]+)"\] \.decor \{([^}]*)\}/g)) {
    const [, id, body] = m;
    const v = { ...base, ...vars(css.match(new RegExp(`#app\\[data-theme="${id}"\\]\\s*\\{([^}]*)\\}`))![1]!) };
    for (const stop of body!.match(/#[0-9a-fA-F]{3,6}\b/g) ?? []) {
      for (const k of ['fg', 'muted', 'faint']) {
        const c = contrast(v[k]!, stop);
        assert.ok(c >= 4.5, `${id}: --${k} ${v[k]} on backdrop ${stop} is ${c.toFixed(2)}:1`);
      }
    }
  }
});

test('the partly-cloudy icon occludes with the panel colour when a theme has one', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../slides/clock-weather/display.ts', import.meta.url), 'utf8');
  assert.match(src, /\.cw-occlude \{ fill: var\(--occlude, var\(--bg\)\); \}/);
});

test('themeTone: daylight and watch are light; everything else (and unknown) dark', async () => {
  const { themeTone } = await import('../shared/themes.ts');
  assert.equal(themeTone('daylight'), 'light');
  assert.equal(themeTone('watch'), 'light');
  assert.equal(themeTone('signal'), 'dark');
  assert.equal(themeTone('neon'), 'dark');
});
