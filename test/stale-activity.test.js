import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from '../test-support/database.js';
import {pool,getEventsFiltered,countEventsFiltered,getStatsFiltered} from '../db.js';
import {staleActivityDecision,inferStaleActivities} from '../stale-activity.js';
import {annotateEventTime} from '../time-model.js';
import '../public/event-utils.js';
let db;
const now=Date.now();
const old=new Date(now-40*86400000).toISOString();
const fresh=new Date(now-3600000).toISOString();
before(async()=>{db=await createTestDatabase();await pool.query('UPDATE observation_model_control SET enabled=TRUE');});
after(async()=>await db.close());
const row=id=>pool.query('SELECT * FROM events WHERE id=$1',[id]).then(r=>r.rows[0]);
test('old unconfirmed imports retire; failed checks and repeated unknown content cannot refresh activity',()=>{
  const e={source_kind:'rss',is_closed:false,source_updated_at:old,pub_date:old,last_seen_at:old,status_source:'explicit_open',source_status:'neupřesněno',last_source_check_at:fresh,reconciliation_error:'network_error'};
  assert.ok(staleActivityDecision(e,{now}));
  assert.ok(staleActivityDecision({...e,status_source:'source_estimated_unknown',last_seen_at:fresh},{now}));
  assert.equal(staleActivityDecision({...e,source_updated_at:fresh,pub_date:fresh,last_seen_at:fresh},{now}),null);
  assert.equal(staleActivityDecision({...e,manual_status_override:'active'},{now}),null);
  assert.equal(staleActivityDecision({...e,esp_observed_at:fresh},{now}),null);
  assert.ok(staleActivityDecision({...e,esp_observed_at:old,last_seen_at:fresh},{now}));
  assert.equal(staleActivityDecision({...e,status_source:'explicit_open',source_status:'probíhá zásah',normalized_status:'active',reconciliation_error:null},{now}),null);
});
test('inferred closures leave the active lists and counts without fabricating an end or duration',async()=>{
  for(const [id,status,seen,esp] of [['old:traffic','explicit_open',old,null],['old:unknown','source_estimated_unknown',fresh,null],['live:esp','explicit_open',old,fresh],['live:today','explicit_open',fresh,null]]){
    await pool.query(`INSERT INTO events(id,title,link,source_kind,source,external_id,is_closed,pub_date,source_updated_at,last_seen_at,first_seen_at,status_source,source_status,esp_observed_at)
      VALUES($1,'Test','https://example.test','rss','stredocesky',$1,false,$2::text,$2::text,$3,($2::text)::timestamptz,$4,'neupřesněno',$5)`,[id,id==='live:today'?fresh:old,seen,status,esp]);
  }
  const before=await row('old:traffic');
  const result=await inferStaleActivities(pool);assert.deepEqual(result.inferred.map(x=>x.id).sort(),['old:traffic','old:unknown']);
  const e=await row('old:traffic');
  assert.equal(e.is_closed,true);assert.equal(e.closure_inferred,true);assert.equal(e.status_source,'inferred_stale_closed');
  assert.equal(e.closed_observed_at,null);assert.equal(e.end_time_iso,null);assert.equal(e.duration_seconds,null);
  assert.equal(new Date(e.last_seen_at).toISOString(),new Date(before.last_seen_at).toISOString());
  assert.equal(annotateEventTime(e).duration_seconds,null);assert.equal(globalThis.FireWatchData.durationText(e),'—');
  assert.ok(globalThis.FireWatchData.durationInfo(e).tooltip.includes('Pravděpodobně ukončeno'));
  assert.equal((await getEventsFiltered({day:'all',status:'open'},100)).length,2);
  assert.equal(await countEventsFiltered({day:'all',status:'open'}),2);
  assert.equal((await getStatsFiltered({day:'all'})).openVsClosed.open,2);
  assert.equal((await inferStaleActivities(pool)).inferred.length,0);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM stale_activity_audit')).rows[0].n,2);
});
test('replaying an old unknown source does not resurrect the retired event',async()=>{
  await pool.query(`UPDATE events SET is_closed=false,status_source='explicit_open',status_text='neupřesněno',
    normalized_status='active',last_source_check_at=NOW(),reconciliation_error=NULL,source_status='neupřesněno' WHERE id='old:traffic'`);
  const e=await row('old:traffic');assert.equal(e.is_closed,true);assert.equal(e.closure_inferred,true);assert.equal(e.closed_observed_at,null);
});
test('a genuinely fresh positive observation can reopen the record, but cannot invent continuity across the gap',async()=>{
  await pool.query(`UPDATE events SET is_closed=false,status_source='explicit_open',normalized_status='active',
    last_source_check_at=NOW(),reconciliation_error=NULL,source_status='probíhá zásah',status_text='probíhá zásah' WHERE id='old:traffic'`);
  const e=await row('old:traffic');assert.equal(e.is_closed,false);assert.equal(e.closure_inferred,false);
  assert.equal(e.registration_was_open,null);assert.equal(annotateEventTime(e).duration_seconds,null);
});
