// Shared bits of control-page UI: notices and empty states.
import { html } from 'htm/preact';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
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

let dialogSeq = 0;

/**
 * An in-page confirmation (never the browser's confirm()). A bottom sheet on phones, centered on
 * desktop. Escape or a tap on the backdrop cancels; the safe action (Cancel) has focus.
 */
export function ConfirmDialog(p: {
  open: boolean;
  title: string;
  confirmLabel: string;
  danger?: boolean;
  /** the confirm button can't be pressed yet (still loading, or nothing to do) */
  confirmDisabled?: boolean;
  /** a third choice, between Cancel and confirm */
  extra?: { label: string; onClick(): void };
  children?: ComponentChildren;
  onConfirm(): void;
  onCancel(): void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useRef(`dlg-title-${++dialogSeq}`).current;
  useEffect(() => {
    if (!p.open) return;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); p.onCancel(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [p.open]);
  if (!p.open) return null;
  return html`<div class="modal-backdrop" onClick=${(e: MouseEvent) => { if (e.target === e.currentTarget) p.onCancel(); }}>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby=${titleId}>
      <h2 class="modal-title" id=${titleId}>${p.title}</h2>
      ${p.children && html`<div class="modal-body">${p.children}</div>`}
      <div class="modal-actions">
        <button type="button" class="btn" data-cancel ref=${cancelRef} onClick=${p.onCancel}>Cancel</button>
        ${p.extra && html`<button type="button" class="btn" data-extra onClick=${p.extra.onClick}>${p.extra.label}</button>`}
        <button type="button" class=${`btn ${p.danger ? 'danger solid' : 'primary'}`} data-confirm disabled=${p.confirmDisabled ?? false}
          onClick=${p.onConfirm}>${p.confirmLabel}</button>
      </div>
    </div>
  </div>`;
}

/**
 * A small in-page menu: a trigger button and a popover of items. Escape or a click elsewhere closes it; picking
 * an item closes it. `items` is rendered lazily, so it can depend on state at open time.
 */
export function Menu(p: {
  label: ComponentChildren;
  ariaLabel?: string;
  triggerClass?: string;
  align?: 'left' | 'right';
  items: () => ComponentChildren;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  return html`<div class="menu" ref=${ref}>
    <button type="button" class=${p.triggerClass ?? 'btn sm ghost'} aria-label=${p.ariaLabel} aria-haspopup="menu" aria-expanded=${open}
      onClick=${() => setOpen(!open)}>${p.label}</button>
    ${open && html`<div class=${`menu-pop ${p.align ?? 'right'}`} role="menu" onClick=${(e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('[role="menuitem"]')) setOpen(false);
    }}>${p.items()}</div>`}
  </div>`;
}
