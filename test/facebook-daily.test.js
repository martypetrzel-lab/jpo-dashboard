import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from '../test-support/database.js';
import {pool} from '../db.js';
import {facebookDailyWindow,formatFacebookDaily,makeFacebookDaily,readFacebookDailyRows} from '../facebook-daily.js';
const testClock=new Date('2026-12-09T06:00:00Z');
const day='2026-12-08';
const incident={id:'a',source:'stredocesky',source_kind:'esp',event_type:'fire',is_jpo_event:true,title:'never publish title'};
test('07:00 follows Czech daylight saving and never catches up outside the short window',()=>{
  assert.deepEqual(facebookDailyWindow(testClock),{day,today:'2026-12-09'});
  assert.equal(facebookDailyWindow(new Date('2026-07-14T05:00:00Z')).day,'2026-07-13');
  assert.equal(facebookDailyWindow(new Date('2026-12-09T05:59:59Z')),null);
  assert.equal(facebookDailyWindow(new Date('2026-12-09T06:10:00Z')),null);
});
test('summarizes only public recorded incidents, keeps source caveats, and hides private details',()=>{
  const text=formatFacebookDaily(day,[incident,incident,{...incident,id:'b',source:'plzensky'},{...incident,id:'c',is_jpo_event:false},{...incident,id:'d',source_kind:'manual'}]);
  assert.match(text,/Evidované zásahy: 2/);
  assert.match(text,/Plzeňský \(jen ukončené\)/);
  assert.match(text,/nikoli o úplný součet/);
  assert.doesNotMatch(text,/never publish title/);
});
test('only one publish claim per date across processes, and wrong identities are never allowed to post',async()=>{
  const db=await createTestDatabase();
  try{
    await pool.query(`INSERT INTO events(id,title,link,source,source_kind,event_type,first_seen_at,pub_date)
      VALUES ('y','incident','https://example.test/event','stredocesky','esp','fire','2026-12-08T11:00:00Z','2026-12-09T05:30:00Z')`);
    assert.deepEqual((await readFacebookDailyRows(pool,day,'2026-12-09')).map(x=>x.id),['y']);
    await pool.query(`INSERT INTO ingest_log (source,created_at)
      SELECT 'esp32_firewatch_v1', ts FROM generate_series('2026-12-07T23:00:00Z'::timestamptz,'2026-12-08T22:00:00Z'::timestamptz, INTERVAL '1 hour') ts`);
    const calls=[];const logs=[];
    const setup=who=>makeFacebookDaily({token:'dummy-local-only',pool,getRows:async()=>[incident],log:v=>logs.push(v),
      fetchImpl:async(url,init)=>{calls.push({url,method:init.method,header:init.headers.Authorization});
        return new Response(JSON.stringify({id:init.method==='GET'?who:'61587385144926_12'}));}});
    await setup('not-the-page').run(testClock);
    assert.deepEqual(calls.map(x=>x.method),['GET']);
    assert.match(logs[0],/wrong_page_token/);
    await pool.query("DELETE FROM app_settings WHERE key LIKE 'firewatch_fb_daily:%'");
    await setup('61587385144926').run(testClock);
    await setup('61587385144926').run(testClock);
    assert.deepEqual(calls.slice(1).map(x=>x.method),['GET','POST']);
    assert.ok(calls.every(x=>!x.url.includes('dummy-local-only')&&x.header==='Bearer dummy-local-only'));
    assert.match(logs[1],/published/);
    assert.doesNotMatch(logs.join(','),/dummy-local-only/);
    await pool.query("DELETE FROM app_settings WHERE key LIKE 'firewatch_fb_daily:%'");
    await pool.query("DELETE FROM ingest_log");
    await setup('61587385144926').run(testClock);
    assert.equal(calls.length,3);
    assert.match(logs[2],/skipped_sparse_data/);
  }finally{await db.close();}
});
