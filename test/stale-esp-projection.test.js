import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from '../test-support/database.js';
import {pool,getEventsFiltered,getEventDetailById,getEventById,getEventsForPeriod,countEventsFiltered,getStatsFiltered} from '../db.js';
import {isStaleEspActivity,projectStaleEspActivity,staleActivityDecision,inferStaleActivities} from '../stale-activity.js';
import {annotateEventTime,durationForEvent} from '../time-model.js';
import '../public/event-utils.js';

test('stale ESP read model does not assert a closure, duration, or active status',()=>{
  const now=Date.now(),old=new Date(now-12*86400000).toISOString(),fresh=new Date(now-60000).toISOString();
  const raw={source:'pardubicky',source_kind:'esp',id:'test',is_closed:false,normalized_status:'active',status_text:'SaP na místě',source_status:'SaP na místě',status_source:'explicit_open',esp_observed_at:old,esp_first_observed_at:old,esp_first_observed_open:true,last_seen_at:fresh,last_source_check_at:fresh,alarm_level:2,end_time_iso:null};
  assert.equal(isStaleEspActivity(raw,now),true);
  assert.equal(staleActivityDecision(raw,{now}),null);
  const event=annotateEventTime(projectStaleEspActivity(raw,now),now);
  assert.equal(event.normalized_status,'unknown');
  assert.equal(event.is_closed,false);
  assert.equal(event.source_status,'SaP na místě');
  assert.equal(event.esp_observed_at,old);
  assert.equal(event.end_time_iso,null);
  assert.equal(event.alarm_level,2);
  assert.equal(event.duration_seconds,null);
  assert.equal(event.duration_min,null);
  assert.equal(event.duration_enabled,false);
  assert.equal(durationForEvent(raw,now),null);
  assert.equal(FireWatchData.isActive(event),false);
  assert.equal(FireWatchData.pardubickyOnScene(event),false);
  assert.equal(FireWatchData.durationText(event,now),'—');
  assert.match(FireWatchData.durationInfo(event,now).tooltip,/nelze doložit/);
  assert.equal(isStaleEspActivity({...raw,esp_observed_at:fresh},now),false);
  assert.equal(isStaleEspActivity({...raw,manual_status_override:'active'},now),false);
  const closed={...raw,is_closed:true,normalized_status:'completed',esp_duration_seconds:'450'};
  assert.equal(isStaleEspActivity(closed,now),false);
  assert.equal(annotateEventTime(closed,now).duration_seconds,450);
});
test('stale ESP records remain in original history, leave current view and counts, and recover on fresh evidence',async()=>{
  const db=await createTestDatabase();
  try{
    const old=new Date(Date.now()-12*86400000).toISOString(),fresh=new Date(Date.now()-60000).toISOString();
    const day=old.slice(0,10),next=new Date(Date.parse(old)+86400000).toISOString().slice(0,10);
    for(const [id,seen,closed] of [['stale-pak',old,false],['current-pak',fresh,false],['closed-pak',old,true]]){
      await pool.query(`INSERT INTO events(id,title,link,source,source_kind,external_id,is_jpo_event,is_closed,normalized_status,status_source,status_text,source_status,pub_date,first_seen_at,esp_observed_at,esp_first_observed_at,esp_first_observed_open,last_seen_at)
        VALUES($1,$1,'https://example.test','pardubicky','esp',$1,TRUE,$2,$3,$4,$5,$5,$6::text,$6::timestamptz,$7::timestamptz,$6::timestamptz,TRUE,NOW())`,[id,closed,closed?'completed':'active',closed?'explicit_closed':'explicit_open',closed?'Ukončená':'SaP na místě',old,seen]);
    }
    const raw=await getEventById('stale-pak');
    assert.equal(raw.normalized_status,'active');
    assert.equal(raw.is_closed,false);
    const all=await getEventsFiltered({source:'pardubicky',day:'all'},100);
    assert.equal(all.length,3);
    const historical=all.find(x=>x.id==='stale-pak');
    assert.equal(historical.activity_stale,true);
    assert.equal(historical.normalized_status,'unknown');
    assert.equal(historical.is_carryover_active,false);
    assert.equal(historical.carryover_days,0);
    assert.equal((await getEventDetailById('stale-pak')).activity_stale,true);
    assert.equal((await getEventsForPeriod(day,next)).find(x=>x.id==='stale-pak').activity_stale,true);
    for(const f of [{source:'pardubicky',day:'today'},{source:'pardubicky',day:'all',status:'open'}]){
      assert.deepEqual((await getEventsFiltered(f,100)).map(x=>x.id),['current-pak']);
      assert.equal(await countEventsFiltered(f),1);
    }
    assert.equal((await getStatsFiltered({source:'pardubicky',day:'all'})).openVsClosed.open,1);
    assert.equal((await getStatsFiltered({source:'pardubicky',day:'all'})).openVsClosed.closed,1);
    assert.equal((await inferStaleActivities(pool)).inferred.length,0);
    assert.equal((await getEventById('stale-pak')).normalized_status,'active');
    await pool.query("UPDATE events SET esp_observed_at=NOW() WHERE id='stale-pak'");
    const recovered=await getEventDetailById('stale-pak');
    assert.equal(recovered.activity_stale,undefined);
    assert.equal(recovered.normalized_status,'active');
    assert.equal((await getEventsFiltered({source:'pardubicky',day:'today'},100)).length,2);
    assert.equal((await getEventById('stale-pak')).end_time_iso,null);
  } finally {await db.close();}
});
