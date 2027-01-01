'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { getNdTrackCount } = require('../src/providers/navidrome');

test('the track count asks for one row, never an unlimited page, including after a token refresh', async t => {
  const db = new Database(':memory:');
  require('../src/db/schema')(db);
  const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
  insert.run('navidrome_url', 'http://navidrome.test');
  insert.run('navidrome_user', 'user');
  insert.run('navidrome_password', 'password');

  const songRequests = [];
  const responses = [];
  let logins = 0;
  const previous = global.fetch;
  global.fetch = async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/auth/login') return Response.json({ token: `token-${++logins}` });
    songRequests.push([searchParams.get('_start'), searchParams.get('_end')]);
    const response = songRequests.length === 1
      ? new Response('expired', { status: 401 })
      : Response.json([{ id: 'a' }], { headers: { 'x-total-count': '55928' } });
    responses.push(response);
    return response;
  };
  t.after(() => { global.fetch = previous; db.close(); });

  assert.equal(await getNdTrackCount(db), 55928);
  // _end=0 means "no limit" to Navidrome and loads the whole library.
  assert.deepEqual(songRequests, [['0', '1'], ['0', '1']]);
  assert.equal(logins, 2);
  assert.ok(responses.every(r => r.bodyUsed));
});
