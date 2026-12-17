import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {createTestDatabase} from '../test-support/database.js';
import {pool,initDb} from '../db.js';
import {app} from '../server.js';
let db,server,base,cookie;
const req=async(path,body,auth=true)=>{
  const response=await fetch(base+path,{
    method:body?'POST':'GET',headers:{'Content-Type':'application/json',Cookie:auth?cookie||'':''},
    body:body?JSON.stringify(body):undefined
  });
  return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
};
before(async()=>{
  db=await createTestDatabase();server=app.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
  cookie=(await req('/api/auth/register',{username:'manual.audit',password:crypto.randomUUID()})).cookie;
  await pool.query("UPDATE users SET role='admin' WHERE username='manual.audit'");
});
after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();});
const input={title:'Test požáru',cityText:'Testovací obec',source:'zlinsky',startTimeIso:'2026-12-16T14:45:00Z',statusMode:'unknown',alarmLevel:2,isMajorEvent:true,manualDetailText:'Test ověřené poznámky',sourceUrl:'https://example.test/hasici'};
const route='/api/admin/events/manual-create';
test('unconfirmed manual archival event is public in its region without an active status or invented end after restart',async()=>{
  assert.equal((await req(route,input,false)).status,401);
  const added=await req(route,input);
  assert.equal(added.status,200,JSON.stringify(added.data));
  await initDb();
  const url='/api/events?source=zlinsky&day=custom&from=2026-12-16&to=2026-12-16';
  const event=(await req(url)).data.items.find(x=>x.id===added.data.id);
  assert.equal(event.normalized_status,'unknown');
  assert.equal(event.manual_status_override,null);
  assert.equal(event.source_kind,'manual');
  assert.equal(event.region,'Zlínský kraj');
  assert.equal(event.end_time_iso,null);
  assert.equal(event.duration_min,null);
  assert.equal(event.alarm_level,2);
  assert.equal(event.is_major_event,true);
  assert.equal(event.source_url,input.sourceUrl);
  assert.equal((await req(url+'&status=open')).data.total_matching,0);
  assert.equal((await req('/api/regions')).data.regions.find(x=>x.id==='zlinsky').last_success_at,null);
});
test('confirmed closure permits missing end; invalid dates and unverifiable states are rejected',async()=>{
  for(const body of [{statusMode:'garbage'},{startTimeIso:'bad'},{statusMode:'closed',endTimeIso:'2026-12-16T12:00:00Z'}]){
    assert.equal((await req(route,{...input,...body})).status,400);
  }
  const done=await req(route,{...input,title:'Test potvrzeného konce',statusMode:'closed'});
  assert.equal(done.status,200,JSON.stringify(done.data));
  const result=await pool.query('SELECT is_closed,end_time_iso,duration_min FROM events WHERE id=$1',[done.data.id]);
  assert.deepEqual(result.rows[0],{is_closed:true,end_time_iso:null,duration_min:null});
});
