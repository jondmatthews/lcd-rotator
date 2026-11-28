// Small inline SVG icons (no icon fonts: the page must work offline on the LAN).
import { html } from 'htm/preact';

const PATHS = {
  prev: 'M18 6 10 12l8 6V6ZM6 6v12',
  next: 'M6 6l8 6-8 6V6ZM18 6v12',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5v14l12-7L7 5Z',
  chevron: 'm9 6 6 6-6 6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  check: 'm5 12.5 4.5 4.5L19 7',
  alert: 'M12 8v5M12 16.5v.01M10.3 3.9 2.6 17.3A2 2 0 0 0 4.3 20.3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  x: 'M6 6l12 12M18 6 6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  skip: 'M5 6l8 6-8 6V6ZM13 6l8 6-8 6V6Z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon(p: { name: IconName; size?: number; class?: string }) {
  const s = p.size ?? 20;
  const filled = p.name === 'play' || p.name === 'prev' || p.name === 'next';
  return html`<svg class=${`icon ${p.class ?? ''}`} width=${s} height=${s} viewBox="0 0 24 24" aria-hidden="true"
    fill=${filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d=${PATHS[p.name]} /></svg>`;
}

/** The brand mark: a small screen with a rotation arc. */
export function Mark() {
  return html`<svg class="mark" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <rect x="2.5" y="5" width="19" height="12" rx="2.5" />
    <path d="M9 20.5h6" />
    <path d="M9.5 11a2.5 2.5 0 1 1 1 2" />
  </svg>`;
}
