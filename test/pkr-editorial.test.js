import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {parsePkrAlarmRows,makePkrEditorial,ensurePkrEditorialSchema} from '../pkr-editorial.js';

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
