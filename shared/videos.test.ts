import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEDIA_FILE_RE, PLAY_DEFAULTS, validateVideoPatch, VIDEO_ID_RE } from './videos.ts';

const cur = { ...PLAY_DEFAULTS, title: 'Clip', fit: 'whole' as const };

test('PLAY_DEFAULTS match the spec', () => {
  assert.deepEqual(PLAY_DEFAULTS, { mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false });
});
test('id and file name patterns', () => {
  assert.ok(VIDEO_ID_RE.test('0123456789'));
  assert.ok(!VIDEO_ID_RE.test('012345678'));
  assert.ok(MEDIA_FILE_RE.test('0123456789-abcdefabcdef.webm'));
  assert.ok(MEDIA_FILE_RE.test('0123456789-abcdefabcdef.jpg'));
  assert.ok(!MEDIA_FILE_RE.test('../0123456789-abcdefabcdef.webm'));
  assert.ok(!MEDIA_FILE_RE.test('0123456789-abcdefabcdef.mp4'));
});
test('mode must be one of the three', () => {
  assert.throws(() => validateVideoPatch({ mode: 'loop' }, 60, cur), /mode/);
  assert.deepEqual(validateVideoPatch({ mode: 'duration' }, 60, cur), { mode: 'duration' });
});
test('startSec must be >= 0 and before the end of the video', () => {
  assert.throws(() => validateVideoPatch({ startSec: -1 }, 60, cur), /start/);
  assert.throws(() => validateVideoPatch({ startSec: 60 }, 60, cur), /start/);
  assert.deepEqual(validateVideoPatch({ startSec: 59.5 }, 60, cur), { startSec: 59.5 });
});
test('segment needs start < end <= duration', () => {
  assert.throws(() => validateVideoPatch({ mode: 'segment', startSec: 5, endSec: 5 }, 60, cur), /end/);
  assert.throws(() => validateVideoPatch({ mode: 'segment', startSec: 5, endSec: 61 }, 60, cur), /end/);
  assert.throws(() => validateVideoPatch({ mode: 'segment', startSec: 5 }, 60, cur), /end/);   // endSec null
  assert.deepEqual(validateVideoPatch({ mode: 'segment', startSec: 5, endSec: 10 }, 60, cur), { mode: 'segment', startSec: 5, endSec: 10 });
});
test('playSec is an integer from 3 to 600', () => {
  assert.throws(() => validateVideoPatch({ playSec: 2.5 }, 60, cur), /playSec|seconds/);
  assert.throws(() => validateVideoPatch({ playSec: 2 }, 60, cur), /playSec|seconds/);
  assert.throws(() => validateVideoPatch({ playSec: 601 }, 60, cur), /playSec|seconds/);
  assert.deepEqual(validateVideoPatch({ playSec: 600 }, 60, cur), { playSec: 600 });
});
test('random only with duration mode', () => {
  assert.throws(() => validateVideoPatch({ random: true }, 60, cur), /random/);
  assert.deepEqual(validateVideoPatch({ mode: 'duration', random: true }, 60, cur), { mode: 'duration', random: true });
  assert.throws(() => validateVideoPatch({ random: 'yes' }, 60, cur), /random/);
});
test('title is 1-120 characters after trim', () => {
  assert.throws(() => validateVideoPatch({ title: '  ' }, 60, cur), /title/);
  assert.throws(() => validateVideoPatch({ title: 'x'.repeat(121) }, 60, cur), /title/);
  assert.deepEqual(validateVideoPatch({ title: '  Hi  ' }, 60, cur), { title: 'Hi' });
});
test('fit is whole or fill', () => {
  assert.deepEqual(validateVideoPatch({ fit: 'fill' }, 60, cur), { fit: 'fill' });
  assert.throws(() => validateVideoPatch({ fit: 'stretch' }, 60, cur), /fit|fram/);
});
test('unknown keys and non-objects are refused', () => {
  assert.throws(() => validateVideoPatch({ file: 'x' }, 60, cur), /file/);
  assert.throws(() => validateVideoPatch([], 60, cur));
});
test('times are checked only against a known duration (still converting: no upper bound)', () => {
  assert.deepEqual(validateVideoPatch({ startSec: 500 }, null, cur), { startSec: 500 });
});
test('resume only with full or segment; leaving for duration mode turns it off', () => {
  assert.deepEqual(validateVideoPatch({ resume: true }, 100, cur), { resume: true });
  assert.deepEqual(validateVideoPatch({ resume: true, mode: 'segment', startSec: 5, endSec: 50 }, 100, cur), { resume: true, mode: 'segment', startSec: 5, endSec: 50 });
  assert.throws(() => validateVideoPatch({ resume: true, mode: 'duration' }, 100, cur), /continue across visits only works/);
  assert.throws(() => validateVideoPatch({ resume: 'yes' }, 100, cur), /resume must be true or false/);
  assert.deepEqual(validateVideoPatch({ mode: 'duration' }, 100, { ...cur, resume: true }), { mode: 'duration', resume: false });
});
