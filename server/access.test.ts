import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed, originAllowed } from './access.ts';

test('hosts: addresses and local names are answered', () => {
  for (const h of ['127.0.0.1:8787', '192.168.0.10', '[::1]:8787', '[fe80::1]', 'LOCALHOST', 'localhost:8787', 'my-server:8787', 'mini.local',
    'Mini.Local:8787', 'my-server.internal.', 'a.home.arpa']) assert.ok(hostAllowed(h, []), h);
});

test('hosts: public names are refused, because a website could point one at this server (DNS rebinding)', () => {
  for (const h of [undefined, '', ':8787', 'evil.test:8787', '127.0.0.1.evil.test', 'local.evil.test', 'evillocal.com', 'lcd.example.com', '.local',
    '[::1].evil.test', '[evil.test]', '1.2.3.4.5', 'a b', 'user@localhost']) assert.ok(!hostAllowed(h, []), String(h));
});

test('hosts: a listed public name is answered, whatever its case or port', () => {
  assert.ok(hostAllowed('LCD.example.com:8787', ['lcd.example.com']));
  assert.ok(!hostAllowed('x.lcd.example.com', ['lcd.example.com']));
});

test('origins: the widget, the control page and non-browser tools', () => {
  for (const o of [undefined, 'file://', 'http://mini.local:8787', 'https://mini.local:8787']) assert.ok(originAllowed(o, 'mini.local:8787', false), String(o));
  for (const o of ['https://evil.test', 'http://mini.local', 'http://mini.local:8787.evil.test', 'null', '']) assert.ok(!originAllowed(o, 'mini.local:8787', false), o);
});

test('origins: "null" (any sandboxed iframe) only when asked for', () => {
  assert.ok(originAllowed('null', 'h', true));
  assert.ok(!originAllowed('https://evil.test', 'h', true));
});
