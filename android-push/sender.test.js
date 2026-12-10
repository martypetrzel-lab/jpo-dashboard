import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {publishOnce,publicMessage,credential} from './sender.js';
const now=Date.parse('2026-12-10T20:20:00Z');
const sample={id:'RSS_FEED_208606',source:'stredocesky',event_type:'fire',city_text:'Nehvizdy',district_text:'',description_raw:'stav: probíhá<br>okres Praha-východ<br>Nehvizdy',is_jpo_event:true,is_closed:false,normalized_status:'active',first_seen_at:new Date(now-30000),pub_date:new Date(now-60000).toISOString()};
test('public push contains only event ID, confirmed topics, category and municipality, with expiration',()=>{
 const topics=['fwcz_new_stredocesky','fwcz_new_stredocesky_praha_vychod'];
 const p=publicMessage(sample,topics,now);
 assert.equal(p.condition,"'fwcz_new_stredocesky' in topics || 'fwcz_new_stredocesky_praha_vychod' in topics");
 assert.equal(p.data.body,'Požár · Nehvizdy');assert.equal(p.android.ttl,'300s');assert.equal(p.android.restricted_package_name,'cz.firewatchcz.app');
 assert.doesNotMatch(JSON.stringify(p),/description_raw|street|reported_at/);
 assert.equal(publicMessage(sample,['x;sql'],now),null);
 assert.equal(credential('{}'),null);
});
test('worker routes explicit source district, avoids replay, preserves validation and skips pre-activation events',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
   CREATE TABLE events(id TEXT PRIMARY KEY, source TEXT, external_id TEXT,title TEXT,event_type TEXT,city_text TEXT,district_text TEXT,description_raw TEXT,is_jpo_event BOOL,is_closed BOOL,normalized_status TEXT,source_record_unavailable BOOL,first_seen_at TIMESTAMPTZ,reported_at TEXT,pub_date TEXT,start_time_iso TEXT);
   CREATE TABLE android_push_receipt(event_id TEXT NOT NULL,mode TEXT NOT NULL,PRIMARY KEY(event_id,mode));`);
  await db.query("INSERT INTO events (id,source,external_id,title,event_type,city_text,district_text,description_raw,is_jpo_event,is_closed,normalized_status,first_seen_at,pub_date) VALUES ($1,$2,'test','not sent',$3,$4,$5,$6,$7,$8,$9,$10,$11)",[
  sample.id,sample.source,sample.event_type,sample.city_text,sample.district_text,sample.description_raw,sample.is_jpo_event,sample.is_closed,sample.normalized_status,sample.first_seen_at,sample.pub_date]);
  const pool={query:async(...a)=>{const r=await db.query(...a);return {...r,rowCount:r.rows.length};}}, clock=()=>now;
  let received=[];
  const opts={pool,clock,send:async(m,c)=>{received.push([m,c]);}};
  assert.equal(await publishOnce({...opts,minCreated:now-10000}),0);
  assert.equal(await publishOnce({...opts,mode:'validate'}),1);
  assert.equal(await publishOnce({...opts,mode:'validate'}),0);
  assert.equal(await publishOnce(opts),1);
  assert.equal(await publishOnce(opts),0);
  assert.match(received[1][0].condition,/praha_vychod/);
  assert.deepEqual(received.map(x=>x[1].validateOnly),[true,false]);
 } finally {await db.close();}
});
