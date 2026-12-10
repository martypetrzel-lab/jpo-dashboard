import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {createTestDatabase} from '../test-support/database.js';
import {pool} from '../db.js';
import {facebookDailyWindow,formatFacebookDaily,makeFacebookDaily,readFacebookDailyRows,readFacebookDailyBaseline} from '../facebook-daily.js';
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
    await pool.query(`INSERT INTO events(id,title,link,source,source_kind,event_type,first_seen_at,pub_date,verified_alarm_level,normalized_status,is_closed,last_seen_at)
      VALUES ('carry','incident','https://example.test/event','stredocesky','esp','fire','2026-12-07T10:00:00Z','2026-12-08T11:00:00Z',3,'active',false,NOW()),
      ('stale','incident','https://example.test/event','stredocesky','esp','fire','2026-12-07T10:00:00Z','2026-12-08T11:00:00Z',3,'active',false,NOW()-INTERVAL '3 hours'),
      ('closed','incident','https://example.test/event','stredocesky','esp','fire','2026-12-07T10:00:00Z','2026-12-08T11:00:00Z',3,'completed',true,NOW()),
      ('unknown','incident','https://example.test/event','stredocesky','esp','fire','2026-12-07T10:00:00Z','2026-12-08T11:00:00Z',3,'unknown',false,NOW())`);
    assert.deepEqual((await readFacebookDailyRows(pool,day,'2026-12-09')).map(x=>[x.id,x.carryover]),[['y',false],['carry',true]]);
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

test('detailed examples are derived from supported types and municipality only; carryover is not added',()=>{
 const rows=[
  {...incident,city_text:'Hradištko',title:'požár - nízké budovy - Hradištko - tajné číslo 123'},
  {...incident,id:'b',source:'ustecky',event_type:'hazmat',subtype:'Technická pomoc',city_text:'Hoštka',title:'Technická pomoc – Hoštka – Odstranění stromu z komunikace.'},
  {...incident,id:'c',city_text:'Soukromá ulice 123',title:'never publish raw title'},
  {...incident,id:'transport',city_text:'Lysá nad Labem',event_type:'rescue',title:'sensitive rescue'},
  {...incident,id:'osov',city_text:'Osov',title:'požár - průmyslové objekty, sklady - Osov',carryover:true,verified_alarm_level:3},
  {...incident,id:'bad',city_text:'Jiná obec',carryover:true,alarm_level:3}
 ];
 const text=formatFacebookDaily(day,rows);
 assert.match(text,/Evidované zásahy: 4/);
 assert.match(text,/Hoštka: Odstranění stromu z komunikace/);
 assert.match(text,/Hradištko: Požár nízké budovy/);
 assert.match(text,/Pokračující zásahy z dřívějška[\s\S]*Osov: Požár průmyslového objektu\. Nejvyšší potvrzený: III\. stupeň/);
 assert.doesNotMatch(text,/tajné|123|Lysá|sensitive|Jiná obec/);
});

