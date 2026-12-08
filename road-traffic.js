import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { createHash } from 'node:crypto';
import { parse as parseHtml } from 'node-html-parser';

export const trafficRssUrl='https://api-mov.dopravniinfo.cz/rss/xml/cr';
export const trafficReferenceUrl='https://dopravniinfo.gov.cz/';
const ttl=5*60*1000, staleLimit=20*60*1000, maxBytes=3*1024*1024;
const parser=new XMLParser({processEntities:false,ignoreAttributes:true,parseTagValue:false});
function string(value,n=300) {
  return typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').replace(/\s+/gu,' ').trim().slice(0,n):'';
}
function plain(value,n) {
  const clean=string(value,4500);
  return string(parseHtml(clean,{blockTextElements:{script:false,style:false}}).text,n);
}
function coordinate(lat,lon) {
  if(!string(lat)||!string(lon))return null;
  const a=Number(lat), b=Number(lon);
  return Number.isFinite(a)&&Number.isFinite(b)&&a>=48.46&&a<=51.07&&b>=12.08&&b<=18.88?[a,b]:null;
}
function geometry(item) {
  const line=string(item['georss:line'],10000);
  if(line){
    const sequence=line.split(/\s+/u);
    if(sequence.length<4||sequence.length%2||sequence.length>512)return null;
    const points=[];
    for(let i=0;i<sequence.length;i+=2){
      const xy=coordinate(sequence[i],sequence[i+1]);
      if(!xy)return null;
      points.push(xy);
    }
    return {shape:'line',points};
  }
  const geo=string(item['georss:point']).split(/\s+/u), fields=coordinate(item['geo:lat'],item['geo:long']??item['geo:lon']);
  const point=fields||(geo.length===2?coordinate(...geo):null);
  return point?{shape:'point',points:[point]}:null;
}
function timestamp(value) {
  const raw=string(value,100);
  if(!raw||!/(?:Z|GMT|[+-]\d{2}:?\d{2})$/i.test(raw))return null;
  const t=Date.parse(raw);
  return Number.isFinite(t)?new Date(t).toISOString():null;
}
function category(value){
  const key=value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  if(/uzavir|uzavren|roadclosed/.test(key))return 'closure';
  if(/nehod|accident/.test(key))return 'accident';
  if(/oprava|prace na|roadworks|rekonstruk/.test(key))return 'works';
  if(/kolon|congestion|zdrzen|hustot/.test(key))return 'queue';
  if(/naledi|ledov|snih|ice|snow|sjizdnost/.test(key))return 'weather';
  return 'restriction';
}
function detailLink(raw) {
  try {
    const u=new URL(string(raw,450));
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      ['dopravniinfo.cz','www.dopravniinfo.cz','dopravniinfo.gov.cz'].includes(u.hostname)?u.href:null;
  } catch{return null;}
}
export function normalizeTrafficRss(xml,now=Date.now()){
  if(typeof xml!=='string'||!xml.length||Buffer.byteLength(xml)>maxBytes||/<!DOCTYPE|<!ENTITY/i.test(xml)
    ||XMLValidator.validate(xml)!==true)throw new Error('traffic_invalid_xml');
  const channel=parser.parse(xml)?.rss?.channel;
  if(!channel||typeof channel!=='object'||Array.isArray(channel)||!string(channel.title))throw new Error('traffic_wrong_format');
  const feedTime=timestamp(channel.lastBuildDate||channel.pubDate);
  if(feedTime && (Date.parse(feedTime)<now-30*60*1000||Date.parse(feedTime)>now+10*60*1000))throw new Error('traffic_feed_time_stale');
  const reported=Array.isArray(channel.item)?channel.item:channel.item?[channel.item]:[];
  if(reported.length>3500)throw new Error('traffic_too_many_rows');
  const items=new Map();
  for(const item of reported){
    if(!item||typeof item!=='object')continue;
    const title=plain(item.title,170);
    if(!title)continue;
    const link=detailLink(item.link);
    const startsAt=timestamp(item['traffic:validFrom']??item['dc:dateFrom']);
    const endsAt=timestamp(item['traffic:validTo']??item['dc:dateTo']??item['atom:expires']);
    const publishedAt=timestamp(item.pubDate??item['dc:date']);
    if(startsAt&&Date.parse(startsAt)>now||endsAt&&Date.parse(endsAt)<=now)continue;
    const key=string(item.guid,450)||(link?link+'|'+title:title+'|'+publishedAt);
    const id=createHash('sha256').update(key).digest('hex').slice(0,20);
    const cats=Array.isArray(item.category)?item.category.join(' '):plain(item.category,90);
    // Keep only normalized, displayed fields. Never expose the upstream XML or contacts in its description.
    items.set(id,{id,title,type:category(cats||title),link,publishedAt,startsAt,endsAt,geometry:geometry(item)});
  }
  if(reported.length&&!items.size && reported.every(item=>!item||!string(item.title)))throw new Error('traffic_unrecognized_rows');
  return {feedTime,items:[...items.values()]};
}
export function makeRoadTraffic({enabled=false,fetcher=fetch,now=Date.now}={}){
  let snapshot=null,promise=null,lastAttempt=-Infinity,error=false;
  async function refresh(){
    lastAttempt=now();
    try{
      const response=await fetcher(trafficRssUrl,{signal:AbortSignal.timeout(7500),redirect:'error',
        headers:{Accept:'application/rss+xml,application/xml,text/xml;q=0.9','User-Agent':'FireWatchCZ (+https://firewatchcz.cz/)'}});
      if(!response.ok||!response.body)throw Error('traffic_unavailable');
      let length=0,body='';const decoder=new TextDecoder();
      for await(const part of response.body){
        length+=part.byteLength;if(length>maxBytes)throw Error('traffic_response_too_large');
        body+=decoder.decode(part,{stream:true});
      }
      const result=normalizeTrafficRss(body+decoder.decode(),now());
      snapshot={...result,checkedAt:new Date(now()).toISOString()};
      error=false;
    }catch{error=true;}
    finally{promise=null;}
  }
  return async function read(){
    if(!enabled)return {enabled:false,state:'disabled',items:[],reference:trafficReferenceUrl};
    if(promise)await promise;
    else if(now()-lastAttempt>=(error?60000:ttl)){promise=refresh();await promise;}
    if(!snapshot||now()-Date.parse(snapshot.checkedAt)>staleLimit)
      return {enabled:true,state:'unavailable',items:[],reference:trafficReferenceUrl};
    return {enabled:true,state:error?'stale':'current',reference:trafficReferenceUrl,checkedAt:snapshot.checkedAt,
      feedTime:snapshot.feedTime,items:snapshot.items.filter(x=>!x.endsAt||Date.parse(x.endsAt)>now())};
  };
}
