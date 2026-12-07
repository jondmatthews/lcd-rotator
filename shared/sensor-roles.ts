// Which iCUE sensor feeds each stat, and which sensors are worth showing at all.
// iCUE lists every sensor it knows (RAM timings, headset battery, stale duplicates); the
// control page should show the few that matter.
import { SENSOR_ROLES, type SensorInfo, type SensorMap, type SensorRole } from './protocol.ts';

export const ROLE_LABELS: Record<SensorRole, string> = {
  cpuTemp: 'CPU temp', cpuLoad: 'CPU load', gpuTemp: 'GPU temp', gpuLoad: 'GPU load', coolant: 'Coolant', pump: 'Pump',
};

export function emptySensorMap(): SensorMap {
  return Object.fromEntries(SENSOR_ROLES.map((r) => [r, null])) as SensorMap;
}

/** iCUE reports some sensors twice: once with no device and no value (stale). */
export function isUsable(s: SensorInfo): boolean {
  return s.device !== '' && s.value !== '';
}

const lc = (s: string) => s.toLowerCase();

export function gpuDevice(catalog: SensorInfo[]): string | null {
  const usable = catalog.filter(isUsable);
  const gpus = [...new Set(usable.filter((s) => s.kind === 'gpu-load').map((s) => s.device))];
  if (!gpus.length) return null;
  const count = (d: string) => usable.filter((s) => s.device === d).length;
  return gpus.sort((a, b) => count(b) - count(a))[0]!;   // the discrete card reports more sensors
}

export function defaultHiddenDevices(catalog: SensorInfo[]): string[] {
  const main = gpuDevice(catalog);
  const gpus = new Set(catalog.filter((s) => isUsable(s) && s.kind === 'gpu-load').map((s) => s.device));
  return [...gpus].filter((d) => d !== main).sort();
}

export function recommend(catalog: SensorInfo[]): SensorMap {
  const usable = catalog.filter(isUsable);
  const first = (pred: (s: SensorInfo) => boolean) => usable.find(pred) ?? null;

  const coolant = first((s) => lc(s.name).includes('coolant temp'));
  const pump = first((s) => s.type === 'pump' && lc(s.name).includes('pump')) ?? first((s) => s.type === 'pump');
  const cpuTemp = first((s) => s.kind === 'package' && s.type === 'temperature') ?? first((s) => s.kind === 'package');
  const cpuLoad = cpuTemp ? first((s) => s.device === cpuTemp.device && s.type === 'load') : null;
  const gpu = gpuDevice(catalog);
  const gpuLoad = gpu ? first((s) => s.device === gpu && s.kind === 'gpu-load') : null;
  const gpuTemp = gpu
    ? first((s) => s.device === gpu && s.type === 'temperature' && s.name === 'Temp #1') ??
      first((s) => s.device === gpu && s.type === 'temperature')
    : null;

  return {
    cpuTemp: cpuTemp?.id ?? null, cpuLoad: cpuLoad?.id ?? null, gpuTemp: gpuTemp?.id ?? null,
    gpuLoad: gpuLoad?.id ?? null, coolant: coolant?.id ?? null, pump: pump?.id ?? null,
  };
}

export interface RoleChoices { recommended: SensorInfo | null; alternatives: SensorInfo[]; others: SensorInfo[] }

export function choicesFor(role: SensorRole, catalog: SensorInfo[], hiddenDevices: string[]): RoleChoices {
  const usable = catalog.filter(isUsable);
  const recId = recommend(catalog)[role];
  const recommended = usable.find((s) => s.id === recId) ?? null;
  // Siblings on the same device and of the same type. For loads, also the same kind: a GPU's
  // "Memory Load" or "Bus Interface" is a different counter, not another reading of GPU load.
  const alternatives = recommended
    ? usable.filter((s) => s.id !== recommended.id && s.device === recommended.device && s.type === recommended.type &&
        (recommended.type !== 'load' || s.kind === recommended.kind))
    : [];
  const shown = new Set([recommended?.id, ...alternatives.map((s) => s.id)]);
  const others = usable
    .filter((s) => !shown.has(s.id) && !hiddenDevices.includes(s.device))
    .sort((a, b) => a.device.localeCompare(b.device) || a.name.localeCompare(b.name));
  return { recommended, alternatives, others };
}

/**
 * What the LCD actually uses: the user's explicit choice when iCUE reports that sensor, otherwise the
 * recommendation. Choices are never overwritten here, so a sensor that is briefly missing (driver reset,
 * device enumerating late) comes back as soon as iCUE reports it again.
 */
export function effectiveMap(chosen: SensorMap, catalog: SensorInfo[]): SensorMap {
  if (!catalog.length) return { ...chosen };
  const ids = new Set(catalog.map((s) => s.id));
  const rec = recommend(catalog);
  const out = emptySensorMap();
  for (const role of SENSOR_ROLES) {
    const c = chosen[role];
    out[role] = c !== null && ids.has(c) ? c : rec[role] ?? c;
  }
  return out;
}
