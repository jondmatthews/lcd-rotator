// Formatting for the LCD: whole numbers, big and short.
const DASH = '—';

const num = (v: string | null): number | null => {
  if (v === null || v.trim() === '') return null;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

export function formatTemp(value: string | null, units: string, pref: 'C' | 'F'): string {
  if (value === null || value.trim() === '') return DASH;
  const n = num(value);
  if (n === null) return value;   // non-numeric readings ("Charging") pass through
  const sourceIsF = /F/i.test(units);
  const c = sourceIsF ? ((n - 32) * 5) / 9 : n;
  const out = pref === 'F' ? (c * 9) / 5 + 32 : c;
  return `${Math.round(out)}°`;
}

export function formatPercent(value: string | null): string {
  const n = num(value);
  return n === null ? DASH : `${Math.round(n)}%`;
}

export function formatRpm(value: string | null): string {
  const n = num(value);
  return n === null ? DASH : Math.round(n).toLocaleString('en-US');
}
