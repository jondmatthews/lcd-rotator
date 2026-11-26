// Bundles the control page (control/main.ts) into dist/control/ alongside its stylesheet.
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist/control');
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(root, 'control/styles.css'), path.join(out, 'styles.css'));
await esbuild.build({
  entryPoints: [path.join(root, 'control/main.ts')],
  outfile: path.join(out, 'control.js'),
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: true,
  sourcemap: 'linked',
  logLevel: 'info',
});
