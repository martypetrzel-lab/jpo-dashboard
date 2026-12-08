import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {createTestDatabase} from '../test-support/database.js';
import {pool,autoCloseStaleOpenEvents,listReconciliationCandidates,reconcileSourceObservation,recordReconciliationFailure,initDb,getEspDeviceStatus} from '../db.js';
import {parseEspBatch} from '../esp-source.js';
import {readRssConfig} from '../rss-worker.js';
import {annotateEventTime} from '../time-model.js';
import '../public/event-utils.js';
process.env.API_KEY=crypto.randomUUID();
process.env.ESP_API_KEY=crypto.randomUUID();
process.env.STREDOCESKY_SOURCE='esp';
const {app,geocoder}=await import('../server.js');
let db,server,base;
const originalLookup=geocoder.lookup;
before(async()=>{
  db=await createTestDatabase();
  geocoder.lookup=async()=>({precision:'failed',failure_reason:'test_offline'});
  server=app.listen(0,'127.0.0.1'); await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{geocoder.lookup=originalLookup;server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();});
const iso=ms=>new Date(ms).toISOString().replace('.000Z','Z');
const first=Math.floor((Date.now()-3600000)/1000)*1000;
const event=(id='RSS_FEED_900001')=>({id,title:'technická pomoc - Kladno',link:'https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/'+id.slice(9)+'/',
  descriptionRaw:'stav: neupřesněno<br>Kladno<br>okres Kladno',statusText:'neupřesněno',isClosed:false,
  pubDate:iso(first),firstObservedAt:iso(first),firstEpoch:first/1000,firstObservedOpen:true,observedAt:iso(first+10000)});
async function request(route,body,key=process.env.ESP_API_KEY,header='X-ESP-Key'){
  const r=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',[header]:key},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:r.status,data:await r.json()};
}
const send=items=>request('/api/ingest/esp',{source:'esp32_firewatch_v1',items});
const rssXml=({id='910001',status='probíhá zásah',title='Požár nízké budovy - Kladno'}={})=>`<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>Test</title><item>
<guid>RSS_FEED_${id}</guid><title>${title}</title>
<link>https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/${id}/</link>
<description><![CDATA[stav: ${status}<br>Kladno<br>okres Kladno]]></description>
<pubDate>${new Date().toUTCString()}</pubDate>
</item></channel></rss>`;
async function sendRss(xml,headers={}){
  const r=await fetch(base+'/api/ingest/esp/rss',{method:'POST',headers:{'Content-Type':'application/rss+xml','X-ESP-Key':process.env.ESP_API_KEY,...headers},body:xml});
  return {status:r.status,data:await r.json()};
}

test('redesigned public app serves its theme and retires Talk assets',async()=>{
  const page=await fetch(base+'/');
  assert.equal(page.status,200);
  const html=await page.text();
  assert.match(html,/redesign\.css/);
  assert.doesNotMatch(html,/FireWatch Talk|radio\.js|radio\.css|data-workspace="talk"/);
  const theme=await fetch(base+'/redesign.css');
  assert.equal(theme.status,200);
  assert.match(await theme.text(),/prefers-reduced-motion/);
  for(const asset of ['/radio.js','/radio.css']) assert.equal((await fetch(base+asset)).status,404);
});
test('separate ESP key cannot access other-region ingest; existing key cannot send ESP data',async()=>{
  assert.equal((await request('/api/ingest/esp',{source:'esp32_firewatch_v1',items:[event()]},process.env.API_KEY)).status,401);
  assert.equal((await request('/api/ingest',{items:[event()]},process.env.ESP_API_KEY,'X-API-Key')).status,401);
  const ready=await request('/api/ingest/esp/status');assert.equal(ready.status,200);assert.equal(ready.data.authority,'esp');
});
test('all Central direct import labels are blocked, including a spoofed ESP label',async()=>{
  for(const source of ['server_rss_worker','github_actions_rss','github_actions_rss2json','esp32_firewatch_v1','unknown']){
    const r=await request('/api/ingest',{source,items:[event()]},process.env.API_KEY,'X-API-Key');
    assert.equal(r.status,409);assert.equal(r.data.error,'stredocesky_requires_esp');
  }
  assert.equal(readRssConfig({STREDOCESKY_SOURCE:'esp',RSS_ENABLED:'1'}).enabled,false);
});
test('validate complete batches before writes; reject foreign regions, timestamps, durations and duplicate IDs',async()=>{
  const good=event('RSS_FEED_900002');
  for(const bad of [{...good,link:'https://example.test/1'}, {...good,firstObservedAt:'2026-02-30T10:00:00Z'},
    {...good,observedAt:iso(Date.now()+3600000).replace(/\.\d+Z$/,'Z')}, {...good,durationSeconds:60},
    {...good,isClosed:'false'}, {...good,id:'pardubicky:1'}]){
    assert.equal((await send([event('RSS_FEED_900003'),bad])).status,400);
  }
  assert.equal((await send([good,good])).status,400);
  assert.equal((await pool.query("SELECT id FROM events WHERE id IN ('RSS_FEED_900002','RSS_FEED_900003')")).rows.length,0);
});
test('ESP handoff reuses existing RSS ID and records original observation, not HTTP receipt time',async()=>{
  const e=event();
  await pool.query("INSERT INTO events(id,title,link,source,external_id,source_kind,is_closed,city_text,lat,lon) VALUES($1,'old',$2,'stredocesky',$1,'rss',true,'Kladno',50.1,14.1)",[e.id,e.link]);
  const r=await send([e]);assert.equal(r.status,200);assert.deepEqual(r.data.acknowledged,[e.id]);assert.equal(r.data.updated,1);
  const row=(await pool.query('SELECT * FROM events WHERE id=$1',[e.id])).rows[0];
  assert.equal(row.is_closed,false);assert.equal(row.source_kind,'esp');assert.equal(row.lat,50.1);
  assert.equal(new Date(row.esp_first_observed_at).toISOString(),new Date(first).toISOString());
  assert.equal(new Date(row.esp_observed_at).toISOString(),new Date(first+10000).toISOString());
  assert.equal(annotateEventTime(row,first+95000).duration_seconds,95);
  assert.equal(globalThis.FireWatchData.duration(row,first+95000),1);
});
test('closed observation retains second precision across delayed upload and duplicate retries',async()=>{
  const closed={...event(),isClosed:true,statusText:'ukončená',descriptionRaw:'stav: ukončená<br>Kladno',
    observedAt:iso(first+153000),closedObservedAt:iso(first+153000),durationSeconds:153};
  assert.equal((await send([closed])).status,200);
  const retry=await send([closed]);assert.equal(retry.data.unchanged,1);
  const row=(await pool.query('SELECT * FROM events WHERE id=$1',[closed.id])).rows[0];
  assert.equal(Number(row.esp_duration_seconds),153);assert.equal(row.is_closed,true);
  assert.equal(annotateEventTime(row).duration_seconds,153);
  assert.equal(annotateEventTime(row).duration_is_estimate,true);
  assert.equal(globalThis.FireWatchData.durationText(row),'≈ 0:02:33');
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM events WHERE id=$1',[closed.id])).rows[0].n,1);
});
test('older queued observation is acknowledged without reopening or replacing newer closure',async()=>{
  const r=await send([event()]);assert.equal(r.data.unchanged,1);
  const row=(await pool.query('SELECT * FROM events WHERE id=$1',[event().id])).rows[0];
  assert.equal(row.is_closed,true);assert.equal(Number(row.esp_duration_seconds),153);
});
test('first observed closed has unknown duration; unknown open ESP state never auto-closes',async()=>{
  await send([{...event('RSS_FEED_900004'),firstObservedOpen:false,isClosed:true,statusText:'ukončená'}]);
  let row=(await pool.query("SELECT * FROM events WHERE id='RSS_FEED_900004'")).rows[0];
  assert.equal(annotateEventTime(row).duration_seconds,null);
  await send([event('RSS_FEED_900005')]);
  await pool.query("UPDATE events SET last_seen_at=NOW()-INTERVAL '3 hours',status_source='unknown' WHERE id='RSS_FEED_900005'");
  await autoCloseStaleOpenEvents({staleMinutes:20});
  row=(await pool.query("SELECT * FROM events WHERE id='RSS_FEED_900005'")).rows[0];assert.equal(row.is_closed,false);
});
test('Central reconciliation cannot change ESP records or mark them missing',async()=>{
  const list=await listReconciliationCandidates({source:'all',scope:'full'});
  assert.ok(list.every(x=>x.source!=='stredocesky'));
  const r=await reconcileSourceObservation({source:'stredocesky',externalId:event().id,normalizedStatus:'active',title:'overwrite'});
  assert.equal(r.updated,false);
  await recordReconciliationFailure({source:'stredocesky',externalId:event().id,permanent:true});
  const row=(await pool.query('SELECT * FROM events WHERE id=$1',[event().id])).rows[0];assert.equal(row.is_closed,true);assert.equal(row.source_record_unavailable,false);
});
test('Prague and Pardubice still ingest via their existing key and remain reconciliation candidates',async()=>{
  for(const [source,region,id,externalId] of [['github_actions_praha_atom','praha','praha:esp-check',crypto.randomUUID()],['github_actions_pardubicky_rss','pardubicky','pardubicky:esp-check','900006']]){
    const ext=region==='praha'?'urn:uuid:'+externalId:externalId;
    const item={id,source:region,externalId:ext,title:'Technická pomoc',link:'https://example.test/'+id,
      pubDate:new Date().toISOString(),reportedAt:new Date().toISOString(),isClosed:false,isJpoEvent:true,
      statusSource:region==='praha'?'source_estimated_open':'explicit_open',statusText:'probíhá zásah'};
    const r=await request('/api/ingest',{source,items:[item]},process.env.API_KEY,'X-API-Key');
    assert.equal(r.status,200);assert.equal(r.data.accepted,1);
  }
  const rows=await listReconciliationCandidates({scope:'full'});assert.ok(rows.some(x=>x.source==='praha'));assert.ok(rows.some(x=>x.source==='pardubicky'));
});
test('fresh heartbeat records source availability; stale RSS cannot report fresh source health',async()=>{
  assert.equal((await request('/api/ingest/esp/heartbeat',{lastRssAt:new Date().toISOString(),firmware:'v1.5',batteryMv:3910,batteryPercent:66})).status,200);
  const device=await getEspDeviceStatus();assert.equal(device.firmware,'v1.5');assert.equal(device.battery_mv,3910);assert.equal(device.battery_percent,66);
  assert.equal((await request('/api/ingest/esp/heartbeat',{lastRssAt:iso(first)})).status,400);
});
test('raw RSS relay parses on the server and records battery telemetry without device storage',async()=>{
  const response=await sendRss(rssXml(),{'X-ESP-Firmware':'FireWatchCZ-OLED-v1.5','X-ESP-Battery-MV':'4050','X-ESP-Battery-Percent':'82'});
  assert.equal(response.status,200);assert.equal(response.data.accepted,1);
  const row=(await pool.query("SELECT * FROM events WHERE id='RSS_FEED_910001'")).rows[0];
  assert.equal(row.source,'stredocesky');assert.equal(row.source_kind,'esp');assert.equal(row.is_closed,false);
  const device=await getEspDeviceStatus();assert.equal(device.firmware,'FireWatchCZ-OLED-v1.5');assert.equal(device.battery_percent,82);assert.equal(device.last_item_count,1);
  const admin=await fetch(base+'/api/admin/esp-status');assert.equal(admin.status,401);
});
test('repeated stateless closed RSS relay preserves the first closure time',async()=>{
  const xml=rssXml({id:'910002',status:'ukončená'});
  assert.equal((await sendRss(xml)).status,200);
  const before=(await pool.query("SELECT esp_closed_observed_at FROM events WHERE id='RSS_FEED_910002'")).rows[0].esp_closed_observed_at;
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal((await sendRss(xml)).status,200);
  const afterClose=(await pool.query("SELECT esp_closed_observed_at FROM events WHERE id='RSS_FEED_910002'")).rows[0].esp_closed_observed_at;
  assert.equal(new Date(afterClose).toISOString(),new Date(before).toISOString());
});
test('raw RSS relay rejects missing key and malformed XML',async()=>{
  const badKey=await fetch(base+'/api/ingest/esp/rss',{method:'POST',headers:{'Content-Type':'application/rss+xml','X-ESP-Key':'bad'},body:rssXml({id:'910003'})});
  assert.equal(badKey.status,401);
  assert.equal((await sendRss('<rss>')).status,400);
});
test('missing acknowledgement after commit is retried without duplicate or lost observations',async()=>{
  const original=pool.query;
  let fail=true;
  pool.query=async(sql,values)=>{
    if(fail && String(sql).includes('INSERT INTO ingest_log')) {fail=false;throw new Error('simulated_response_failure');}
    return original(sql,values);
  };
  const e=event('RSS_FEED_900007');
  try { assert.equal((await send([e])).status,500); } finally {pool.query=original;}
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM events WHERE id=$1',[e.id])).rows[0].n,1);
  const retry=await send([e]);assert.equal(retry.status,200);assert.deepEqual(retry.data.acknowledged,[e.id]);assert.equal(retry.data.unchanged,1);
});
test('additive migrations can rerun without losing observations',async()=>{
  await initDb();const row=(await pool.query('SELECT * FROM events WHERE id=$1',[event().id])).rows[0];assert.equal(Number(row.esp_duration_seconds),153);
});

test('regional ESP ingress carries real RSS then verified lifecycle, keeps IDs, and gates legacy writes',async()=>{
  const sendText=async(route,body,type='application/rss+xml',key=process.env.ESP_API_KEY)=>{
    const r=await fetch(base+route,{method:'POST',headers:{'Content-Type':type,'X-ESP-Key':key},body});
    return {status:r.status,data:await r.json()};
  };
  const id='900730';
  const date=new Date().toUTCString();
  const rss=`<rss version="2.0"><channel><title>Pardubice</title><item><title>Město - Část</title><guid>https://www.hzspa.cz/vyjezdy/udalost.php?id=${id}</guid><pubDate>${date}</pubDate><description><![CDATA[<img alt="Požár">]]></description></item></channel></rss>`;
  const route='/api/ingest/esp/feed/pardubicky';
  const detailRoute=route+'/detail/'+id;
  const detail=(status,key=id)=>`<html><title>Detail události ${key}</title><body><p><strong>Typ:</strong> Požár</p><p><strong>Obec:</strong> Město</p><p><strong>Jednotky:</strong> HS Přelouč, HS Holice</p><p><strong>Stav:</strong> ${status}</p></body></html>`;
  assert.equal((await sendText(route,rss,undefined,process.env.API_KEY)).status,401);
  assert.equal((await sendText(route,'<!DOCTYPE rss><rss/>')).status,400);
  assert.equal((await sendText(detailRoute,detail('Ukončená'),'text/html')).status,409);
  const a=await sendText(route,rss);
  assert.equal(a.status,200);assert.equal(a.data.accepted,1);
  assert.equal(a.data.feedHash,crypto.createHash('sha256').update(rss).digest('hex'));
  assert.equal((await sendText(detailRoute,detail('Ukončená','123'),'text/html')).status,400);
  const read=async()=> (await pool.query("SELECT * FROM events WHERE id=$1",['pardubicky:'+id])).rows[0];
  let e=await read();assert.equal(e.normalized_status,'unknown');assert.equal(e.source_kind,'esp');
  assert.equal(new Date(e.pub_date).toISOString(),new Date(date).toISOString());
  assert.equal((await sendText(detailRoute,detail('SaP na místě'),'text/html')).status,200);
  e=await read();assert.equal(e.normalized_status,'active');assert.equal(e.is_closed,false);
  assert.deepEqual(e.responding_units,['HS Přelouč','HS Holice']);
  assert.ok(e.esp_first_observed_at);
  assert.equal(globalThis.FireWatchData.pardubickyOnScene(e),true);
  assert.match(globalThis.FireWatchData.durationText(e),/^≈/);
  await pool.query("UPDATE events SET esp_first_observed_at=esp_first_observed_at-INTERVAL '90 seconds' WHERE id=$1",['pardubicky:'+id]);

  assert.equal((await sendText(detailRoute,detail('Ukončená'),'text/html')).status,200);
  await sendText(route,rss);
  e=await read();assert.equal(e.normalized_status,'completed');assert.equal(e.is_closed,true);
  assert.ok(Number(e.esp_duration_seconds)>=89);
  assert.ok(e.esp_closed_observed_at);
  assert.match(globalThis.FireWatchData.durationText(annotateEventTime(e)),/^≈/);
  assert.equal(globalThis.FireWatchData.pardubickyOnScene(e),false);
  assert.equal(globalThis.FireWatchData.durationText({source:'pardubicky',source_kind:'esp',is_closed:true,esp_first_observed_open:false}), '—');

  assert.equal((await request('/api/ingest',{source:'github_actions_pardubicky_rss',items:[event()]},process.env.API_KEY,'X-API-Key')).status,409);
  assert.equal((await reconcileSourceObservation({source:'pardubicky',externalId:id,normalizedStatus:'active'})).authority,'esp');
  assert.ok((await listReconciliationCandidates({source:'all',scope:'full'})).every(row=>row.source!=='pardubicky'));
});

test('stale Prague feed cannot switch authority, strict ESP-only can block all legacy payloads',async()=>{
  const old=`<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>urn:uuid:${crypto.randomUUID()}</id><title>Test</title><link href="https://bezpecnost.praha.eu/udalosti/test" /><updated>2025-01-01T10:00:00Z</updated></entry></feed>`;
  const res=await fetch(base+'/api/ingest/esp/feed/praha',{method:'POST',headers:{'X-ESP-Key':process.env.ESP_API_KEY,'Content-Type':'application/atom+xml'},body:old});
  assert.equal(res.status,422);
  process.env.FIREWATCH_ESP_ONLY='1';
  try {
    assert.equal((await request('/api/ingest',{source:'github_actions_praha_atom',items:[event()]},process.env.API_KEY,'X-API-Key')).status,409);
    assert.deepEqual(await listReconciliationCandidates({source:'all',scope:'full'}),[]);
  } finally { delete process.env.FIREWATCH_ESP_ONLY; }
});

test('fresh complete Central RSS marks missing incidents unknown without closing or overwriting official details',async()=>{
  const {parseCentralEspSnapshot}=await import('../rss-worker.js');
  const vanished='RSS_FEED_901700', manual='RSS_FEED_901701', present='RSS_FEED_901702';
  for(const id of [vanished, manual, present]) {
    const row=event(id);
    assert.equal((await send([row])).status,200);
    await pool.query(`UPDATE events SET manual_detail_text='Ověřený popis',manual_detail_source='oficiální zdroj',
      verified_alarm_level=3,alarm_level=3,alarm_level_text='III. stupeň poplachu',is_major_event=TRUE,
      manual_status_override=CASE WHEN id=$2 THEN 'active' ELSE NULL END WHERE id=$1`,[id,manual]);
  }
  const fixture=(ids,date)=>`<rss version="2.0"><channel><title>Zásahy JPO</title><lastBuildDate>${date}</lastBuildDate>${ids.map(id=>`<item><guid>RSS_FEED_${id}</guid><title>Událost</title><link>https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/${id}/</link><description>stav: probíhá zásah</description><pubDate>${date}</pubDate></item>`).join('')}</channel></rss>`;
  const ids=[901702,...Array.from({length:99},(_,i)=>920000+i)];
  const now=new Date().toUTCString();
  const invalid=fixture(ids.slice(0,20),now);
  assert.equal(parseCentralEspSnapshot(invalid).builtAt,null);
  assert.equal(parseCentralEspSnapshot(fixture(ids,new Date(Date.now()-3600000).toUTCString())).builtAt,null);
  assert.equal(parseCentralEspSnapshot(fixture(ids,now).replace('/901702/','/901712/')).builtAt,null);
  const old=await sendRss(invalid);assert.equal(old.data.unconfirmed,0);
  const changed=await sendRss(fixture(ids,now));
  assert.equal(changed.status,200);assert.ok(changed.data.unconfirmed>=1);
  const read=async id=>(await pool.query('SELECT * FROM events WHERE id=$1',[id])).rows[0];
  const row=await read(vanished);
  assert.equal(row.reconciliation_error,'esp_rss_missing');assert.equal(row.normalized_status,'unknown');
  assert.equal(row.is_closed,false);assert.equal(row.end_time_iso,null);
  assert.equal(row.alarm_level,3);assert.equal(row.verified_alarm_level,3);
  assert.equal(row.manual_detail_text,'Ověřený popis');assert.equal(row.manual_detail_source,'oficiální zdroj');
  assert.equal(annotateEventTime(row).duration_seconds,null);
  assert.equal(globalThis.FireWatchData.isActive(row),false);
  assert.equal(globalThis.FireWatchData.durationText(row),'—');
  assert.notEqual((await read(manual)).reconciliation_error,'esp_rss_missing');
  assert.notEqual((await read(present)).reconciliation_error,'esp_rss_missing');
  const active=await request('/api/events?status=open&source=stredocesky&limit=300');
  assert.ok(active.data.items.every(e=>e.id!==vanished));
  await sendRss(rssXml({id:'901700',status:'ukončená'}));
  const recovered=await read(vanished);
  assert.equal(recovered.reconciliation_error,null);assert.equal(recovered.is_closed,true);
  assert.equal(recovered.alarm_level,3);assert.equal(recovered.manual_detail_text,'Ověřený popis');
});
