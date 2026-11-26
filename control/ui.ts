// Shared bits of control-page UI: notices and empty states.
import { html } from 'htm/preact';
import type { ComponentChildren } from 'preact';
import { Icon } from './icons.ts';

/** A calm one-line notice. Network failures read as "can't reach the server": say what to do. */
export function Notice(p: { kind?: 'error' | 'info'; children: ComponentChildren; action?: { label: string; run(): void } }) {
  const kind = p.kind ?? 'error';
  return html`<div class=${`notice ${kind}`} role=${kind === 'error' ? 'alert' : 'status'}>
    <${Icon} name=${kind === 'error' ? 'alert' : 'check'} size=${18} />
    <div class="notice-text">${p.children}</div>
    ${p.action && html`<button type="button" class="btn sm ghost" onClick=${p.action.run}>${p.action.label}</button>`}
  </div>`;
}

export function Empty(p: { title: string; children?: ComponentChildren }) {
  return html`<div class="empty"><div class="empty-title">${p.title}</div>${p.children && html`<div class="empty-body">${p.children}</div>`}</div>`;
}

/** Friendlier wording for the API's error strings. */
export function explain(error: string): string {
  if (/can't reach the server/.test(error)) return "Can't reach the LCD Rotator server on your Mac. Retrying…";
  return error;
}
