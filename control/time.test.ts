import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, parseTime } from './time.ts';

test('parseTime: seconds, m:ss and h:mm:ss, with an optional fraction', () => {
  assert.equal(parseTime('83'), 83);
  assert.equal(parseTime('1:23'), 83);
  assert.equal(parseTime('1:2:3'), 3723);
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime(' 0:07.5 '), 7.5);
  assert.equal(parseTime('12.25'), 12.25);
});
test('parseTime refuses nonsense', () => {
  for (const s of ['', '  ', '1:75', 'abc', '-3', '1::2', '1:2:3:4', '1:60']) assert.equal(parseTime(s), null, JSON.stringify(s));
});
test('formatTime', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(83), '1:23');
  assert.equal(formatTime(7.5), '0:07.5');
  assert.equal(formatTime(3723), '1:02:03');
});

test('floorTenth never rounds up past a duration', async () => {
  const { floorTenth } = await import('./time.ts');
  assert.equal(floorTenth(19.968), 19.9);
  assert.equal(floorTenth(20), 20);
  assert.equal(floorTenth(0.04), 0);
});
