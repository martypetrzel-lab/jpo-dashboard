import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTrafficRss,makeRoadTraffic,trafficRssUrl } from '../road-traffic.js';
import '../public/event-utils.js';

const now=Date.parse('2026-12-08T10:00:00Z');
const minimal=(items,date='Tue, 08 Dec 2026 10:00:00 GMT')=>
  `<rss xmlns:georss="http://www.georss.org/georss" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#" xmlns:traffic="urn:test" version="2.0"><channel><title>Dopravní zprávy</title>${date?'<lastBuildDate>'+date+'</lastBuildDate>':''}${items}</channel></rss>`;
const item=(id,title,extra='')=>`<item><guid>${id}</guid><title>${title}</title>${extra}</item>`;
test('traffic RSS uses declared coordinates and validity, never a guess from a title or a street',()=>{
  const rich=item('id1','Nehoda na D11','<georss:point>50.12567 14.76706</georss:point><description>Soukromý kontakt, nezobrazovat</description>');
  const line=item('id2','Uzavírka','<georss:line>50.125 14.77 50.15 14.79</georss:line><link>https://dopravniinfo.gov.cz/detail</link>');
  const unknown=item('id3','Kolona – 50.1, 14.6','<link>http://127.0.0.1/not-allowed</link>');
  const expired=item('id4','Ukončená uzavírka','<geo:lat>50.11</geo:lat><geo:long>14.73</geo:long><traffic:validTo>2026-12-08T09:00:00Z</traffic:validTo>');
  const planned=item('id5','Zítřejší práce','<traffic:validFrom>2026-12-09T09:00:00Z</traffic:validFrom>');
  const parsed=normalizeTrafficRss(minimal(rich+line+unknown+expired+planned),now);
  assert.equal(parsed.items.length,3);
  assert.deepEqual(parsed.items[0].geometry,{shape:'point',points:[[50.12567,14.76706]]});
  assert.equal(parsed.items[0].type,'accident');
  assert.equal(parsed.items[0].description,undefined);
  assert.equal(parsed.items[1].geometry.shape,'line');
  assert.equal(parsed.items[1].type,'closure');
  assert.equal(parsed.items[2].geometry,null);
  assert.equal(parsed.items[2].link,null);
  assert.throws(()=>normalizeTrafficRss('<html>upstream unavailable</html>',now));
  assert.throws(()=>normalizeTrafficRss('<!DOCTYPE rss SYSTEM "evil">'+minimal(rich),now));
  assert.throws(()=>normalizeTrafficRss(minimal(rich,'Tue, 08 Dec 2026 08:00:00 GMT'),now));
});
test('official NDIC RSS map links supply validated projected point coordinates',()=>{
  const make=(key,title,url)=>item(key,title,'<link>'+url+'</link><category>Dálnice</category>');
  const rows=normalizeTrafficRss(minimal(
    make(1,'Klášterec nad Ohří: Nehody','https://dopravniinfo.cz/show-place/-825459/-998336')+
    make(2,'D8: Zdržení a čekací doby','https://dopravniinfo.cz/show-place/-765067/-983867')+
    make(3,'D1: Dopravní situace','https://dopravniinfo.cz/show-place/-731897/-1055634')+
    make(4,'Libovolný odkaz','https://example.test/show-place/-825459/-998336')
  ),now).items;
  assert.equal(rows[0].type,'accident');
  assert.equal(rows[1].type,'queue');
  assert.equal(rows[3].geometry,null);
  for(const [idx,[lat,lon]] of [[50.37766,13.18450],[50.58630,13.99614],[49.98836,14.59608]].entries()){
    const [phi,lambda]=rows[idx].geometry.points[0];
    assert.ok(Math.abs(lat-phi)<.00003&&Math.abs(lon-lambda)<.00003);
  }
});
test('no fetch unless enabled; API coalesces requests, marks stale, then hides expired cache',async()=>{
  let t=now, calls=0,broken=false;
  const xml=minimal(item('id1','Práce na D11','<georss:point>50.125 14.767</georss:point>'));
  const fetcher=async(url,options)=>{
    calls++;assert.equal(url,trafficRssUrl);assert.equal(options.redirect,'error');
    return broken?new Response('down',{status:503}):new Response(xml);
  };
  assert.equal((await makeRoadTraffic({fetcher,now:()=>t})()).state,'disabled');
  assert.equal(calls,0);
  const read=makeRoadTraffic({enabled:true,fetcher,now:()=>t});
  const [fresh,alsoFresh]=await Promise.all([read(),read()]);
  assert.equal(calls,1);assert.deepEqual(fresh,alsoFresh);assert.equal(fresh.items.length,1);
  broken=true;t+=6*60000;assert.equal((await read()).state,'stale');assert.equal(calls,2);
  assert.equal((await read()).items.length,1);assert.equal(calls,2);
  t+=16*60000;const stale=await read();assert.equal(stale.state,'unavailable');assert.deepEqual(stale.items,[]);
});
test('HZS map differentiates approximate municipal coordinates and hides sensitive precise medical points',()=>{
  const it={id:'a',lat:50.1,lon:14.6,geo_reliable:true,geo_precision:'exact'};
  const {mapLocationKind}=globalThis.FireWatchData;
  assert.equal(mapLocationKind(it),'exact');
  assert.equal(mapLocationKind({...it,geo_precision:'municipality'}),'approximate');
  assert.equal(mapLocationKind({...it,geo_precision:'manual',geo_verified:false}),'approximate');
  assert.equal(mapLocationKind({...it,title:'Záchrana osob a zvířat – transport pacienta'}),'withheld');
  assert.equal(mapLocationKind({...it,title:'Transport pacienta',geo_source:'cuzk_ruian_reference',geo_precision:'municipality'}),'approximate');
  assert.equal(mapLocationKind({...it,geo_reliable:false}),'missing');
});

test('ESP ingest and public map are distinct switches and never fall back to server polling',async()=>{
  const {makeEspRoadTraffic}=await import('../road-traffic.js');
  const xml=minimal(item('id1','Nehoda na D11','<georss:point>50.12567 14.76706</georss:point>'))
    .replace('<title>Dopravní zprávy</title>','<title>Dopravní info - Česká republika</title><link>https://dopravniinfo.cz/cr</link>');
  let t=now;
  const off=makeEspRoadTraffic({now:()=>t});
  assert.equal(off.ingest(xml).status,503);
  const privateMode=makeEspRoadTraffic({accept:true,now:()=>t});
  assert.equal(privateMode.ingest(xml).body.mapped,1);
  assert.equal(privateMode.read().enabled,false);
  const publicMode=makeEspRoadTraffic({accept:true,visible:true,now:()=>t});
  assert.equal(publicMode.read().state,'unavailable');
  assert.equal(publicMode.ingest(xml.replace('dopravniinfo.cz/cr','example.org/cr')).status,422);
  t+=31000;assert.equal(publicMode.ingest(xml).status,200);
  assert.equal(publicMode.read().state,'current');
  assert.equal(publicMode.ingest(xml).status,429);
  t=now+11*60000;assert.equal(publicMode.read().state,'stale');
  t=now+21*60000;assert.deepEqual(publicMode.read().items,[]);
});
