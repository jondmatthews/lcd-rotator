import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatClock, formatDuration, formatReading, splitName } from './format.ts';

const r = (type: string, units: string, value: string) => ({ type, units, value });

test('formats sensor readings for people, not machines', () => {
  assert.equal(formatReading(r('temperature', '°C', '28.40')), '28°C');
  assert.equal(formatReading(r('temperature', '°C', '28.40'), 'F'), '83°F');
  assert.equal(formatReading(r('load', '%', '8.69')), '9%');
  assert.equal(formatReading(r('pump', 'RPM', '2068.00')), '2,068 rpm');
  assert.equal(formatReading(r('fan', 'RPM', '0.00')), '0 rpm');
  assert.equal(formatReading(r('voltage', 'V', '1.11')), '1.11 V');
  assert.equal(formatReading(r('power', 'W', '0.50')), '0.5 W');
  assert.equal(formatReading(r('dram-frequency', 'MHz', '2394.26')), '2,394 MHz');
  assert.equal(formatReading(r('fps', '', '20.00')), '20');
  assert.equal(formatReading(r('battery-status', '', 'Charging')), 'Charging');
  assert.equal(formatReading(r('temperature', '', '')), '—');
});

test('splits hub-attached sensor names', () => {
  assert.deepEqual(splitName('iCUE LINK TITAN II: Coolant Temp'), { title: 'Coolant Temp', source: 'iCUE LINK TITAN II' });
  assert.deepEqual(splitName('Temp #1'), { title: 'Temp #1', source: null });
});

test('formats durations and clock times', () => {
  assert.equal(formatDuration(20), '20 s');
  assert.equal(formatDuration(90), '1 min 30 s');
  assert.equal(formatDuration(3600), '1 h');
  const d = new Date(2026, 0, 1, 15, 4, 9);
  assert.equal(formatClock(d, false), '3:04 PM');
  assert.equal(formatClock(d, true), '15:04');
  assert.equal(formatClock(d, true, true), '15:04:09');
});
