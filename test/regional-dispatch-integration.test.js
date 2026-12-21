import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {createTestDatabase} from '../test-support/database.js';
import {pool,autoCloseStaleOpenEvents} from '../db.js';
process.env.ESP_API_KEY=crypto.randomUUID();
process.env.API_KEY=crypto.randomUUID();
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

test('Plzeň temporary source is never treated as active, never overwrites, and yields to recovered ESP',async()=>{
  const {storePlzenMapRows,plzenEspRecovered}=await import('../plzen-public-fallback.js');
  const id='455186032',url='/api/ingest/esp/feed/plzensky';
  const fallbackAt=new Date(Date.now()-120_000).toISOString(),nativeAt=new Date(Date.now()-110_000).toISOString();
  const fallback=[{id,title:'Požár z mapy',type:'fire',reportedAt:fallbackAt,lat:49.76,lon:13.12}];
  const endpoint=base+'/api/ingest/fallback/plzensky';
  const headers={'X-API-Key':process.env.API_KEY,'Content-Type':'application/vnd.google-earth.kml+xml'};
  assert.equal((await fetch(endpoint)).status,401);
  assert.equal((await fetch(endpoint,{headers})).status,200);
  assert.equal((await fetch(endpoint,{method:'POST',headers,body:'<html>Invalid</html>'})).status,400);
  const local=new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  }).format(new Date(fallbackAt));
  const kml=`<kml><Document><Style><IconStyle/></Style><Placemark><name>POŽÁR</name><description><![CDATA[Čas vzniku: ${local}<br/><a href='https://portal.hzspk.cz/hzs-vyjezd?file=udalost&amp;id=${id}'>Informace</a>]]></description><Point><coordinates>13.377,49.747</coordinates></Point></Placemark></Document></kml>`;
  const receipt=await (await fetch(endpoint,{method:'POST',headers,body:kml})).json();
  assert.deepEqual(receipt,{ok:true,accepted:1,inserted:1});
  assert.equal(await storePlzenMapRows(pool,fallback),0);
  const latest=async(status='all')=>(await (await fetch(base+'/api/events?source=plzensky&status='+status)).json()).items;
  const [unconfirmed]=await latest();
  assert.equal(unconfirmed.normalized_status,'unknown');
  assert.equal(unconfirmed.city_text,'Plzeň');
  assert.equal(unconfirmed.district_text,'Plzeň-město');
  assert.equal(unconfirmed.end_time_iso,null);
  assert.equal(unconfirmed.geo_label,'Orientační oblast z veřejné mapy HZS');
  assert.equal((await latest('open')).length,0);
  assert.equal(await plzenEspRecovered(pool),false);
  const region=async()=>(await (await fetch(base+'/api/regions')).json()).regions.find(r=>r.id==='plzensky');
  assert.equal((await region()).source_mode,'temporary_public_map');
  const response=await fetch(base+url,{method:'POST',headers:{'X-ESP-Key':process.env.ESP_API_KEY,'Content-Type':'text/plain'},
    body:JSON.stringify([{id:Number(id),typId:3100,stavId:510,kraj:{id:43},obec:'Plzeň',casOhlaseni:nativeAt}])});
  const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));assert.equal(result.updated,1);
  assert.equal(await storePlzenMapRows(pool,fallback),0);
  const [confirmed]=await latest();
  assert.equal(confirmed.id,'plzensky:'+id);
  assert.equal(confirmed.normalized_status,'completed');
  assert.equal(confirmed.source_kind,'esp');
  assert.equal(confirmed.pub_date,nativeAt);
  assert.equal(await storePlzenMapRows(pool,[{...fallback[0],city:'Klatovy',district:'Klatovy'}]),0);
  assert.equal((await latest())[0].city_text,'Plzeň');
  assert.ok(await plzenEspRecovered(pool));
  assert.equal((await region()).coverage,'closed');
  assert.equal((await (await fetch(endpoint,{headers})).json()).enabled,false);
  assert.equal((await (await fetch(endpoint,{method:'POST',headers,body:kml})).json()).stopped,true);
});
