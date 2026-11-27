import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { ConfirmDialog } from './ui.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0)) await c(); });
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

async function mount(open: boolean) {
  const win = new Window();
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, KeyboardEvent: win.KeyboardEvent });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: string[] = [];
  render(html`<${ConfirmDialog} open=${open} title="Remove Clock & weather?" confirmLabel="Remove" danger=${true}
    onConfirm=${() => calls.push('confirm')} onCancel=${() => calls.push('cancel')}>It leaves the rotation when you save.<//>`, root as any);
  cleanup.push(async () => { render(null, root as any); await win.happyDOM.close(); });
  await tick(150);   // outside a browser Preact runs effects after a ~100 ms fallback
  const q = (sel: string) => root.querySelector(sel) as unknown as HTMLElement | null;
  return { win, root, calls, q };
}

test('closed dialog renders nothing', async () => {
  const { root } = await mount(false);
  assert.equal(root.innerHTML, '');
});

test('open dialog is an accessible modal with title, body and two actions', async () => {
  const { q } = await mount(true);
  const dlg = q('[role="dialog"]')!;
  assert.ok(dlg);
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  const labelId = dlg.getAttribute('aria-labelledby')!;
  assert.equal(q(`#${labelId}`)?.textContent, 'Remove Clock & weather?');
  assert.match(dlg.textContent ?? '', /leaves the rotation/);
  assert.equal(q('[data-confirm]')?.textContent?.trim(), 'Remove');
  assert.ok(q('[data-confirm]')!.classList.contains('danger'));
});

test('the safe action (Cancel) has focus when it opens', async () => {
  const { win, q } = await mount(true);
  assert.equal(win.document.activeElement, q('[data-cancel]') as unknown);
});

test('confirm and cancel buttons report', async () => {
  const { q, calls } = await mount(true);
  q('[data-confirm]')!.click();
  q('[data-cancel]')!.click();
  assert.deepEqual(calls, ['confirm', 'cancel']);
});

test('Escape and a backdrop tap cancel; a tap inside the dialog does not', async () => {
  const { win, q, calls } = await mount(true);
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  q('[role="dialog"]')!.click();
  q('.modal-backdrop')!.click();
  assert.deepEqual(calls, ['cancel', 'cancel']);
});

test('ConfirmDialog with extra shows three buttons and confirmDisabled disables confirm', async () => {
  const win = new Window();
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, KeyboardEvent: win.KeyboardEvent });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: string[] = [];
  render(html`<${ConfirmDialog} open=${true} title="Add?" confirmLabel="Add 0 videos" confirmDisabled=${true}
    extra=${{ label: 'Just this video', onClick: () => calls.push('extra') }}
    onConfirm=${() => calls.push('confirm')} onCancel=${() => calls.push('cancel')} />`, root as any);
  cleanup.push(async () => { render(null, root as any); await win.happyDOM.close(); });
  await tick(150);
  const buttons = [...root.querySelectorAll('.modal-actions button')].map((b) => b.textContent?.trim());
  assert.deepEqual(buttons, ['Cancel', 'Just this video', 'Add 0 videos']);
  const confirm = root.querySelector('[data-confirm]') as unknown as HTMLButtonElement;
  assert.equal(confirm.disabled, true);
  (root.querySelector('[data-extra]') as unknown as HTMLElement).click();
  assert.deepEqual(calls, ['extra']);
});
