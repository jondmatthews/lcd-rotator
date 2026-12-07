// Packages widget/ into dist/widget/lcd-rotator.icuewidget with the server host(s) baked in.
//   SERVER_HOSTS  required: the names and addresses the PC reaches this server at, comma-separated
//   SERVER_PORT   default 8787
//   WIDGET_OUT    folder for the package, inside dist/ (default widget)
// The first host becomes the default `serverUrl`; every host gets a url permission.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const hosts = (process.env.SERVER_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
const port = Number(process.env.SERVER_PORT ?? 8787);
if (!hosts.length) {
  console.error('package-widget: set SERVER_HOSTS to the name or address the PC reaches this server at, for example:\n  SERVER_HOSTS=192.168.1.50 npm run package:widget');
  process.exit(1);
}
if (!Number.isInteger(port)) {
  console.error('package-widget: SERVER_PORT must be an integer');
  process.exit(1);
}
const serverUrl = `http://${hosts[0]}:${port}`;

const src = path.join(root, 'widget');
const staging = path.join(root, 'dist/widget-src');
const outDir = path.join(root, 'dist', process.env.WIDGET_OUT ?? 'widget');
const outFile = path.join(outDir, 'lcd-rotator.icuewidget');

fs.rmSync(staging, { recursive: true, force: true });
fs.cpSync(src, staging, { recursive: true, filter: (p) => !p.endsWith('manifest.template.json') });

const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.template.json'), 'utf8'));
manifest.permissions = hosts.map((domain) => ({ type: 'url', domain, port }));
fs.writeFileSync(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

for (const file of ['index.html', 'loader.js']) {
  const p = path.join(staging, file);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('__SERVER_URL__', serverUrl));
}

const cli = path.join(root, 'node_modules/.bin/icuewidget');
const run = (...args) => execFileSync(cli, args, { cwd: path.join(root, 'dist'), stdio: ['ignore', 'pipe', 'pipe'] }).toString();
try {
  run('validate', 'widget-src');
  // The CLI writes <slug>.icuewidget next to the widget folder (dist/).
  const before = new Set(fs.readdirSync(path.join(root, 'dist')));
  run('package', 'widget-src');
  const made = fs.readdirSync(path.join(root, 'dist')).find((f) => f.endsWith('.icuewidget') && (!before.has(f) || f.startsWith('lcd-rotator')));
  if (!made) throw new Error('icuewidget package produced no .icuewidget file');
  fs.mkdirSync(outDir, { recursive: true });
  fs.renameSync(path.join(root, 'dist', made), outFile);
} catch (e) {
  console.error('package-widget: icuewidget failed');
  console.error(e.stdout?.toString() ?? '', e.stderr?.toString() ?? e.message);
  process.exit(1);
}
console.log(`package-widget: ${path.relative(root, outFile)} (server ${serverUrl}; permissions ${hosts.join(', ')}:${port})`);
