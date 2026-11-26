import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { captureGlobalErrors, createLogger } from './log.ts';
import type { ClientMessage } from '../shared/protocol.ts';

const quiet = () => {
  const orig = { ...console };
  for (const k of ['debug', 'info', 'warn', 'error', 'log'] as const) console[k] = () => {};
  return () => Object.assign(console, orig);
};

test('logger sends structured log messages', () => {
  const restore = quiet();
  const sent: ClientMessage[] = [];
  const log = createLogger((m) => sent.push(m), () => 42);
  log.warn('x', { a: 1 });
  log.info('no data');
  restore();
  assert.deepEqual(sent, [
    { t: 'log', level: 'warn', msg: 'x', data: { a: 1 }, at: 42 },
    { t: 'log', level: 'info', msg: 'no data', at: 42 },
  ]);
});

test('Error data is converted to a plain object', () => {
  const restore = quiet();
  const sent: ClientMessage[] = [];
  createLogger((m) => sent.push(m), () => 1).error('boom', new Error('bad'));
  restore();
  const m = sent[0] as Extract<ClientMessage, { t: 'log' }>;
  assert.equal((m.data as { message: string }).message, 'bad');
  assert.ok(JSON.stringify(m.data).includes('bad'));
});

test('captureGlobalErrors forwards error events and unhandled rejections', () => {
  const restore = quiet();
  const win = new Window();
  const sent: ClientMessage[] = [];
  captureGlobalErrors(win as unknown as Window & typeof globalThis as any, createLogger((m) => sent.push(m), () => 1));
  win.dispatchEvent(new win.ErrorEvent('error', { message: 'smoke-boom', filename: 'f.js', lineno: 3 }));
  const ev = new win.Event('unhandledrejection') as any;
  ev.reason = 'nope';
  win.dispatchEvent(ev);
  restore();
  const logs = sent as Extract<ClientMessage, { t: 'log' }>[];
  assert.equal(logs[0]!.level, 'error');
  assert.equal(logs[0]!.msg, 'smoke-boom');
  assert.equal(logs[1]!.level, 'error');
  assert.match(JSON.stringify(logs[1]), /nope/);
});
