// Human-friendly formatting for the control page (sensor readings, times, durations).
import { formatPercent, formatRpm, formatTemp } from '../shared/units.ts';
import type { SensorInfo } from '../shared/protocol.ts';

const DASH = '—';

const parse = (v: string): number | null => {
  if (v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Trim trailing zeros: 1.10 -> "1.1", 2394.26 -> "2,394", 0.5 -> "0.5". */
function compact(n: number): string {
  const abs = Math.abs(n);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/** A sensor reading as a person would say it: "56°C", "9%", "2,068 rpm", "1.11 V", "Charging". */
export function formatReading(s: Pick<SensorInfo, 'type' | 'units' | 'value'>, pref: 'C' | 'F' = 'C'): string {
  const value = s.value ?? '';
  if (value.trim() === '') return DASH;
  const n = parse(value);
  if (n === null) return value;   // "Charging" and friends
  const units = s.units.trim();
  if (s.type === 'temperature' || /°/.test(units)) return `${formatTemp(value, units || '°C', pref)}${pref}`;
  if (units === '%' || s.type === 'load') return formatPercent(value);
  if (/rpm/i.test(units) || s.type === 'fan' || s.type === 'pump') return `${formatRpm(value)} rpm`;
  return units ? `${compact(n)} ${units}` : compact(n);
}

/** iCUE names hub-attached sensors "Device: Sensor"; split them so the sensor reads first. */
export function splitName(name: string): { title: string; source: string | null } {
  const i = name.indexOf(': ');
  return i > 0 ? { title: name.slice(i + 2), source: name.slice(0, i) } : { title: name, source: null };
}

/** 20 -> "20 s", 90 -> "1 min 30 s", 3600 -> "1 h". */
export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return DASH;
  if (sec < 60) return `${sec} s`;
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h && `${h} h`, m && `${m} min`, s && `${s} s`].filter(Boolean).join(' ');
}

export function formatClock(d: Date, clock24h: boolean, seconds = false): string {
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = seconds ? `:${String(d.getSeconds()).padStart(2, '0')}` : '';
  if (clock24h) return `${String(d.getHours()).padStart(2, '0')}:${mm}${ss}`;
  return `${d.getHours() % 12 || 12}:${mm}${ss} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}
