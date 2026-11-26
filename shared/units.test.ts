import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPercent, formatRpm, formatTemp } from './units.ts';

test('formatTemp', () => {
  assert.equal(formatTemp('52.50', '°C', 'C'), '53°');
  assert.equal(formatTemp('52.40', '°C', 'C'), '52°');
  assert.equal(formatTemp('52.50', 'C', 'F'), '127°');
  assert.equal(formatTemp('80', '°F', 'C'), '27°');
  assert.equal(formatTemp(null, '°C', 'C'), '—');
  assert.equal(formatTemp('', '°C', 'C'), '—');
  assert.equal(formatTemp('Charging', '', 'C'), 'Charging');
});

test('formatPercent and formatRpm', () => {
  assert.equal(formatPercent('23.6'), '24%');
  assert.equal(formatPercent(null), '—');
  assert.equal(formatRpm('2066.00'), '2,066');
  assert.equal(formatRpm(null), '—');
});
