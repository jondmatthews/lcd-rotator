import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistoryServer, SAMPLE_MS } from './server.ts';
import type { SlidePartContext } from '../../server/slide-servers.ts';

function setup() {
  let now = 1_000_000;
  let values: Record<string, string> = { s1: '45.5', s2: '30', s3: '1,250' };
  const map = { cpuTemp: 's1', cpuLoad: 's2', gpuTemp: null, gpuLoad: null, coolant: 's3', pump: null };
  const part = createHistoryServer();
  part.init!({ now: () => now, sensorValues: () => values, sensorMap: () => map, log() {} } as unknown as SlidePartContext);
  const get = (window: string) => part.handle({ method: 'GET', path: '/history', query: new URLSearchParams({ window }), body: undefined });
  return { part, get, tick: (v?: Record<string, string>) => { if (v) values = v; now += SAMPLE_MS; (part as unknown as { sample(): void }).sample(); } };
}

test('samples each role\'s sensor; numbers parsed from the LCD\'s strings; missing roles are left out', async () => {
  const s = setup();
  s.tick();
  s.tick({ s1: '47', s2: '35', s3: '1300' });
  const r = await s.get('15');
  assert.equal(r.status, 200);
  const b = r.body as { series: Record<string, [number, number][]> };
  assert.deepEqual(Object.keys(b.series).sort(), ['coolant', 'cpuLoad', 'cpuTemp']);
  assert.deepEqual(b.series.cpuTemp!.map((p) => p[1]), [45.5, 47]);
  assert.deepEqual(b.series.coolant!.map((p) => p[1]), [1250, 1300]);
  s.part.close!();
});

test('keeps an hour at most, and answers only the window asked for', async () => {
  const s = setup();
  for (let i = 0; i < (70 * 60_000) / SAMPLE_MS; i++) s.tick();
  const hour = (await s.get('60')).body as { series: Record<string, [number, number][]> };
  assert.equal(hour.series.cpuTemp!.length, (60 * 60_000) / SAMPLE_MS);
  const quarter = (await s.get('15')).body as { series: Record<string, [number, number][]> };
  assert.equal(quarter.series.cpuTemp!.length, (15 * 60_000) / SAMPLE_MS);
  s.part.close!();
});

test('a reading that isn\'t a number is skipped, not drawn as zero', async () => {
  const s = setup();
  s.tick({ s1: '', s2: 'n/a', s3: '1200' });
  const b = (await s.get('15')).body as { series: Record<string, [number, number][]> };
  assert.equal(b.series.cpuTemp, undefined);
  assert.deepEqual(b.series.coolant!.map((p) => p[1]), [1200]);
  s.part.close!();
});
