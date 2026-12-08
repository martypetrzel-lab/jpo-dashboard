import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { once } from 'node:events';
import { createTestDatabase } from '../test-support/database.js';
import { pool } from '../db.js';

const asset = path => fs.readFileSync(new URL('../public/'+path, import.meta.url), 'utf8');

test('tab polling handles the baseline, duplicates, hidden tabs, errors and return to foreground', async () => {
  const title = 'FireWatch CZ – Přehled a statistiky zásahů JPO';
  const window = {}, listeners = {};
  const document = { title, hidden: false, addEventListener(name, fn) { listeners[name] = fn; } };
  let clock = 0, tick, polls = 0, refreshed = 0;
  let ids = ['before'];
  vm.runInNewContext(asset('live-tab.js'), {
    window, document, Date: { now: () => clock }, AbortSignal,
    clearTimeout() {}, setTimeout(fn, ms) { assert.equal(ms, 60_000); tick = fn; },
    async fetch(url) { assert.equal(url, '/api/events/recent-for-tab'); polls++; return { ok: ids !== null, async json() { return { ok: true, ids }; } }; },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function step(next) { ids = next; clock += 60_000; tick(); await flush(); }
  window.FireWatchLiveTab.start({ refresh() { refreshed++; } });
  await flush();
  assert.equal(document.title, title);
  assert.equal(refreshed, 0);
  await step(['before', 'new']);
  assert.equal(refreshed, 1);
  assert.match(document.title, /1 nový výjezd/);
  document.hidden = true;
  await step(['before', 'new', 'other', 'other']);
  assert.equal(refreshed, 1, 'hidden tabs only use the lightweight endpoint');
  assert.match(document.title, /2 nové výjezdy/);
  await step(null);
  assert.match(document.title, /2 nové výjezdy/);
  document.hidden = false;
  listeners.visibilitychange();
  assert.equal(refreshed, 2, 'resume refreshes after a minute without refreshing the page itself');
  assert.equal(polls, 4);
  await step(['before', 'new', 'other']);
  assert.equal(document.title, title);
  await step(['before', 'new', 'other', 'last', 'last']);
  assert.match(document.title, /1 nový výjezd/);
  assert.match(asset('index.html'), /live-tab\.js[^\n]*\n[^\n]*app\.js\?v=[a-z0-9-]+/);
  assert.match(asset('app.js'), /FireWatchLiveTab\.start\([\s\S]*?loadAll\(\{ auto: true \}\)/);
});

test('public tab endpoint returns only recent JPO IDs, independent of filters or later updates', async t => {
  const database = await createTestDatabase();
  const { app } = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await database.close(); });
  const fresh = new Date(Date.now() - 3_000).toISOString();
  const old = '2020-01-01T00:00:00Z';
  for (const [id, source, occurred, inserted, jpo] of [
    ['live-tab-new-stc', 'stredocesky', fresh, fresh, true],
    ['live-tab-new-pak', 'pardubicky', fresh, fresh, true],
    ['live-tab-non-jpo', 'praha', fresh, fresh, false],
    ['live-tab-archive', 'stredocesky', old, fresh, true],
    ['live-tab-old-updated', 'stredocesky', fresh, old, true],
  ]) {
    await pool.query(`INSERT INTO events(id,title,link,source,reported_at,pub_date,created_at,last_seen_at,is_jpo_event)
      VALUES($1,'Test','https://example.test/',$2,$3,$3,$4,$5,$6)`, [id, source, occurred, inserted, fresh, jpo]);
  }
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/events/recent-for-tab?source=praha`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, ids: ['live-tab-new-stc', 'live-tab-new-pak'] });
});
