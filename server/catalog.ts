// What to do with a sensor catalog reported by a display.
import type { Store } from './store.ts';
import { defaultHiddenDevices } from '../shared/sensor-roles.ts';
import type { Role, SensorInfo } from '../shared/protocol.ts';

/**
 * - Empty catalogs are ignored (iCUE's plugin not ready yet); they'd wipe the saved one.
 * - The real LCD's catalog is saved; the very first one also hides unused GPUs.
 * - A desktop browser's mock catalog is used live only while no LCD has ever reported, so a dev
 *   display can never replace the PC's real sensors or choices.
 * Returns whether the effective sensor map changed (so the caller can push new config).
 */
export function handleCatalog(store: Store, sensors: SensorInfo[], role: Role): { changed: boolean } {
  if (!sensors.length) return { changed: false };
  const before = JSON.stringify(store.getConfig().sensorMap);
  const hadDeviceCatalog = store.hasSavedCatalog();
  if (role === 'device') {
    store.saveCatalog(sensors);
    if (!hadDeviceCatalog) store.setHiddenDevices(defaultHiddenDevices(sensors));
  } else if (!hadDeviceCatalog) {
    store.setLiveCatalog(sensors);
  } else {
    return { changed: false };
  }
  return { changed: JSON.stringify(store.getConfig().sensorMap) !== before };
}
