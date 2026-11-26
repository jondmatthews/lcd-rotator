import path from 'node:path';
import { loadConfig } from './config.ts';
import { openStore } from './store.ts';
import { createHub } from './hub.ts';
import { watchBundle } from './bundle.ts';
import { createServer } from './http.ts';
import { slideServers } from './slide-servers.generated.ts';
import { handleCatalog } from './catalog.ts';

const config = loadConfig(process.env);
const store = openStore(path.join(config.dataDir, 'rotator.db'));
const bundle = watchBundle(config.displayBundlePath);
const hub = createHub({
  store,
  currentDisplayVersion: () => bundle.current()?.version ?? null,
  onCatalog(catalog, role) {
    if (handleCatalog(store, catalog, role).changed) hub.broadcastConfig();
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
