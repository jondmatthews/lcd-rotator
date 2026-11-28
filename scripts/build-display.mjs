// Bundles display/main.ts into dist/display/display.js for the widget (Chromium 130).
import path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const watch = process.argv.includes('--watch');

const options = {
  entryPoints: [path.join(root, 'display/main.ts')],
  outfile: path.join(root, 'dist/display/display.js'),
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  loader: { '.css': 'text', '.woff2': 'dataurl' },   // fonts are inlined: the widget is a file:// page
  charset: 'utf8',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
