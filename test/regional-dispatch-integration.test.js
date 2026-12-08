import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {createTestDatabase} from '../test-support/database.js';
import {pool,autoCloseStaleOpenEvents} from '../db.js';
process.env.ESP_API_KEY=crypto.randomUUID();
const {app}=await import('../server.js');
let db,server,base;
before(async()=>{
  db=await createTestDatabase();
  server=app.listen(0,'127.0.0.1');await once(server,'listening');
  base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();});
const event=(id,stavId)=>({id,stavId,typId:3500,kraj:{id:108},okres:{nazev:'Pelhřimov'},obec:'Humpolec',
  casOhlaseni:new Date(Date.now()-60000).toISOString()});
async function post(body,key=process.env.ESP_API_KEY){
  return fetch(base+'/api/ingest/esp/feed/vysocina',{method:'POST',
    headers:{'X-ESP-Key':key,'Content-Type':'text/plain'},body:JSON.stringify(body)});
}
async function data(id){return (await (await fetch(base+'/api/events/vysocina:'+id+'/detail')).json()).event;}
test('new regional ingest is ESP-only, updates from source and never infers an end time',async()=>{
  assert.equal((await post([event(991,420)],'wrong')).status,401);
  assert.equal((await post({wrong:true})).status,400);
  const a=event(991,420),b=event(992,420);
  const dataBeforeBuffer=JSON.stringify([a,b]);
  const first=await (await post([a,b])).json();
  assert.equal(first.inserted,2);
  assert.equal(first.feedHash,crypto.createHash('sha256').update(dataBeforeBuffer).digest('hex'));
  assert.equal((await data(991)).source_kind,'esp');
  assert.equal((await data(991)).event_type,'tech');
  await pool.query("UPDATE events SET last_seen_at=NOW()-INTERVAL '1 hour' WHERE id='vysocina:992'");
  const updated=await (await post([{...a,stavId:510}])).json();
  assert.equal(updated.unconfirmed,1);
  assert.equal((await data(991)).is_closed,true);
  assert.equal((await data(991)).end_time_iso,null);
  assert.equal((await data(992)).normalized_status,'unknown');
  assert.equal((await data(992)).is_closed,false);
  const filtered=await (await fetch(base+'/api/events?source=vysocina&status=open')).json();
  assert.equal(filtered.ok,true);
  assert.equal(filtered.total_matching,0);
  await autoCloseStaleOpenEvents({staleMinutes:20});
  assert.equal((await data(992)).is_closed,false);
  await post([a,b]);
  assert.equal((await data(991)).is_closed,true);
  assert.equal((await data(992)).normalized_status,'active');
  const records=await (await fetch(base+'/api/regions')).json();
  assert.ok(records.regions.find(row=>row.id==='vysocina').last_success_at);
  assert.equal(records.regions.find(row=>row.id==='praha').coverage,'selected');
  assert.equal((await post([])).status,200);
});
