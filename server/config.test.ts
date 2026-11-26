import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig } from './config.ts';

test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8787);
  assert.equal(c.host, '0.0.0.0');
  assert.ok(path.isAbsolute(c.dataDir) && c.dataDir.endsWith('/data'));
  assert.equal(c.libraryDir, null);
  assert.ok(c.displayBundlePath.endsWith('dist/display/display.js'));
  assert.ok(c.widgetPackagePath.endsWith('dist/widget/lcd-rotator.icuewidget'));
});

test('env overrides', () => {
  const c = loadConfig({ PORT: '9000', DATA_DIR: '/tmp/x', LIBRARY_DIR: '/lib' });
  assert.deepEqual([c.port, c.dataDir, c.libraryDir], [9000, '/tmp/x', '/lib']);
});

test('rejects bad port', () => assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/));
