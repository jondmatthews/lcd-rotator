// Times typed on the Videos page: "83", "1:23" or "1:02:03" (seconds may have a fraction).

export function parseTime(s: string): number | null {
  const parts = s.trim().split(':');
  if (parts.length > 3 || parts.some((p) => p === '')) return null;
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    const p = parts[i]!;
    if (!(last ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p)) return null;
    const n = Number(p);
    if (i > 0 && n >= 60) return null;
    total = total * 60 + n;
  }
  return total;
}

export function formatTime(sec: number): string {
  const t = Math.round(Math.max(0, sec) * 10) / 10;
  const whole = Math.floor(t);
  const frac = Math.round((t - whole) * 10);
  const h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), s = whole % 60;
  const ss = `${String(s).padStart(2, '0')}${frac ? `.${frac}` : ''}`;
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Round down to 0.1 s, so a time offered from a video's length or position never lands past its end. */
export function floorTenth(sec: number): number {
  return Math.floor(Math.max(0, sec) * 10 + 1e-6) / 10;
}
