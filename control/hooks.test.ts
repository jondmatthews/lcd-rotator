import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { usePoll } from './hooks.ts';

const windows: Window[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });
const tick = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test('usePoll: an answer for the old deps that lands after they changed is dropped, and its loop stops', async () => {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win });
  const root = win.document.createElement('div');
  const pending: Record<string, (v: string) => void> = {};
  const calls: string[] = [];
  const seen: (string | null)[] = [];
  function View(p: { which: string }) {
    const r = usePoll(() => { calls.push(p.which); return new Promise<string>((res) => { pending[p.which] = res; }); }, 30, [p.which]);
    seen.push(r.data);
    return html`<b>${r.data}</b>`;
  }
  render(html`<${View} which="A" />`, root as any);
  await tick();
  render(html`<${View} which="B" />`, root as any);   // switch while A's fetch is out
  await tick();
  pending.B!('B data');
  await tick();
  pending.A!('A data');                               // A answers late
  await tick(300);
  assert.equal(root.textContent, 'B data');
  assert.ok(!seen.includes('A data'), 'the late answer never shows');
  assert.equal(calls.filter((c) => c === 'A').length, 1, 'the old loop never polls again');
  render(null, root as any);
});
