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
