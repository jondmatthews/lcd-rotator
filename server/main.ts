import path from 'node:path';
import { loadConfig } from './config.ts';
import { openStore } from './store.ts';
import { createHub } from './hub.ts';
import { watchBundle } from './bundle.ts';
import { createServer } from './http.ts';
import { slideServers } from './slide-servers.generated.ts';
import { applyDefaults } from './sensor-defaults.ts';
import { defaultHiddenDevices } from '../shared/sensor-roles.ts';

const config = loadConfig(process.env);
const store = openStore(path.join(config.dataDir, 'rotator.db'));
const bundle = watchBundle(config.displayBundlePath);
const hub = createHub({
  store,
  currentDisplayVersion: () => bundle.current()?.version ?? null,
  onCatalog(catalog) {
    const firstCatalog = store.getSensorState().catalog.length === 0;
    store.saveCatalog(catalog);
    // Hide unused devices once, on the first catalog ever; after that the list is Jon's to change.
    if (firstCatalog) store.setHiddenDevices(defaultHiddenDevices(catalog));
    const state = store.getSensorState();
    const patch = applyDefaults(state.map, catalog);
    if (Object.keys(patch).length) {
      store.setSensorMap(patch);
      hub.broadcastConfig();
      console.log(`sensor roles defaulted: ${Object.keys(patch).join(', ')}`);
    }
  },
});

bundle.onChange(() => {
  const v = bundle.current()?.version;
  const reached = hub.sendCommand({ name: 'reload' });
  console.log(`display bundle changed -> ${v}; reload sent to ${reached} client(s)`);
});

const server = createServer({ config, store, hub, bundle, slideServers });
server.listen(config.port, config.host, () => {
  console.log(`LCD Rotator on http://${config.host}:${config.port} (bundle ${bundle.current()?.version ?? 'not built'})`);
});

function shutdown(): void {
  hub.close();
  bundle.close();
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
