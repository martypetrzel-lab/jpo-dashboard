import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createTestDatabase } from '../test-support/database.js';
import { createRegionalWeatherCache, regionalWeatherCoverage, regionalWeatherSummaryText } from '../regional-weather-cache.js';

const data = { current: { temperature_2m: 8 }, hourly: { time: ['2026-12-20T08:00'] } };
const min = 60_000;

test('one refresh per zone; a 429 stops uncached requests across zones and honors Retry-After', async () => {
  let time = 0, calls = 0;
  let rejected = false;
  const get = createRegionalWeatherCache({ now: () => time, ttlMs: 60 * min, async load() {
    calls++;
    if (rejected) throw Object.assign(new Error('weather_provider_http_429'), { status: 429, retryAfter: '1800' });
    return data;
  }});
  await Promise.all([get({id:'a'}), get({id:'a'})]);
  assert.equal(calls, 1);
  rejected = true;
  await assert.rejects(get({id:'b'}), /429/);
  assert.equal((await get({id:'a'}))._cached, true);
  time += 29 * min;
  await assert.rejects(get({id:'c'}), /provider_cooldown/);
  assert.equal(calls, 2);
  time += min;
  rejected = false;
  await get({id:'c'});
  time += 31 * min;
  assert.equal((await get({id:'a'}))._cached, false);
  assert.equal(calls, 4);
});

test('coverage distinguishes zero, partial and complete without claiming an all-clear', () => {
  assert.match(regionalWeatherSummaryText(regionalWeatherCoverage(0,12)), /nejsou dostupná/);
  assert.match(regionalWeatherSummaryText(regionalWeatherCoverage(2,12)), /2 z 12.*nelze posoudit celý kraj/);
  assert.match(regionalWeatherSummaryText(regionalWeatherCoverage(12,12)), /není aktuálně výrazná/);
});

test('public weather endpoint: first zone available, remaining zones limited; retry does not fan out', async t => {
  const database = await createTestDatabase();
  const { app } = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const realFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = realFetch; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await database.close(); });
  let calls = 0;
  globalThis.fetch = async url => {
    assert.equal(new URL(url).hostname, 'api.open-meteo.com');
    if (++calls === 1) return Response.json(data);
    return new Response(null, {status:429, headers:{'Retry-After':'1800'}});
  };
  const path = `http://127.0.0.1:${server.address().port}/api/weather/regions/anomalies`;
  const result = await (await realFetch(path)).json();
  assert.equal(result.ok, true);
  assert.deepEqual(result.weather.coverage, {available:1, total:12, status:'partial'});
  assert.match(result.weather.summary.text, /1 z 12/);
  assert.equal(result.weather.errors.length, 11);
  await realFetch(path + '?days=7');
  assert.equal(calls, 2);
});
