import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {parsePkrAlarmRows,makePkrEditorial,ensurePkrEditorialSchema,applyPkrAlarm,applyVerifiedNecinCorrection} from '../pkr-editorial.js';

const now=new Date('2026-12-08T10:00:00Z');
const title='požár - shromaždiště osob - Kutná Hora';
const base='https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/?stupen_poplachu__exact=';
const headings=['Název','Typ','Stav','Místo události','Stupeň poplachu','Poslední aktualizace dat'];
function row({label='II.',date='4. prosince 2026, 23:35',city='Kutná Hora',text=title,status='ukončená'}={}) {
  return `<tr class="row1"><th>${text}</th><td><span title="požár"><img src="/media/icon.svg"></span></td><td>${status}<img src="/status.png"></td><td>${city}</td><td>${label}</td><td>${date}</td></tr>`;
}
function page(value, rows='', headers=headings) {
 return `<div id="changelist"><input type="hidden" name="stupen_poplachu__exact" value="${value}"><div id="result_list_wrapper">${rows?`<table id="result_list"><thead><tr>${headers.map(h=>`<th><div>${h}</div></th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`:''}</div><span id="paginator_result_count">Nalezeno záznamů: ${rows?1:0}</span></div>`;
}

test('reads alarm, official closed state and timezone; an exact row has a stable key',()=>{
 const found=parsePkrAlarmRows(page('2',row()+row()),2,now);
 assert.equal(found.length,1);
 const [e]=found;
 assert.match(e.key,/^[a-f0-9]{64}$/);
 assert.deepEqual({...e,key:'unchanged'},{
   key:'unchanged',title,city:'Kutná Hora',level:2,status:'ukončená',
   updated_at:'2026-12-04T22:35:00.000Z',source_url:base+'2'
 });
 const [osov]=parsePkrAlarmRows(page('3',row({label:'III.',date:'8. prosince 2026, 09:00',city:'Osov<br>okres Beroun',
   text:'požár - průmyslové objekty, sklady - Osov',status:'probíhá zásah'})),3,now);
 assert.equal(osov.city,'Osov');
 assert.equal(osov.updated_at,'2026-12-08T08:00:00.000Z');
 assert.equal(osov.status,'probíhá zásah');
 const [special]=parsePkrAlarmRows(page('Z',row({label:'Z'})),4,now);
 assert.equal(special.level,4);
 assert.equal(special.source_url,base+'Z');
});

test('rejects mislabeled rows, wrong table, contradictory city, archive, and malformed/nonexistent dates',()=>{
 for(const bad of [
   row({label:'I.'}),row({city:'Kutná Hora město'}),row({status:'reklama'}),row({date:'4. listopadu 2026, 23:35'}),
   row({date:'31. listopadu 2026, 23:35'}),row({date:'12. prosince 2026, 23:35'}),
   row({date:'x prohlížeč'})
 ]) assert.deepEqual(parsePkrAlarmRows(page('2',bad),2,now),[]);
 assert.deepEqual(parsePkrAlarmRows(page('2',row(),headings.slice(0,-1)),2,now),[]);
 assert.deepEqual(parsePkrAlarmRows(page('Z'),4,now),[]);
 assert.deepEqual(parsePkrAlarmRows(page('2',row({date:'29. března 2026, 02:35'})),2,new Date('2026-03-30T06:00:00Z')),[]);
});

test('poll serializes bounded official requests, persists throttle, stores evidence separately, survives partial failures',async()=>{
 const db=new PGlite();
 try {
  await ensurePkrEditorialSchema(db);
  let current=now, broken=false;
  const requests=[];
  const fetcher=async(url,options)=>{
   requests.push(url);
   assert.equal(options.redirect,'error');
   assert.equal(options.method,'GET');
   assert.ok(options.signal);
   if(broken&&url.endsWith('3')) return new Response('bad',{status:503,headers:{'content-type':'text/html'}});
   const key=url.at(-1);
   const html=key==='2'?page('2',row()):page(key);
   return new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}});
  };
  const make=()=>makePkrEditorial(db,{fetcher,now:()=>current});
  const app=make();
  const first=app.refresh();
  assert.equal(app.refresh(),first);
  assert.deepEqual(await first,{checked:3,stored:1,failed:0,throttled:false});
  assert.deepEqual(requests,[base+'2',base+'3',base+'Z']);
  assert.deepEqual(await make().refresh(),{checked:0,stored:0,failed:0,throttled:true});
  assert.equal((await app.list()).length,1);
  current=new Date(+now+31*60_000);broken=true;
  assert.deepEqual(await app.refresh(),{checked:2,stored:0,failed:1,throttled:false});
  assert.equal((await app.list()).length,1);
  assert.equal((await db.query("SELECT to_regclass('events') AS table_name")).rows[0].table_name,null);
 } finally {await db.close();}
});

test('PKR minute matches ESP seconds with official ID proof; only alarm fields change',async()=>{
 const db=new PGlite(),source='https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/208480/';
 try {
  await db.exec(`CREATE TABLE events (
    id text PRIMARY KEY, source text, source_kind text, is_jpo_event bool, source_url text,
    title text,city_text text,district_text text,source_updated_at text,first_seen_at timestamptz,
    alarm_level int, verified_alarm_level smallint,alarm_level_text text,is_major_event bool,major_reason text,
    is_closed bool,duration_seconds int,lat float
  );`);
  const necin='požár - průmyslové objekty, sklady - Nečín';
  const date='2026-12-09T16:45:01.000Z';
  await db.query(`INSERT INTO events VALUES ('RSS_FEED_208480','stredocesky','esp',TRUE,$1,$2,'Nečín','okres Příbram',$3,
    '2026-12-09T15:40:07Z',0,NULL,NULL,FALSE,NULL,FALSE,600,49)`,[source,necin,date]);
  const htmlRow=row({text:necin,city:'Nečín<br>okres Příbram',date:'9. prosince 2026, 17:45',status:'probíhá zásah'});
  const [record]=parsePkrAlarmRows(page('2',htmlRow),2,new Date('2026-12-09T17:30:00Z'));
  const detail=page('2',htmlRow).replace('name="stupen_poplachu__exact" value="2"','name="id__exact" value="208480"');
  const before=(await db.query('SELECT * FROM events')).rows[0];
  const ignored=async()=>{throw new Error('must not fetch')};
  assert.equal(await applyPkrAlarm(db,{...record,updated_at:'2026-12-09T16:46:00.000Z'},{fetchDetail:ignored}),null);
  await db.exec(`INSERT INTO events SELECT 'RSS_FEED_9999',source,source_kind,is_jpo_event,source_url,title,city_text,district_text,
    source_updated_at,first_seen_at,alarm_level,verified_alarm_level,alarm_level_text,is_major_event,major_reason,is_closed,duration_seconds,lat FROM events`);
  assert.equal(await applyPkrAlarm(db,record,{fetchDetail:ignored}),null);
  await db.exec("DELETE FROM events WHERE id='RSS_FEED_9999'");
  assert.equal(await applyPkrAlarm(db,record,{fetchDetail:async()=>detail.replace('208480','9999')}),null);
  assert.equal(await applyPkrAlarm(db,record,{fetchDetail:async()=>detail.replace('II.','III.')}),null);
  assert.equal(await applyPkrAlarm(db,record,{fetchDetail:async()=>{
    await db.query("UPDATE events SET source_updated_at='2026-12-09T16:45:07.000Z'");
    return detail;
  }}),null);
  await db.query('UPDATE events SET source_updated_at=$1',[date]);
  const updated=await applyPkrAlarm(db,record,{fetchDetail:async url=>{assert.equal(url,source);return detail;}});
  assert.equal(updated.alarm_level,2);
  assert.equal(updated.major_reason.includes(source),true);
  const after=(await db.query('SELECT * FROM events')).rows[0];
  assert.deepEqual(after,{...before,alarm_level:2,verified_alarm_level:2,alarm_level_text:'II. stupeň poplachu',is_major_event:true,major_reason:updated.major_reason});
  assert.equal(await applyPkrAlarm(db,record,{fetchDetail:ignored}),null);
  assert.equal(await applyVerifiedNecinCorrection(db),null);
  await db.exec("UPDATE events SET alarm_level=0, verified_alarm_level=NULL, is_closed=TRUE");
  assert.equal((await applyVerifiedNecinCorrection(db)).alarm_level,2);
  assert.equal((await db.query('SELECT is_closed FROM events')).rows[0].is_closed,true);
 } finally {await db.close();}
});
