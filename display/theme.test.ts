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