test('the highlight varies, stays grounded and only uses strong same-weekday differences',()=>{
 const rows=Array.from({length:36},(_,i)=>({...incident,id:String(i),
   source:['stredocesky','stredocesky','stredocesky','pardubicky','ustecky','vysocina'][i%6],
   event_type:i<18?'traffic':i<29?'tech':'fire'}));
 const intro=text=>text.match(/Co z čísel vyčnívá\n([^\n]+)/)?.[1];
 const alternatives=['2026-12-08','2026-12-12','2026-12-10'].map(d=>intro(formatFacebookDaily(d,rows)));
 assert.equal(new Set(alternatives).size,3);
 assert.ok(alternatives.some(x=>x.includes('přibližně 50')));
 assert.ok(alternatives.some(x=>x.includes('v 4 krajích')));
 assert.match(intro(formatFacebookDaily(day,rows,{baseline:[10,8,11,11]})),/zaznamenal 18 zásahů.*čtyř úterků.*byl 10/);
 assert.doesNotMatch(intro(formatFacebookDaily(day,rows,{baseline:[16,17,18,19]})),/čtyř úterků/);
 assert.doesNotMatch(formatFacebookDaily(day,[incident]),/Co z čísel vyčnívá/);
});
test('benchmark requires full hourly observation on all four previous weekdays and the report day',async()=>{
 const db=await PGlite.create();
 try{
  await db.exec(`
    CREATE TABLE ingest_log (source text, created_at timestamptz, error_text text);
    CREATE TABLE events (id text, title text, link text, source text, source_kind text, event_type text,
      started_at timestamptz, first_seen_at timestamptz, start_time_source text, start_time_iso text,
      reported_at text, registered_at timestamptz, pub_date text, is_jpo_event boolean DEFAULT true);
  `);
  await db.query(`INSERT INTO ingest_log (source,created_at)
    SELECT 'esp32_firewatch_v1', ts
    FROM generate_series(0,4) n
    CROSS JOIN LATERAL generate_series('2026-12-07T23:00:00Z'::timestamptz-n*INTERVAL '7 days','2026-12-08T22:00:00Z'::timestamptz-n*INTERVAL '7 days', INTERVAL '1 hour') ts`);
  await db.query(`INSERT INTO events(id,title,link,source,source_kind,event_type,first_seen_at)
    VALUES ('weekly','fixture','https://example.test/','stredocesky','esp','fire','2026-12-01T10:00:00Z'),
    ('regional','fixture','https://example.test/','pardubicky','esp','fire','2026-12-01T10:00:00Z'),
    ('manual','fixture','https://example.test/','stredocesky','manual','fire','2026-12-01T10:00:00Z')`);
  assert.deepEqual(await readFacebookDailyBaseline(db,day),[1,0,0,0]);
  await db.query("DELETE FROM ingest_log WHERE created_at='2026-12-01T08:00:00Z'");
  assert.equal(await readFacebookDailyBaseline(db,day),null);
 }finally{await db.close();}
});
test('ongoing major incidents distinguish the highest confirmed grade from a later HZS update',()=>{
 const osov={...incident,id:'osov',title:'požár - průmyslové objekty',city_text:'Osov',carryover:true,verified_alarm_level:3};
 const alarms=new Map([['osov',{level:1,url:'https://hzscr.gov.cz/stredocesky-kraj/overeny-clanek'}]]);
 const text=formatFacebookDaily(day,[incident,osov],{alarms});
 assert.match(text,/Nejvyšší potvrzený: III\. stupeň[\s\S]*Poslední potvrzená změna od HZS: I\. stupeň/);
 assert.match(text,/https:\/\/hzscr\.gov\.cz/);
 assert.doesNotMatch(formatFacebookDaily(day,[incident,osov],{alarms:new Map([['osov',{level:1,url:'https://example.test/'}]])}),/změna od HZS|example.test/);
});
test('daily examples cover different categories before repeating one',()=>{
 const rows=[
  ...['Kladno','Slaný','Beroun','Dobříš','Osov'].map((city,i)=>({...incident,id:String(i),city_text:city})),
  {...incident,id:'t',event_type:'traffic',city_text:'Psáry'},
  {...incident,id:'l',event_type:'hazmat',city_text:'Nehvizdy'},
  {...incident,id:'h',event_type:'tech',city_text:'Mochov'}
 ];
 const text=formatFacebookDaily(day,rows);
 const examples=text.split('\n').filter(line=>line.startsWith('• '));
 assert.equal(examples.length,4);
 assert.ok(examples.some(line=>line.includes('Psáry: Dopravní nehoda')));
 assert.ok(examples.some(line=>line.includes('Nehvizdy: Únik')));
 assert.ok(examples.some(line=>line.includes('Mochov: Technická pomoc')));
});
test('only the approved 10 December edition uses the detailed layout and grounded local highlights',()=>{
 const detailsDay=facebookDailyWindow(new Date('2026-12-10T06:00:00Z')).day;
 const brno={...incident,source:'jihomoravsky',city_text:'Brno',district_text:'Brno-město'};
 const rows=[
  {...brno,id:'brno-1',event_type:'traffic',title:'Dopravní nehoda – Brno – DN 2 OA'},
  {...brno,id:'brno-2',event_type:'tech',title:'Technická pomoc – Brno – Uzavření hlavního přívodu vody.'},
  {...brno,id:'brno-3',title:'požár'},
  {...incident,city_text:'Vavřinec',title:'požár - sazí v komíně - Vavřinec'},
  {...incident,id:'skladka',city_text:'Nová Ves pod Pleší',title:'požár - skládka - Nová Ves pod Pleší'},
  {...incident,id:'st',event_type:'tech',city_text:'Nový Knín',title:'technická pomoc - odstranění stromu - Nový Knín'},
  {...incident,id:'p',source:'plzensky',city_text:'Plzeň'},
  {...brno,id:'private',is_jpo_event:false,title:'tajný detail ulice'},
  {...brno,id:'old',carryover:true,verified_alarm_level:2}
 ];
 const text=formatFacebookDaily(detailsDay,rows);
 assert.match(text,/Evidované zásahy: 7/);
 assert.match(text,/Přehled podle typu\n🔥 Požáry: 4\n🛠️ Technická pomoc: 2\n🚗 Dopravní nehody: 1/);
 assert.match(text,/Přehled podle krajů[\s\S]*Jihomoravský: 3[\s\S]*Plzeňský: 1 \(jen ukončené zásahy\)/);
 assert.match(text,/Kde se vyjíždělo opakovaně\n• Brno: 3 zásahy, například nehoda dvou osobních aut a uzavření hlavního přívodu vody/);
 assert.match(text,/Vavřinec: Požár sazí v komíně/);
 assert.match(text,/Nová Ves pod Pleší: Požár skládky/);
 assert.doesNotMatch(text,/tajný detail/);
 for(const d of ['2026-12-08','2026-12-10']){
  assert.doesNotMatch(formatFacebookDaily(d,rows),/Kde se vyjíždělo|Přehled podle typu/);
 }
});

test('morning summaries invite Android testers privately without publishing an install link',()=>{
 const invite='Chceš vyzkoušet FireWatch CZ na Androidu? Napiš nám soukromou zprávu.';
 for(const d of ['2026-12-09','2026-12-10','2026-12-11']){
  const text=formatFacebookDaily(d,[incident]);
  assert.equal(text.split(invite).length,2);
  assert.doesNotMatch(text,/play\.google\.com|internaltest/);
  assert.ok(text.endsWith('https://firewatchcz.cz/?view=events&day=custom&from='+d+'&to='+d));
 }
 assert.equal(formatFacebookDaily('2026-12-10',[]),null);
});
