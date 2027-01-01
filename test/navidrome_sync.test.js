'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { syncLibrary } = require('../src/providers/navidrome');

function database(t) {
  const db = new Database(':memory:');
  require('../src/db/schema')(db);
  const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  insert.run('navidrome_url', 'http://navidrome.test');
  insert.run('navidrome_user', 'user');
  insert.run('navidrome_password', 'password');
  t.after(() => db.close());
  return db;
}

function song(id, playCount = 0) {
  return { id, title: `Song ${id}`, artist: 'Artist', artistId: 'artist', album: 'Album', albumId: 'album',
    duration: 200, year: 2020, genre: 'Rock', playCount };
}

// Stands in for Navidrome: search3 returns `library.songs` on the first page,
// getPlaylists returns none so the playlist registry is left alone.
function navidrome(t) {
  const library = { songs: [] };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'navilist-sync-'));
  const previous = { fetch: global.fetch, dataDir: process.env.DATA_DIR };
  process.env.DATA_DIR = dataDir;
  global.fetch = async url => {
    const { pathname, searchParams } = new URL(url);
    const body = pathname.endsWith('/search3')
      ? { status: 'ok', searchResult3: { song: searchParams.get('songOffset') === '0' ? library.songs : [] } }
      : { status: 'ok', playlists: {} };
    return { json: async () => ({ 'subsonic-response': body }) };
  };
  t.after(() => {
    global.fetch = previous.fetch;
    if (previous.dataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = previous.dataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return library;
}

const totalChanges = db => db.prepare('SELECT total_changes() AS c').get().c;

test('a library sync with nothing changed writes no track rows', async t => {
  const db = database(t);
  const library = navidrome(t);
  library.songs = [song('a'), song('b'), song('c')];

  const first = await syncLibrary(db);
  assert.equal(first.inserted, 3);

  const before = totalChanges(db);
  const second = await syncLibrary(db);
  assert.deepEqual({ ok: second.ok, inserted: second.inserted, updated: second.updated, removed: second.removed },
    { ok: true, inserted: 0, updated: 0, removed: 0 });
  assert.equal(totalChanges(db), before);
});

test('a library sync rewrites only the tracks that changed', async t => {
  const db = database(t);
  const library = navidrome(t);
  library.songs = [song('a'), song('b'), song('c')];
  await syncLibrary(db);

  library.songs = [song('a'), song('b', 5), song('c')];
  const before = totalChanges(db);
  const result = await syncLibrary(db);
  assert.equal(result.updated, 1);
  assert.equal(totalChanges(db), before + 1);
  assert.equal(db.prepare('SELECT play_count FROM tracks WHERE id = ?').get('b').play_count, 5);
});

test('a missing MBID from Navidrome keeps the stored one and is not a change', async t => {
  const db = database(t);
  const library = navidrome(t);
  library.songs = [{ ...song('a'), musicBrainzId: 'mbid-a' }];
  await syncLibrary(db);

  library.songs = [song('a')];
  const result = await syncLibrary(db);
  assert.equal(result.updated, 0);
  assert.equal(db.prepare('SELECT mbid FROM tracks WHERE id = ?').get('a').mbid, 'mbid-a');
});
