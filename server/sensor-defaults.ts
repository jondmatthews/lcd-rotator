import { recommend } from '../shared/sensor-roles.ts';
import { SENSOR_ROLES, type SensorInfo, type SensorMap } from '../shared/protocol.ts';

/**
 * Roles to change after a new catalog arrives: every role that is unset, or whose sensor is no longer
 * in the catalog (iCUE can renumber sensors after a reboot). A user's choice that still exists is kept.
 */
export function applyDefaults(current: SensorMap, catalog: SensorInfo[]): Partial<SensorMap> {
  const ids = new Set(catalog.map((s) => s.id));
  const rec = recommend(catalog);
  const patch: Partial<SensorMap> = {};
  for (const role of SENSOR_ROLES) {
    const mapped = current[role];
    if (mapped !== null && ids.has(mapped)) continue;
    if (rec[role] !== null && rec[role] !== mapped) patch[role] = rec[role];
  }
  return patch;
}
