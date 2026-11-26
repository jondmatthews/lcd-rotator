// Pure helpers for editing the slide list on the Slides page.
import type { SlideTypeInfo } from './api.ts';
import type { SlideInstance } from '../shared/protocol.ts';

export const MIN_DURATION_SEC = 3;
export const MAX_DURATION_SEC = 86_400;

export function newInstance(type: SlideTypeInfo, existing: SlideInstance[]): SlideInstance {
  const taken = new Set(existing.map((s) => s.id));
  let n = 1;
  while (taken.has(`${type.type}-${n}`)) n++;
  return {
    id: `${type.type}-${n}`,
    type: type.type,
    enabled: true,
    durationSec: 20,
    settings: Object.fromEntries(type.settings.map((f) => [f.key, f.default])),
  };
}

export function move(list: SlideInstance[], id: string, dir: -1 | 1): SlideInstance[] {
  const i = list.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list.slice();
  const out = list.slice();
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** Mirrors the server's rules so problems show inline before saving. */
export function validateDraft(list: SlideInstance[]): string | null {
  const seen = new Set<string>();
  for (const s of list) {
    if (seen.has(s.id)) return `Duplicate slide id "${s.id}"`;
    seen.add(s.id);
    if (!Number.isInteger(s.durationSec)) return `Duration for "${s.id}" must be a whole number of seconds`;
    if (s.durationSec < MIN_DURATION_SEC || s.durationSec > MAX_DURATION_SEC) {
      return `Duration for "${s.id}" must be between ${MIN_DURATION_SEC} and ${MAX_DURATION_SEC} seconds (1 day)`;
    }
  }
  return null;
}
