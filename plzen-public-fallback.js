import {XMLParser, XMLValidator} from 'fast-xml-parser';
import {plzenMunicipalityAt} from './plzen-municipality-grid.js';

export const plzenFallbackSource='server_plzen_public_map';
export const plzenMapKind='plzen_public_map';
const started='2026-12-21T08:55:00.000Z';
const stoppedKey='plzen_public_map_fallback_stopped';
const origin='https://portal.hzspk.cz';
export const plzenMapUrl=origin+'/hzs-map';
const config=origin+'/map/js/config_public/viewer.js';
const maxBytes=256*1024;
const hour=3600000;
const clock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
});
const wallTime=(value,now)=>{
  if(!/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))return null;
  const utc=Date.parse(value.replace(' ','T')+'Z');
  const possible=[1,2].map(n=>utc-n*hour).filter(t=>Number.isFinite(t)&&clock.format(t).replace(/\s+/gu,' ')===value);
  return possible.length===1 && possible[0]<=now+2*60_000 && possible[0]>=now-26*hour
    ?new Date(possible[0]).toISOString():null;
};
const types=new Map([
  ['POŽÁR','fire'],['DOPRAVNÍ NEHODA','traffic'],['TECHNICKÁ POMOC','tech'],
  ['ZÁCHRANA OSOB A ZVÍŘAT','rescue'],['ÚNIK NEBEZPEČNÝCH LÁTEK','hazmat'],
  ['PLANÝ POPLACH','false_alarm'],['JINÁ UDÁLOST','other']
]);
const parser=new XMLParser({processEntities:false,ignoreAttributes:true,parseTagValue:false,trimValues:true});
const fail=key=>new Error(key);
export function plzenPublicLayerUrl(js) {
  // The intended anonymous map layer is explicitly named in the public configuration.
  // Never reuse its access value for the protected event detail or any other URL.
  const refs=[...js.matchAll(/['"](https?:\/\/portal\.hzspk\.cz\/hzs-vyjezd\?[^'"<>\s]+)['"]/g)]
    .filter(match=>/^\s*,\s*\n?\s*(?:[^\n]*\n){0,4}\s*title\s*:\s*['"]Zásahy HZS \(dnes\)['"]/u.test(js.slice(match.index+match[0].length,match.index+match[0].length+230)));
  if(refs.length!==1)throw fail('public_layer_not_found');
  const url=new URL(refs[0][1]);
  if(url.hostname!=='portal.hzspk.cz'||url.port||url.username||url.password||url.hash||url.pathname!=='/hzs-vyjezd'||
     url.searchParams.get('file')!=='kml'||!/^\w{16,100}$/.test(url.searchParams.get('token')||'')||
     [...url.searchParams.keys()].some(k=>!['file','token','v'].includes(k))||
     ['file','token','v'].some(k=>url.searchParams.getAll(k).length>1))throw fail('public_layer_invalid');
  url.protocol='https:';
  return url.href;
}
export function parsePlzenPublicKml(raw,now=Date.now()) {
  if(typeof raw!=='string'||Buffer.byteLength(raw)>maxBytes||/<!DOCTYPE|<!ENTITY/i.test(raw)||XMLValidator.validate(raw)!==true)throw fail('invalid_kml');
  const doc=parser.parse(raw)?.kml?.Document;
  if(!doc||typeof doc!=='object'||doc.NetworkLink||!doc.Style)throw fail('invalid_kml');
  const points=Array.isArray(doc.Placemark)?doc.Placemark:doc.Placemark?[doc.Placemark]:[];
  if(points.length>250)throw fail('invalid_kml');
  const rows=new Map();
  for(const p of points){
    const headline=String(p?.name||'').trim();
    if(!/^[\p{Lu}\p{M}\p{N} ,./()–-]{3,110}$/u.test(headline))continue;
    const type=types.get(headline.split(' - ')[0]);
    if(!type)continue;
    const description=typeof p.description==='string'?p.description:'';
    const id=description.match(/https:\/\/portal\.hzspk\.cz\/hzs-vyjezd\?file=udalost(?:&amp;|&)id=(\d{8,12})(?=['"])/)?.[1];
    // KML labels its local timestamp as Z. Use the actual visible local civil time.
    const wall=description.match(/^Čas vzniku:\s*(20\d\d-\d\d-\d\d \d\d:\d\d:\d\d)(?=<br\s*\/?>)/u)?.[1];
    const reportedAt=wallTime(wall||'',now);
    if(!id||!reportedAt||rows.has(id))continue;
    const title=headline.charAt(0)+headline.slice(1).toLocaleLowerCase('cs-CZ');
    const parts=String(p.Point?.coordinates||'').split(',');
    const [lon,lat]=parts.map(Number);
    // Don't republish the original point. Use a coarse area for nonsensitive categories only.
    const coords=['fire','traffic','hazmat','tech'].includes(type)&&parts.length>=2&&parts.length<=3&&
      lon>=12.25&&lon<=14.1&&lat>=48.9&&lat<=50.2
      ?[Math.round(lat*50)/50,Math.round(lon*50)/50]:[null,null];
    const area=parts.length>=2&&parts.length<=3 ? plzenMunicipalityAt(lat,lon) : null;
    rows.set(id,{id,title,type,reportedAt,lat:coords[0],lon:coords[1],...(area||{})});
  }
  if(points.length&&!rows.size)throw fail('invalid_kml_rows');
  return [...rows.values()];
}
async function boundedFetch(url,fetcher,kind){
  const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(9000),headers:{
    Accept:kind==='kml'?'application/vnd.google-earth.kml+xml,application/xml':'application/javascript,text/javascript',
    'User-Agent':'FireWatchCZ (+https://firewatchcz.cz/)'
  }});
  if(!res.ok||!res.body)throw fail(kind+'_unavailable');
  const mime=res.headers.get('content-type')||'';
  if(kind==='kml'&&!/(?:kml\+xml|application\/xml|text\/xml)/i.test(mime))throw fail('invalid_kml_type');
  let size=0;const chunks=[];
  for await(const buf of res.body){size+=buf.length;if(size>maxBytes)throw fail('feed_too_large');chunks.push(buf);}
  return Buffer.concat(chunks).toString('utf8');
}
export async function plzenEspRecovered(db) {
  const {rows}=await db.query(`SELECT EXISTS(SELECT 1 FROM app_settings WHERE key=$1 AND value='1') OR EXISTS(
    SELECT 1 FROM ingest_log l WHERE l.source='esp_region_plzensky' AND l.source_kind='esp'
      AND l.created_at >= $2::timestamptz AND COALESCE(l.error_text,'')='' AND l.accepted_count>0
      AND l.new_count+l.updated_count>0 AND EXISTS (SELECT 1 FROM events e
        WHERE e.source='plzensky' AND e.source_kind='esp' AND e.is_closed AND e.reported_at IS NOT NULL
          AND NULLIF(e.reported_at,'')::timestamptz BETWEEN l.created_at-INTERVAL '12 hours' AND l.created_at+INTERVAL '5 minutes'
          AND e.last_source_check_at>=l.created_at-INTERVAL '1 minute'
      )) AS recovered`,[stoppedKey,started]);
  return rows[0]?.recovered===true;
}
export async function storePlzenMapRows(db,rows) {
  if(!rows.length)return 0;
  const payload=JSON.stringify(rows);
  const result=await db.query(`
    INSERT INTO events(id,external_id,title,link,source_url,source,region,event_region,event_type,city_text,district_text,
      pub_date,reported_at,source_kind,source_note,is_jpo_event,status_text,status_source,source_status,
      normalized_status,is_closed,first_seen_status,first_seen_was_open,first_seen_at,last_seen_at,
      last_source_check_at,lat,lon,geo_source,geo_precision)
    SELECT 'plzensky:'||x.id,x.id,x.title,$2,$2,'plzensky','Plzeňský kraj','Plzeňský kraj',x.type,x.city,x.district,
      x."reportedAt",x."reportedAt",$3,$3,TRUE,'Stav nepotvrzen','source_estimated_unknown','Stav nepotvrzen',
      'unknown',FALSE,'Stav nepotvrzen',FALSE,NOW(),NOW(),NOW(),x.lat,x.lon,
      CASE WHEN x.lat IS NOT NULL THEN $3 END, CASE WHEN x.lat IS NOT NULL THEN 'locality' END
    FROM jsonb_to_recordset($1::jsonb) AS x(id text,title text,type text,"reportedAt" text,lat double precision,lon double precision,city text,district text)
    ON CONFLICT(id) DO NOTHING`,[payload,plzenMapUrl,plzenMapKind]);
  await db.query(`
    UPDATE events e SET city_text=COALESCE(NULLIF(e.city_text,''),x.city),
      district_text=COALESCE(NULLIF(e.district_text,''),x.district)
    FROM jsonb_to_recordset($1::jsonb) AS x(id text,city text,district text)
    WHERE e.id='plzensky:'||x.id AND e.source_kind=$2 AND e.manual_status_override IS NULL
      AND COALESCE(e.geo_source,'') NOT IN ('manual_event_edit','manual_event_create')
      AND ((NULLIF(e.city_text,'') IS NULL AND x.city IS NOT NULL)
        OR (NULLIF(e.district_text,'') IS NULL AND x.district IS NOT NULL))`,[payload,plzenMapKind]);
  return result.rowCount;
}
export async function fetchPlzenPublicKml(fetcher=fetch) {
  const script=await boundedFetch(config,fetcher,'config');
  return boundedFetch(plzenPublicLayerUrl(script),fetcher,'kml');
}
export async function acceptPlzenPublicKml({pool,insertIngestLog},raw,now=Date.now()) {
  const rows=parsePlzenPublicKml(raw,now);
  const db=await pool.connect();let inserted;
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['regional-dispatch:plzensky']);
    if(await plzenEspRecovered(db)){await db.query('COMMIT');return {stopped:true};}
    inserted=await storePlzenMapRows(db,rows);
    await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  await insertIngestLog({source:plzenFallbackSource,sourceKind:plzenMapKind,receivedCount:rows.length,
    acceptedCount:rows.length,newCount:inserted,unchangedCount:rows.length-inserted});
  return {accepted:rows.length,inserted};
}
export function makePlzenFallback({pool,fetcher=fetch,now=Date.now,getSetting,setSetting,insertIngestLog}) {
  let pending=false,stopped=false,failures=0,next=0;
  const checkPrimary=async()=>{
    if(!await plzenEspRecovered(pool))return false;
    await setSetting(stoppedKey,'1');stopped=true;return true;
  };
  return async()=>{
    if(pending||stopped||now()<next)return;
    pending=true;
    try {
      if(await getSetting(stoppedKey)==='1'){stopped=true;return;}
      if(await checkPrimary())return {stopped:true};
      const raw=await fetchPlzenPublicKml(fetcher);
      const result=await acceptPlzenPublicKml({pool,insertIngestLog},raw,now());
      if(result.stopped)await checkPrimary();
      failures=0;next=0;
      return result;
    }catch(error){
      failures++;next=now()+Math.min(60,5*2**Math.min(failures,4))*60_000;
      const code=error?.name==='TimeoutError'?'network_timeout':/^(?:invalid_kml(?:_rows|_type)?|public_layer_(?:not_found|invalid)|feed_too_large|(?:config|kml)_unavailable)$/.test(error?.message)?error.message:'check_failed';
      await insertIngestLog({source:plzenFallbackSource,sourceKind:plzenMapKind,errorText:code}).catch(()=>{});
      return {error:code};
    }finally{pending=false;}
  };
}
