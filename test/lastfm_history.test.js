'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fetchListens } = require('../src/providers/lastfm');
const { newestPlayedAt } = require('../src/lib/ingestion');

const credentials = { apiKey: 'key', username: 'user' };
const fast = { pageDelayMs: 0, retryDelaysMs: [0, 0, 0] };

function scrobble(uts) {
  return { name: `Song ${uts}`, artist: { '#text': 'Artist' }, album: { '#text': 'Album' }, date: { uts: String(uts) } };
}

function page(tracks, totalPages) {
  return { recenttracks: { track: tracks, '@attr': { totalPages: String(totalPages) } } };
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

// `responses[page]` is a list of answers for that page, used in order; a
// function is called instead (to throw like fetch does on network failures).
function lastfm(t, responses) {
  const calls = [];
  const previous = global.fetch;
  global.fetch = async url => {
    const pageNumber = Number(new URL(url).searchParams.get('page'));
    calls.push(pageNumber);
    const answer = responses[pageNumber].shift();
    return typeof answer === 'function' ? answer() : answer;
  };
  t.after(() => { global.fetch = previous; });
  return calls;
}

const backendFailed = json(500, { error: 8, message: 'Operation failed - Most likely the backend service failed. Please try again.' });

test('a page that fails temporarily is retried and the history stays complete', async t => {
  const aborted = () => { throw new DOMException('This operation was aborted', 'AbortError'); };
  const networkDown = () => { throw new TypeError('fetch failed'); };
  const calls = lastfm(t, {
    1: [json(200, page([scrobble(300), scrobble(200)], 2))],
    2: [backendFailed, aborted, networkDown, json(200, page([scrobble(100)], 2))],
  });

  const listens = await fetchListens(credentials, fast);
  assert.deepEqual(listens.map(l => l.played_at), [300, 200, 100]);
  assert.deepEqual(calls, [1, 2, 2, 2, 2]);
});

test('a page that keeps failing fails the import once retries run out', async t => {
  const calls = lastfm(t, {
    1: [json(200, page([scrobble(300)], 2))],
    2: [backendFailed, backendFailed, backendFailed, backendFailed],
  });

  await assert.rejects(fetchListens(credentials, fast), /HTTP 500/);
  assert.deepEqual(calls, [1, 2, 2, 2, 2]);
});

test('a permanent error is not retried', async t => {
  const calls = lastfm(t, { 1: [json(403, { error: 10, message: 'Invalid API key' })] });

  await assert.rejects(fetchListens(credentials, fast), /HTTP 403/);
  assert.deepEqual(calls, [1]);
});

test('an error body with HTTP 200 fails the import instead of ending the history early', async t => {
  lastfm(t, {
    1: [json(200, page([scrobble(300)], 2))],
    2: [json(200, { error: 6, message: 'User not found' })],
  });

  await assert.rejects(fetchListens(credentials, fast), /Last\.fm error 6/);
});

test('the newest listen of a full history is found without overflowing the stack', () => {
  const listens = Array.from({ length: 200000 }, (_, i) => ({ played_at: i === 1234 ? 9e9 : i }));
  assert.equal(newestPlayedAt(listens), 9e9);
  assert.equal(newestPlayedAt([]), null);
});
