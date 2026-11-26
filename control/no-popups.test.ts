import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Jon doesn't want browser popups anywhere: confirmations use ConfirmDialog (control/ui.ts).
test('the control page never uses alert, confirm or prompt', () => {
  const files = fs.readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const code = (f: string) => fs.readFileSync(path.join(import.meta.dirname, f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');   // comments may mention them
  const offenders = files.filter((f) => /(^|[^.\w])(window\.)?(alert|confirm|prompt)\s*\(/.test(code(f)));
  assert.deepEqual(offenders, []);
});
