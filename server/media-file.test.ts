import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { sendMediaFile } from './media-file.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-media-'));
const file = path.join(dir, 'a.webm');
const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
fs.writeFileSync(file, data);
const server = http.createServer((req, res) => sendMediaFile(req, res, file, 'video/webm'));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const get = (range?: string, method = 'GET') => fetch(base, { method, headers: range ? { Range: range } : {} });

test('no Range: the whole file, with Accept-Ranges and long caching', async () => {
  const r = await get();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal(r.headers.get('content-type'), 'video/webm');
  assert.equal(r.headers.get('content-length'), '1000');
  assert.match(r.headers.get('cache-control')!, /immutable/);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data);
});
test('bytes=a-b: 206 with that slice', async () => {
  const r = await get('bytes=0-99');
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 0-99/1000');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data.subarray(0, 100));
});
test('bytes=a-: to the end; an end past the file is trimmed', async () => {
  const r = await get('bytes=990-');
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), 'bytes 990-999/1000');
  assert.equal((await r.arrayBuffer()).byteLength, 10);
  const r2 = await get('bytes=995-5000');
  assert.equal(r2.headers.get('content-range'), 'bytes 995-999/1000');
  await r2.arrayBuffer();
});
test('bytes=-n: the last n bytes', async () => {
  const r = await get('bytes=-10');
  assert.equal(r.status, 206);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), data.subarray(990));
});
test('unsatisfiable ranges are 416 with the size', async () => {
  for (const range of ['bytes=1000-', 'bytes=50-10', 'bytes=-0']) {
    const r = await get(range);
    assert.equal(r.status, 416, range);
    assert.equal(r.headers.get('content-range'), 'bytes */1000');
    await r.arrayBuffer();
  }
});
test('several ranges or a malformed one: the whole file', async () => {
  for (const range of ['bytes=0-1,5-6', 'items=0-5', 'bytes=x-y']) {
    const r = await get(range);
    assert.equal(r.status, 200, range);
    assert.equal((await r.arrayBuffer()).byteLength, 1000);
  }
});
test('HEAD: headers only', async () => {
  const r = await get(undefined, 'HEAD');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-length'), '1000');
  assert.equal((await r.arrayBuffer()).byteLength, 0);
  const r2 = await get('bytes=0-9', 'HEAD');
  assert.equal(r2.status, 206);
  assert.equal(r2.headers.get('content-length'), '10');
});
test('a missing file is 404', async () => {
  const s = http.createServer((req, res) => sendMediaFile(req, res, path.join(dir, 'nope.webm'), 'video/webm'));
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/`);
  assert.equal(r.status, 404);
  s.close();
});
