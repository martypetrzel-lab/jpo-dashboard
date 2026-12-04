import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {pool} from '../db.js';
import {createTestDatabase} from '../test-support/database.js';
import {backfillObservations,ensureObservationSchema} from '../observation-store.js';
import {historicalObservation,registrationSeconds} from '../observation-model.js';
import {annotateEventTime} from '../time-model.js';
import '../public/event-utils.js';
process.env.ESP_API_KEY=crypto.randomUUID();
process.env.API_KEY=crypto.randomUUID();
const {app}=await import('../server.js');
let db,server,base;
const initial=Date.now()-7200000;
const ts=(offset=0)=>new Date(initial+offset).toISOString();
const row=id=>pool.query('SELECT * FROM events WHERE id=$1',[id]).then(r=>r.rows[0]);
before(async()=>{db=await createTestDatabase();server=app.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;});
after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();});
async function seed(id,patch={}) {
  await pool.query(`INSERT INTO events(id,title,link,source,external_id,source_kind,is_closed,first_seen_at,first_seen_status,first_seen_was_open,
    status_changed_at,normalized_status,duration_min,duration_source,end_time_iso,esp_first_observed_at,esp_first_observed_open,esp_closed_observed_at,esp_observed_at)
    VALUES($1,'Test','https://example.test','stredocesky',$1,'rss',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
  [id,patch.is_closed??true,patch.first_seen_at??ts(),patch.first_seen_status??'probíhá zásah',patch.first_seen_was_open===undefined?true:patch.first_seen_was_open,
    patch.status_changed_at??ts(95000),patch.normalized_status??'completed',patch.duration_min??999,patch.duration_source??null,
    patch.end_time_iso??ts(30000),patch.esp_first_observed_at??null,patch.esp_first_observed_open??null,patch.esp_closed_observed_at??null,patch.esp_observed_at??null]);
}
test('historical planner uses first registration and observed closure; source clocks never replace missing evidence',()=>{
  const e={first_seen_at:ts(),first_seen_was_open:true,first_seen_status:'nová',is_closed:true,normalized_status:'completed',status_changed_at:ts(95000),end_time_iso:ts(30000),pub_date:ts(90000)};
  assert.equal(historicalObservation(e).seconds,95);
  assert.equal(historicalObservation({...e,first_closed_audit:ts(65000)}).seconds,65);
  assert.equal(historicalObservation({...e,status_changed_at:null}).seconds,null);
  assert.equal(historicalObservation({...e,first_seen_was_open:null}).seconds,null);
  assert.equal(historicalObservation({...e,first_seen_status:'ukončená',first_seen_was_open:false}).reason,'first_seen_closed');
  assert.equal(historicalObservation({...e,status_changed_at:ts(-1000)}).seconds,null);
  assert.equal(historicalObservation({...e,duration_source:'estimated_stale_close'}).seconds,null);
  assert.equal(historicalObservation({...e,duration_source:'manual'}).reason,'manual_preserved');
});
test('dry-run previews existing history without changing events, enabling clocks or writing audit',async()=>{
  await seed('history:measured');
  await seed('history:audit',{status_changed_at:ts(600000)});
  await pool.query(`INSERT INTO event_reconciliation_audit(event_id,source,previous_normalized_status,new_normalized_status,checked_at)
    VALUES('history:audit','stredocesky','active','completed',$1)`,[ts(153000)]);
  await seed('history:closed',{first_seen_was_open:false,first_seen_status:'ukončená'});
  await seed('history:unknown',{first_seen_was_open:null,first_seen_status:''});
  await seed('history:live',{is_closed:false,normalized_status:'active'});
  await seed('history:manual',{duration_source:'manual',duration_min:10});
  await seed('history:esp',{first_seen_at:ts(300000),first_seen_status:'ukončená',status_changed_at:ts(199000),esp_first_observed_at:ts(),esp_first_observed_open:true,esp_closed_observed_at:ts(199000),esp_observed_at:ts(199000)});
  const r=await backfillObservations(pool,{apply:false,batchSize:2});
  assert.equal(r.scanned,7);assert.equal(r.closed_measured,3);assert.equal(r.live,1);assert.equal(r.unknown,2);assert.equal(r.manual_preserved,1);
  assert.equal((await row('history:measured')).observation_model_version,0);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM observation_backfill_audit')).rows[0].n,0);
  assert.equal((await pool.query('SELECT enabled FROM observation_model_control')).rows[0].enabled,false);
});
test('backfill preserves old values, calculates seconds, saves audit and is idempotent',async()=>{
  const r=await backfillObservations(pool,{apply:true,batchSize:2});assert.equal(r.updated,7);
  let e=await row('history:measured');assert.equal(Number(e.duration_seconds),95);assert.equal(e.duration_min,999);
  assert.equal(annotateEventTime(e).duration_seconds,95);assert.equal(globalThis.FireWatchData.durationText(e),'≈ 00:01:35');
  assert.equal(Number((await row('history:audit')).duration_seconds),153);
  assert.equal(Number((await row('history:esp')).duration_seconds),199);
  assert.equal(annotateEventTime(await row('history:closed')).duration_seconds,null);
  assert.equal(annotateEventTime(await row('history:unknown')).duration_seconds,null);
  assert.equal(annotateEventTime(await row('history:manual')).duration_min,10);
  const before=(await pool.query("SELECT previous_values FROM observation_backfill_audit WHERE event_id='history:measured'")).rows[0].previous_values;
  assert.equal(before.duration_min,999);
  assert.equal((await backfillObservations(pool,{apply:true})).updated,0);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM observation_backfill_audit')).rows[0].n,7);
});
test('future server events including unknown nonclosed states start once and close once, with a durable journal',async()=>{
  await pool.query("INSERT INTO events(id,title,link,source,source_kind,is_closed) VALUES('runtime:live','Live','https://example.test','stredocesky','rss',false)");
  let e=await row('runtime:live');assert.equal(e.registration_was_open,true);assert.equal(e.observation_model_version,1);
  const registered=e.registered_at;
  assert.equal(registrationSeconds(e,Date.parse(registered)+95000),95);
  assert.equal(globalThis.FireWatchData.durationText(e,Date.parse(registered)+95000),'≈ 00:01:35');
  await pool.query("UPDATE events SET pub_date=$1,status_text='nový název',is_closed=false WHERE id='runtime:live'",[ts(-999999)]);
  assert.equal(new Date((await row('runtime:live')).registered_at).toISOString(),new Date(registered).toISOString());
  await pool.query("UPDATE events SET is_closed=true WHERE id='runtime:live'");
  e=await row('runtime:live');const closed=e.closed_observed_at;assert.ok(closed);
  await pool.query("UPDATE events SET is_closed=true,end_time_iso=$1 WHERE id='runtime:live'",[ts(-999999)]);
  assert.equal(new Date((await row('runtime:live')).closed_observed_at).toISOString(),new Date(closed).toISOString());
  const history=(await pool.query("SELECT kind FROM event_observation_history WHERE event_id='runtime:live'")).rows;
  assert.deepEqual(history.map(x=>x.kind).sort(),['closure','registration']);
  await pool.query("UPDATE events SET is_closed=false WHERE id='runtime:live'");
  const reopened=await row('runtime:live');
  assert.equal(reopened.observation_reason,'reopened');
  assert.equal(registrationSeconds(reopened,Date.now()+3600000),null);
  assert.equal(reopened.duration_seconds,null);
  assert.equal(new Date(reopened.closed_observed_at).toISOString(),new Date(closed).toISOString());
  await pool.query("UPDATE events SET is_closed=true WHERE id='runtime:live'");
  assert.equal(annotateEventTime(await row('runtime:live')).duration_seconds,null);
  assert.equal(annotateEventTime(await row('runtime:live')).closed_observed_at,null);
});
test('legacy reopened rows hide the old closure and duration in API, CSV and browser',async()=>{
  await seed('runtime:legacy-reopened',{is_closed:false,normalized_status:'active'});
  await pool.query(`UPDATE events SET registered_at=$1,registration_was_open=true,
    closed_observed_at=$2,duration_seconds=327,observation_model_version=1,observation_reason='measured'
    WHERE id='runtime:legacy-reopened'`,[ts(),ts(327000)]);
  const e=await row('runtime:legacy-reopened');
  assert.equal(globalThis.FireWatchData.durationText(e),'—');
  assert.match(globalThis.FireWatchData.durationInfo(e).tooltip,/znovu otevřen/);
  const event=(await fetch(base+'/api/events/'+e.id+'/detail').then(r=>r.json())).event;
  assert.equal(event.is_closed,false);
  assert.equal(event.closed_observed_at,null);
  assert.equal(event.duration_seconds,null);
  assert.equal(event.observation_reason,'reopened');
  const csv=await fetch(base+'/api/export.csv?day=all&limit=100').then(r=>r.text());
  assert.ok(!csv.includes('00:05:27'));
  await pool.query("UPDATE events SET is_closed=true WHERE id='runtime:legacy-reopened'");
  assert.equal((await row(e.id)).observation_reason,'reopened');
});
test('first observed closed is not a fabricated zero duration',async()=>{
  await pool.query("INSERT INTO events(id,title,link,source_kind,is_closed) VALUES('runtime:closed','Closed','https://example.test','rss',true)");
  const e=await row('runtime:closed');assert.equal(e.registration_was_open,false);assert.equal(registrationSeconds(e),null);assert.equal(globalThis.FireWatchData.durationText(e),'—');
});
test('ESP endpoint retains original device times with the new database capture enabled',async()=>{
  const iso=offset=>new Date(Math.floor(initial/1000)*1000+offset).toISOString().replace('.000Z','Z');
  const e={id:'RSS_FEED_990001',title:'technická pomoc - Kladno',link:'https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/990001/',
    descriptionRaw:'stav: ukončená<br>Kladno',statusText:'ukončená',isClosed:true,
    firstObservedAt:iso(0),firstObservedOpen:true,observedAt:iso(153000),closedObservedAt:iso(153000),durationSeconds:153};
  const response=await fetch(base+'/api/ingest/esp',{method:'POST',headers:{'Content-Type':'application/json','X-ESP-Key':process.env.ESP_API_KEY},body:JSON.stringify({source:'esp32_firewatch_v1',items:[e]})});
  assert.equal(response.status,200);assert.deepEqual((await response.json()).acknowledged,[e.id]);
  const stored=await row(e.id);assert.equal(Number(stored.duration_seconds),153);assert.equal(new Date(stored.registered_at).toISOString(),new Date(e.firstObservedAt).toISOString());
  const detail=await fetch(base+'/api/events/'+e.id+'/detail').then(r=>r.json());assert.equal(detail.event.duration_seconds,153);assert.equal(detail.event.duration_source,'registered_to_closed_observation');
});
test('ESP RSS relay keeps reopen and final closure separate from the first observed closure',async()=>{
  const id='RSS_FEED_990002';
  const relay=async(status)=>{
    const xml=`<rss version="2.0"><channel><item><title>technická pomoc - Slaný</title><link>https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/990002/</link><guid>${id}</guid><pubDate>${new Date().toUTCString()}</pubDate><description>stav: ${status}&lt;br&gt;Slaný</description></item></channel></rss>`;
    const res=await fetch(base+'/api/ingest/esp/rss',{method:'POST',
      headers:{'Content-Type':'application/rss+xml','X-ESP-Key':process.env.ESP_API_KEY},body:xml});
    assert.equal(res.status,200);
    assert.equal((await res.json()).accepted,1);
  };
  await relay('nová');
  await relay('ukončená');
  const firstClose=(await row(id)).closed_observed_at;
  assert.ok(firstClose);
  await relay('neupřesněno');
  assert.equal((await row(id)).is_closed,false);
  assert.equal((await row(id)).observation_reason,'reopened');
  await relay('ukončená');
  const closed=await row(id);
  assert.equal(closed.is_closed,true);
  assert.equal(closed.observation_reason,'reopened');
  assert.equal(closed.duration_seconds,null);
  assert.equal(new Date(closed.closed_observed_at).toISOString(),new Date(firstClose).toISOString());
});
test('reinstalling capture schema preserves clocks and activation',async()=>{
  const old=await row('history:esp');await ensureObservationSchema(pool);assert.equal((await pool.query('SELECT enabled FROM observation_model_control')).rows[0].enabled,true);
  assert.equal(new Date((await row('history:esp')).closed_observed_at).toISOString(),new Date(old.closed_observed_at).toISOString());
});
test('CSV export keeps the same second-precision duration and does not invent missing history',async()=>{
  const response=await fetch(base+'/api/export.csv?day=all&limit=100');assert.equal(response.status,200);
  const text=await response.text();assert.ok(text.includes('≈ 00:01:35'));assert.ok(text.includes('≈ 00:02:33'));
  assert.ok(text.includes(';—;'));assert.ok(!text.includes('999 min'));
});
