import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, Connection } from './connection.ts';
import { FakeScheduler } from './testing/fake-scheduler.ts';
import type { ClientMessage, ServerMessage } from '../shared/protocol.ts';

class FakeWS {
  static instances: FakeWS[] = [];
  url: string;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(url: string) { this.url = url; FakeWS.instances.push(this); }
  send(d: string) { this.sent.push(d); }
  close() { this.onclose?.(); }
  // test helpers
  open() { this.onopen?.(); }
  receive(m: unknown) { this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }); }
  drop() { this.onerror?.(); this.onclose?.(); }
}

function make() {
  FakeWS.instances = [];
  const sched = new FakeScheduler();
  const received: ServerMessage[] = [];
  const events: string[] = [];
  const conn = new Connection({
    url: 'ws://x/ws', sched, WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    onOpen: () => { events.push('open'); conn.send(log('hello-first')); },
    onMessage: (m) => received.push(m),
    onClose: () => events.push('close'),
  });
  return { sched, conn, received, events, ws: () => FakeWS.instances.at(-1)! };
}
const log = (msg: string): ClientMessage => ({ t: 'log', level: 'info', msg, at: 0 });

test('backoffMs doubles from 1s and caps at 30s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10].map(backoffMs), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
});

test('reconnect delays follow backoffMs and reset after a successful open', () => {
  const { sched, conn, ws } = make();
  conn.start();
  assert.equal(FakeWS.instances.length, 1);
  ws().drop();
  sched.advance(999);
  assert.equal(FakeWS.instances.length, 1);
  sched.advance(1);
  assert.equal(FakeWS.instances.length, 2);
  ws().drop();
  sched.advance(1999);
  assert.equal(FakeWS.instances.length, 2);
  sched.advance(1);
  assert.equal(FakeWS.instances.length, 3);
  ws().open();
  ws().drop();
  sched.advance(1000);
  assert.equal(FakeWS.instances.length, 4);
});

test('queued messages flush in order after onOpen sends', () => {
  const { conn, ws, events } = make();
  conn.send(log('q1'));
  conn.start();
  conn.send(log('q2'));
  assert.equal(conn.connected, false);
  ws().open();
  assert.equal(conn.connected, true);
  assert.deepEqual(events, ['open']);
  assert.deepEqual(ws().sent.map((s) => JSON.parse(s).msg), ['hello-first', 'q1', 'q2']);
  conn.send(log('live'));
  assert.equal(JSON.parse(ws().sent.at(-1)!).msg, 'live');
});

test('queue keeps only the newest 200 messages', () => {
  const { conn, ws } = make();
  conn.start();
  for (let i = 0; i < 250; i++) conn.send(log(`m${i}`));
  ws().open();
  const msgs = ws().sent.map((s) => JSON.parse(s).msg);
  assert.equal(msgs.length, 201);
  assert.equal(msgs[1], 'm50');
  assert.equal(msgs.at(-1), 'm249');
});

test('close() stops reconnecting', () => {
  const { sched, conn, ws } = make();
  conn.start();
  ws().open();
  conn.close();
  sched.advance(120_000);
  assert.equal(FakeWS.instances.length, 1);
});

test('valid server messages are delivered, malformed ones ignored', () => {
  const { conn, ws, received } = make();
  conn.start();
  ws().open();
  ws().receive('{garbage');
  ws().receive({ t: 'nope' });
  ws().receive({ t: 'command', command: { name: 'next' } });
  assert.deepEqual(received, [{ t: 'command', command: { name: 'next' } }]);
});

test('constructor throwing schedules a reconnect', () => {
  FakeWS.instances = [];
  const sched = new FakeScheduler();
  let calls = 0;
  class Boom { constructor() { calls++; throw new Error('blocked'); } }
  const conn = new Connection({ url: 'ws://x', sched, WebSocketImpl: Boom as unknown as typeof WebSocket, onOpen() {}, onMessage() {} });
  conn.start();
  sched.advance(1000);
  assert.equal(calls, 2);
});
