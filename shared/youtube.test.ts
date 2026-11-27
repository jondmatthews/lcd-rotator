import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlaylistLink, youtubeVideoId } from './youtube.ts';

test('parsePlaylistLink: playlist pages and videos inside a playlist', () => {
  assert.deepEqual(parsePlaylistLink('https://www.youtube.com/playlist?list=PLabc123_-'), { kind: 'playlist', listId: 'PLabc123_-', videoId: null });
  assert.deepEqual(parsePlaylistLink('https://youtube.com/watch?v=dQw4w9WgXcQ&list=PLx1'), { kind: 'playlist', listId: 'PLx1', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(parsePlaylistLink('https://youtu.be/dQw4w9WgXcQ?list=OLAK5uy_k'), { kind: 'playlist', listId: 'OLAK5uy_k', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(parsePlaylistLink('https://m.youtube.com/playlist?list=PLx1'), { kind: 'playlist', listId: 'PLx1', videoId: null });
});

test('parsePlaylistLink: a Mix page is refused; a video inside a Mix is just a video', () => {
  assert.deepEqual(parsePlaylistLink('https://www.youtube.com/playlist?list=RDdQw4w9WgXcQ'), { kind: 'mix' });
  assert.equal(parsePlaylistLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1'), null);
});

test('parsePlaylistLink: not a playlist link', () => {
  for (const s of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'http://www.youtube.com/playlist?list=PLx1',
    'https://evil.test/playlist?list=PLx1', 'https://www.youtube.com/playlist?list=PL%20x', 'https://www.youtube.com/playlist?list=',
    'https://www.youtube.com/@chan', 'https://www.youtube.com\\@evil.test/playlist?list=PLx1', 'https://youtube.com:8443/playlist?list=PLx1',
    'https://u:p@youtube.com/playlist?list=PLx1', 'not a url', '']) assert.equal(parsePlaylistLink(s), null, s);
});

test('youtubeVideoId from watch, youtu.be and shorts links', () => {
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=3'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(youtubeVideoId('https://evil.test/watch?v=dQw4w9WgXcQ'), null);
});
