import { parse } from 'node-html-parser';
import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';

const origin = 'https://hzscr.gov.cz';
const listing = origin + '/stredocesky-kraj/zpravodajstvi';
const osovPilot = 'RSS_FEED_208299';
const osovArticle = origin + '/stredocesky-kraj/pozar-prumyslove-haly-v-osove-na-berounsku-si-vyzadal-vyhlaseni-tretiho-stupne-pozarniho-poplachu-2';
// Future verified incidents only, with the single agreed Osov pilot as an exception.
export const EDITORIAL_WEB_ROLLOUT='2026-12-08T09:08:24Z';
const eligible = "source='stredocesky' AND is_jpo_event IS DISTINCT FROM false AND source_kind IS DISTINCT FROM 'manual'";
const eventDate = "COALESCE(CASE WHEN start_time_source IN ('manual','explicit','rss_description','esp') THEN NULLIF(start_time_iso,'')::timestamptz END,NULLIF(reported_at,'')::timestamptz,registered_at,first_seen_at)";
const fields = 'id,city_text,district_text,event_type,verified_alarm_level,' + eventDate + ' AS occurred_at';
const types = Object.freeze({fire:'Požár',traffic:'Dopravní nehoda',technical:'Technická pomoc',rescue:'Záchrana',hazmat:'Únik nebezpečné látky',false_alarm:'Planý poplach'});
const cues = Object.freeze({fire:/\bpozar\w*\b/,traffic:/\b(?:nehod\w*|srazk\w*)\b/,technical:/\btechnick\w* (?:pomoc|zasah)\w*\b/,rescue:/\b(?:zachran\w*|vyprost\w*)\b/,hazmat:/\bunik\w*\b/});
const months = 'ledna unora brezna dubna kvetna cervna cervence srpna zari rijna listopadu prosince'.split(' ');
const clean = v => typeof v === 'string' ? v.replace(/\s+/gu, ' ').trim() : '';
const norm = v => clean(v).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const dayFmt = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'});
const dayOf = value => {const t=new Date(value);return value && Number.isFinite(t.getTime()) ? dayFmt.format(t) : '';};

function officialUrl(value) {
  if(typeof value!=='string')return null;
  try {
    const u = new URL(value,origin);
    return u.origin===origin && !u.username && !u.password && /^\/stredocesky-kraj\/[a-z\d][a-z\d-]{10,240}$/.test(u.pathname) && u.pathname!==new URL(listing).pathname ? origin+u.pathname : null;
  } catch { return null; }
}

export function linkForPublication(value) {
  if(typeof value!=='string')return null;
  try {
    const u=new URL(value);
    if(u.protocol!=='https:' || u.port || u.username || u.password || value.length>700) return null;
    if(officialUrl(value)) return officialUrl(value);
    if(['www.facebook.com','facebook.com','m.facebook.com'].includes(u.hostname)
      && (/^\/[\w.\d-]+\/posts\/[\w-]+\/?$/.test(u.pathname) || (u.pathname==='/permalink.php' && /^\d+$/.test(u.searchParams.get('story_fbid')||'') && /^\d+$/.test(u.searchParams.get('id')||'')))) return u.href;
    return null;
  } catch {return null;}
}

function officialPhotoUrl(value) {
  if(typeof value!=='string'||value.length>500)return null;
  try {
    const u=new URL(value,origin);
    return u.origin===origin&&!u.username&&!u.password&&/^\/images\/stredocesky-kraj\/[a-z\d][a-z\d-]{3,220}(?:\.(?:png|jpe?g|webp))?$/i.test(u.pathname)
      ? origin+u.pathname+'?width=1080' : null;
  }catch{return null;}
}

export function parseStoryMedia(media) {
  if(media==null||media.mode==='illustration')return {mode:'illustration'};
  if(media.mode!=='link'&&media.mode!=='photo')return null;
  const source=linkForPublication(media.source);
  const credit=clean(media.credit);
  if(!source||credit.length<3||credit.length>120)return null;
  if(media.mode==='link')return {mode:'link',source,credit};
  const image=officialPhotoUrl(media.image);
  if(!image||!officialUrl(source)||media.permission!==true)return null;
  return {mode:'photo',source,credit,image};
}

function sourceDay(lead) {
  const match=norm(lead).match(/\b(\d{1,2})\.\s*(ledna|unora|brezna|dubna|kvetna|cervna|cervence|srpna|zari|rijna|listopadu|prosince) (20\d\d)\b/);
  if(!match)return '';
  return match[3]+'-'+String(months.indexOf(match[2])+1).padStart(2,'0')+'-'+match[1].padStart(2,'0');
}
function placeMatch(city,text) {
  const words=norm(city).match(/[a-z0-9]+/g) || [];
  if(!words.length)return false;
  const last=words.pop();
  // Czech locative forms are only hints, never authorization to publish.
  const options=last.length>=4 ? [last,last+'e',last+'u',last.replace(/[yaoe]$/,'')+'ech',last.replace(/[aeo]$/,'')+'e',last.replace(/[yae]$/,'')+'ich',last.replace(/[yae]$/,'')+'emi'] : [last];
  return new RegExp('(?:^|[^a-z0-9])'+[...words,'(?:'+options.join('|')+')'].join('[ -]')+'(?:$|[^a-z0-9])').test(norm(text));
}
export function collectEditorialLinks(html,event) {
  const root=parse(html);
  const links=new Set();
  for(const a of root.querySelectorAll('main h3 a[href]')){
    const u=officialUrl(a.getAttribute('href'));
    if(u && placeMatch(event.city_text,a.text+' '+new URL(u).pathname) && cues[event.event_type]?.test(norm(a.text))) links.add(u);
    if(links.size===3)break;
  }
  return [...links];
}
const levelLabels=Object.freeze({1:'I. stupeň',2:'II. stupeň',3:'III. stupeň',4:'zvláštní stupeň'});
const namedLevel=Object.freeze({i:1,prvni:1,ii:2,druhy:2,iii:3,treti:3,iv:4,zvlastni:4});
function explicitAlarmDowngrade(paragraphs, peak) {
  if(![2,3,4].includes(peak))return null;
  const marker=/^(?:poplachovy stupen|stupen pozarniho poplachu) byl (?:postupne )?snizen na /;
  const target=/^(iii|ii|iv|i|prvni|druhy|treti|zvlastni)(?=\.|\s|$)\.?/;
  const follow=/^ a (?:pote|nasledne)(?: pred pul (?:jednou|druhou|treti|ctvrtou|patou|sestou|sedmou|osmou|devatou|desatou|jedenactou|dvanactou)(?: hodinou)?(?: v noci| odpoledne| rano| vecer)?| v (?:[01]?\d|2[0-3]):[0-5]\d)? na /;
  const matches=paragraphs.map((text,index)=>({text,index})).filter(({text})=>marker.test(text));
  if(matches.length!==1)return null;
  const {text,index}=matches[0];
  const rest=text.replace(marker,'');
  const first=rest.match(target);
  if(!first)return null;
  const levels=[namedLevel[first[1]]];
  let tail=rest.slice(first[0].length);
  if(follow.test(tail)){
    tail=tail.replace(follow,'');
    const second=tail.match(target);
    if(!second)return null;
    levels.push(namedLevel[second[1]]);
    tail=tail.slice(second[0].length);
  }
  // An unrecognized continuation or later change is not safe to report automatically.
  if(/^\s*(?:a|na|ale|nebo|nasledne|pote|pak)\b/.test(tail)
    || levels.some((level,i)=>level>=(i?levels[i-1]:peak))
    || paragraphs.slice(index).some((value,i)=>/\b(?:zvys\w*|znovu vyhlas\w*)\b.{0,60}\b(?:poplachov\w* stup\w*|stup\w* pozarniho poplachu)\b|\b(?:poplachov\w* stup\w*|stup\w* pozarniho poplachu)\b.{0,60}\b(?:zvysen\w*|opet vyhlas\w*)\b/.test(i?value:tail)))return null;
  return {level:levels.at(-1),steps:levels};
}

function alarmUpdateText(alarm){
  return alarm.steps.length>1
    ? 'HZS potvrdil snížení poplachu nejprve na '+levelLabels[alarm.steps[0]]+' a potom na '+levelLabels[alarm.level]+'.'
    : 'HZS potvrdil snížení poplachu na '+levelLabels[alarm.level]+'.';
}

export function draftFromArticle(event,url,html) {
  if(!officialUrl(url))return null;
  const root=parse(html),heading=root.querySelector('main h1'), body=root.querySelector('#article-chapter-content');
  const lead=heading?.parentNode?.parentNode?.querySelector('p')?.text || '';
  if(!heading || !body || !lead || sourceDay(lead)!==dayOf(event.occurred_at)
    || !cues[event.event_type]?.test(norm(heading.text)) || !placeMatch(event.city_text,lead))return null;
  const title=(types[event.event_type]||'Zásah')+' · '+clean(event.city_text).slice(0,100);
  const paragraphs=body.querySelectorAll('p').map(p=>norm(p.text));
  const located=paragraphs.some(p=>/\b(?:podarilo(?: se hasicum)? pozar lokalizovat|pozar (?:se podarilo lokalizovat|byl lokalizovan)|podarilo se (?:hasicum )?lokalizovat pozar)\b/.test(p));
  const localizedAt=located?paragraphs.filter(p=>/poz[áa]r lokalizovat|lokalizovat pozar/.test(p))
    .map(p=>p.match(/^(?:v|ve) ([01]?\d|2[0-3]):([0-5]\d)\b/)?.[0]?.replace(/^v(?:e)? /,'')).find(Boolean):null;
  const roof=paragraphs.some(p=>/\b(?:doslo (?:take )?k propadu strechy|strecha (?:se propadla|zritila se))\b/.test(p));
  const extinguished=paragraphs.some(p=>/\b(?:pozar byl zcela zlikvidovan|hasici pozar zcela uhasili|velitel zasahu ohlasil likvidaci pozaru)\b/.test(p));
  const when=sourceDay(lead).split('-').reverse().map(Number).join('. ');
  const intro=event.event_type==='fire' ? 'Hasiči '+when+' zasahovali u požáru v obci '+clean(event.city_text)+'.' : 'HZS potvrdil zásah ze dne '+when+' v obci '+clean(event.city_text)+'.';
  const alarm=explicitAlarmDowngrade(paragraphs,Number(event.verified_alarm_level));
  const text=[intro,
    roof?'Podle HZS se propadla střecha objektu.':'',
    located?(localizedAt?'HZS potvrdil lokalizaci požáru v '+localizedAt+'.':'HZS potvrdil lokalizaci požáru.')+(!extinguished?' Lokalizace neznamená ukončení zásahu.':''):'',
    extinguished?'HZS oznámil likvidaci požáru.':'',
    alarm?alarmUpdateText(alarm):''].filter(Boolean).join(' ');
  const image=officialPhotoUrl(heading.parentNode?.parentNode?.querySelector('figure img[src]')?.getAttribute('src'));
  return {title,text,url:officialUrl(url),label:'HZS Středočeského kraje',headline:clean(heading.text).slice(0,220),
    ...(alarm?{alarm}:{}),
    ...(image?{media:{mode:'link',source:officialUrl(url),credit:'HZS Středočeského kraje',image}}:{})};
}

const supplementalSources = {
  radio:{url:'https://www.irozhlas.cz/rss/irozhlas/section/zpravy-domov',label:'iROZHLAS',path:/^\/zpravy-domov\/[a-z\d_-]+$/},
  kuryr:{url:'https://ikuryr.nehvizdy.cz/feed/',label:'Nehvizdský iKurýr',path:/^\/[a-z\d-]+\/[a-z\d-]+\/\d+\/$/},
  sdh:{url:'https://sdhnehvizdy.hasicovo.cz/',label:'SDH Nehvizdy',path:/^\/cs\/aktuality\/[a-z\d-]+$/},
  hasicovo:{url:'https://sdhnehvizdy.hasicovo.cz/',label:'Hasičovo.cz',origin:'https://www.hasicovo.cz',path:/^\/cs\/zpravy\/[a-z\d-]+$/}
};
const editorialXml = new XMLParser({ignoreAttributes:true,processEntities:false});
function nextDay(day){
  if(!day)return '';
  const next=new Date(day+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+1);return next.toISOString().slice(0,10);
}
export function findEditorialReferences(event,kind,payload) {
  const config=supplementalSources[kind];
  if(!config || !Object.hasOwn(supplementalSources,kind))return [];
  const day=dayOf(event.occurred_at);
  if(!day || !cues[event.event_type])return [];
  let entries=[];
  if(kind==='radio'||kind==='kuryr'){
    if(/<!DOCTYPE|<!ENTITY/i.test(payload))return [];
    const items=editorialXml.parse(payload)?.rss?.channel?.item;
    entries=(Array.isArray(items)?items:items?[items]:[]).slice(0,45).map(item=>({
      title:clean(item?.title),url:clean(item?.link),date:dayOf(clean(item?.pubDate))
    }));
  }else{
    const doc=parse(payload);
    const cards=kind==='sdh'?doc.querySelectorAll('.news-list__content'):doc.querySelectorAll('.highlighted-articles__link');
    entries=cards.slice(0,20).map(card=>{
      const a=kind==='sdh'?card.querySelector('.news-list__title a[href]'):card;
      const title=kind==='sdh'?a?.text:card.querySelector('.highlighted-articles__name')?.text;
      return {title:clean(title),url:a?.getAttribute('href'),date:card.querySelector('time')?.getAttribute('datetime')};
    });
  }
  const base=config.origin||new URL(config.url).origin,limit=nextDay(day),found=[];
  for(const entry of entries){
    if(!entry.url || !entry.title || entry.title.length>250 || !/^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      || entry.date<day || entry.date>limit || !cues[event.event_type].test(norm(entry.title)) || !placeMatch(event.city_text,entry.title))continue;
    try{
      const url=new URL(entry.url,base);
      if(url.origin!==base||url.username||url.password||!config.path.test(url.pathname))continue;
      const cleanUrl=base+url.pathname;
      if(found.some(item=>item.url===cleanUrl))continue;
      found.push({title:entry.title,source:config.label,url:cleanUrl,date:entry.date});
      if(found.length===2)break;
    } catch {}
  }
  return found;
}

async function download(url,fetcher,xml=false) {
  const result=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(8000),headers:{Accept:xml?'application/rss+xml, application/xml, text/xml':'text/html','User-Agent':'FireWatchCZ editorial pilot (+https://firewatchcz.cz/)'}});
  if(!result.ok || !result.body || !(xml?/\bxml\b/:/text\/html/).test(result.headers.get('content-type')||'')) throw new Error('editorial_source_unavailable');
  const decoder=new TextDecoder();let size=0,html='';
  for await(const part of result.body){
    size+=part.byteLength;
    if(size>2400000) throw new Error('editorial_source_too_large');
    html+=decoder.decode(part,{stream:true});
  }
  return html+decoder.decode();
}

export async function ensureEditorialSchema(db){
  await db.query(`CREATE TABLE IF NOT EXISTS dispatch_editorial (
    event_id text PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
    checked_at timestamptz,
    draft jsonb,
    revision text,
    approved_revision text,
    published jsonb NOT NULL DEFAULT '[]'::jsonb,
    published_at timestamptz
  )`);
  await db.query("ALTER TABLE dispatch_editorial ADD COLUMN IF NOT EXISTS auto_blocked boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS references_found jsonb NOT NULL DEFAULT '[]'::jsonb");
}
export function makeDispatchEditorial(db,{fetcher=fetch,autoFrom=null,allowOsov=false,extraSources=false}={}){
  const inflight=new Map();
  let cached=null,expires=0,cycleRunning=false;
  const extraCache=new Map();
  async function getExtra(event){
    if(!extraSources)return null;
    const local=norm(event.city_text)==='nehvizdy';
    const kinds=local?['radio','hasicovo','sdh','kuryr']:['radio','hasicovo'];
    const results=await Promise.all(kinds.map(async kind=>{
      const config=supplementalSources[kind];
      let entry=extraCache.get(config.url);
      if(!entry||entry.until<Date.now()){
        entry={until:Date.now()+15*60000,promise:download(config.url,fetcher,kind==='radio'||kind==='kuryr').catch(()=>null)};
        extraCache.set(config.url,entry);
      }
      const payload=await entry.promise;
      return payload?findEditorialReferences(event,kind,payload):null;
    }));
    return results.some(Array.isArray)?results.flatMap(x=>x||[]).slice(0,8):null;
  }
  async function getListing(){
    if(!cached || Date.now()>expires){
      expires=Date.now()+5*60000;
      cached=download(listing,fetcher).catch(e=>{cached=null;throw e;});
    }
    return cached;
  }
  async function research(id){
    if(inflight.has(id))return inflight.get(id);
    if(inflight.size>=2)return null;
    const job=(async()=>{
      const rows=(await db.query('SELECT '+fields+' FROM events WHERE '+eligible+' AND id=$1',[id])).rows;
      const event=rows[0];if(!event)return null;
      const extra=getExtra(event).catch(()=>null);
      const publishedRow=(await db.query('SELECT published FROM dispatch_editorial WHERE event_id=$1',[id])).rows[0];
      const prior=officialUrl((publishedRow?.published||[]).find(entry=>officialUrl(entry.url))?.url);
      const html=await getListing().catch(error=>{if(prior)return '';throw error;});
      const sources=new Set(prior?[prior]:[]);
      for(const url of collectEditorialLinks(html,event))sources.add(url);
      const matches=[];
      for(const url of [...sources].slice(0,4)){
        const draft=draftFromArticle(event,url,await download(url,fetcher));
        if(draft)matches.push(draft);
      }
      const competing=matches.length ? (await db.query(`SELECT 1 FROM events WHERE ${eligible}
        AND id<>$1 AND city_text=$2 AND event_type=$3
        AND first_seen_at BETWEEN $4::timestamptz-INTERVAL '3 days' AND $4::timestamptz+INTERVAL '3 days'
        AND (${eventDate} AT TIME ZONE 'Europe/Prague')::date=$5::date LIMIT 1`,
        [id,event.city_text,event.event_type,event.occurred_at,dayOf(event.occurred_at)])).rows.length>0 : false;
      const draft=matches.length===1 && !competing ? matches[0] : null;
      const revision=draft?createHash('sha256').update(JSON.stringify(draft)).digest('hex'):null;
      // Preserve approved content and never let a temporarily empty listing erase a reviewable draft.
      await db.query(`INSERT INTO dispatch_editorial(event_id,checked_at,draft,revision) VALUES($1,NOW(),$2::jsonb,$3)
        ON CONFLICT(event_id) DO UPDATE SET checked_at=NOW(),
        draft=CASE WHEN $4::boolean THEN NULL ELSE COALESCE(EXCLUDED.draft,dispatch_editorial.draft) END,
        revision=CASE WHEN $4::boolean THEN NULL ELSE COALESCE(EXCLUDED.revision,dispatch_editorial.revision) END`,
        [id,draft&&JSON.stringify(draft),revision,matches.length>1||competing]);
      const references=await extra;
      if(references)await db.query('UPDATE dispatch_editorial SET references_found=$2::jsonb WHERE event_id=$1',[id,JSON.stringify(references)]);
      return {found:!!draft,ambiguous:matches.length>1||competing,draft,revision,references};
    })().finally(()=>inflight.delete(id));
    inflight.set(id,job);
    return job;
  }
  async function publishOfficial(id,result){
    if(!autoFrom||!result?.found||!result.revision||!officialUrl(result.draft.url))return false;
    const draft=result.draft;
    const isPilot=allowOsov&&id===osovPilot&&draft.url===osovArticle;
    if(id===osovPilot&&!isPilot)return false;
    if(!draft.title || draft.text.length<10 || draft.text.length>1400 || draft.title.length>120)return false;
    const media=parseStoryMedia(draft.media);
    // Research only proposes a link. The automatic path can never embed a photo.
    if(!media||media.mode==='photo')return false;
    const {rows}=await db.query(`UPDATE dispatch_editorial ed
      SET published=jsonb_build_array(jsonb_build_object('title',$3::text,'text',$4::text,
        'url',$5::text,'media',$6::jsonb,'at',NOW())),published_at=NOW(),approved_revision=ed.revision
      FROM events e WHERE e.id=ed.event_id AND e.id=$1 AND ${eligible}
       AND e.verified_alarm_level IN (2,3,4) AND NOT ed.auto_blocked AND ed.published_at IS NULL
       AND jsonb_array_length(ed.published)=0 AND ed.revision=$2 AND ed.draft->>'url'=$5
       AND e.first_seen_at>NOW()-INTERVAL '3 days' AND (e.first_seen_at >= $7::timestamptz OR $8::boolean)
      RETURNING ed.event_id`,[id,result.revision,draft.title,draft.text,draft.url,JSON.stringify(media),autoFrom,isPilot]);
    return rows.length===1;
  }
  async function publishOfficialAlarmUpdate(id,result){
    const draft=result?.draft;
    if(!autoFrom||!result?.found||!draft?.alarm||!officialUrl(draft.url))return false;
    const level=draft.alarm.level;
    if(![1,2,3].includes(level))return false;
    const entry={title:'Aktualizace: stupeň požárního poplachu',text:alarmUpdateText(draft.alarm),
      url:draft.url,media:{mode:'illustration'},alarm_level:level};
    const {rows}=await db.query(`UPDATE dispatch_editorial ed
      SET published=ed.published||jsonb_build_array($3::jsonb||jsonb_build_object('at',NOW())),
          published_at=NOW()
      FROM events e WHERE e.id=ed.event_id AND e.id=$1 AND ${eligible}
        AND e.verified_alarm_level IN (2,3,4) AND e.verified_alarm_level>$5
        AND NOT ed.auto_blocked AND ed.published_at IS NOT NULL AND jsonb_array_length(ed.published)<40
        AND ed.revision=$2 AND ed.draft->>'url'=$4 AND e.first_seen_at>NOW()-INTERVAL '7 days'
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(ed.published) AS item WHERE item->>'url'=$4)
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(ed.published) AS item
          WHERE item->>'alarm_level' IN ('1','2','3') AND (item->>'alarm_level')::int<=$5)
      RETURNING ed.event_id`,[id,result.revision,JSON.stringify(entry),draft.url,level]);
    return rows.length===1;
  }
  const visibleEntries=row=>({...row,published:(row.published||[]).filter(item=>item.hidden!==true)});
  async function latestPublishedAlarms(ids){
    if(!ids.length)return new Map();
    // Removing a news item from the website does not undo an official alarm confirmation.
    const {rows}=await db.query(`SELECT event_id,(
      SELECT jsonb_build_object('level',item->'alarm_level','url',item->>'url','at',item->>'at')
      FROM jsonb_array_elements(published) WITH ORDINALITY AS arr(item,pos)
      WHERE item->>'alarm_level' IN ('1','2','3') ORDER BY pos DESC LIMIT 1
      ) AS alarm FROM dispatch_editorial WHERE event_id=ANY($1::text[])`,[ids]);
    const result=new Map();
    for(const {event_id,alarm} of rows){
      const url=officialUrl(alarm?.url);
      if(url&&[1,2,3].includes(alarm.level))result.set(event_id,{level:alarm.level,label:levelLabels[alarm.level],
        url,published_at:alarm.at});
    }
    return result;
  }
  async function latestPublishedAlarm(id){return (await latestPublishedAlarms([id])).get(id)||null;}
  async function run({startup=false}={}){
    if(cycleRunning)return;
    cycleRunning=true;
    try{
      const {rows}=await db.query(`SELECT e.id FROM events e LEFT JOIN dispatch_editorial ed ON e.id=ed.event_id
       WHERE ${eligible} AND e.verified_alarm_level IN (2,3,4)
        AND e.first_seen_at>NOW()-INTERVAL '7 days'
        AND (ed.checked_at IS NULL OR ed.checked_at<NOW()-INTERVAL '20 minutes' OR
          ($1::boolean AND e.id=$2 AND NOT COALESCE(ed.auto_blocked,false)
            AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(ed.published,'[]'::jsonb)) AS item
              WHERE item->>'alarm_level'='1')))
       ORDER BY CASE WHEN $1::boolean AND e.id=$2 THEN 0 ELSE 1 END,
         ed.checked_at NULLS FIRST,e.first_seen_at DESC LIMIT 4`,[startup&&!!autoFrom&&allowOsov,osovPilot]);
      let checked=0,drafts=0,ambiguous=0,source_errors=0,web_published=0,alarm_updates=0;
      for(const {id} of rows){
        try{const result=await research(id);if(result){checked++;drafts+=Number(result.found);ambiguous+=Number(result.ambiguous);if(await publishOfficial(id,result))web_published++;if(await publishOfficialAlarmUpdate(id,result))alarm_updates++;}}
        catch{source_errors++;}
      }
      return {checked,drafts,ambiguous,source_errors,web_published,alarm_updates};
    }finally{cycleRunning=false;}
  }
  async function listAdmin(term=''){
    const {rows}=await db.query(`SELECT ${fields},ed.checked_at,ed.draft,ed.revision,ed.approved_revision,ed.references_found,
      COALESCE(ed.published,'[]'::jsonb) AS published
      FROM events LEFT JOIN dispatch_editorial ed ON events.id=ed.event_id WHERE ${eligible}
       AND (($1='' AND (verified_alarm_level IN (2,3,4) AND first_seen_at>NOW()-INTERVAL '14 days' OR ed.event_id IS NOT NULL))
        OR ($1<>'' AND (strpos(lower(COALESCE(city_text,'')),lower($1))>0 OR events.id=$1)))
      ORDER BY first_seen_at DESC LIMIT 40`,[term]);
    return rows.map(visibleEntries);
  }
  async function listPublic(id=null,archive=false){
    const {rows}=await db.query(`SELECT event_id,city_text,verified_alarm_level,published,published_at
      FROM dispatch_editorial JOIN events ON events.id=event_id
      WHERE published_at IS NOT NULL AND ($1::text IS NULL OR event_id=$1)
      ORDER BY published_at DESC LIMIT $2`,[id,id?1:archive?500:50]);
    return rows.map(visibleEntries).filter(row=>row.published.length);
  }
  async function publish(id,{title,text,url,media,reviewed,revision=null}={}){
    title=clean(title);text=typeof text==='string'?text.trim():'';
    url=linkForPublication(url);
    const picture=parseStoryMedia(media);
    if(!picture||reviewed!==true||title.length<5||title.length>120||text.length<10||text.length>1400||!url
      || (revision!==null && (typeof revision!=='string'||!/^[a-f0-9]{64}$/.test(revision))))return null;
    return (await db.query(`INSERT INTO dispatch_editorial(event_id,published,published_at,approved_revision)
      SELECT id,jsonb_build_array(jsonb_build_object('title',$2::text,'text',$3::text,'url',$4::text,'media',$6::jsonb,'at',NOW())),NOW(),$5::text
      FROM events WHERE ${eligible} AND id=$1 AND ($5::text IS NULL OR EXISTS(
        SELECT 1 FROM dispatch_editorial WHERE event_id=$1 AND revision=$5))
      ON CONFLICT(event_id) DO UPDATE SET published=dispatch_editorial.published||EXCLUDED.published,
        published_at=NOW(),approved_revision=COALESCE(EXCLUDED.approved_revision,dispatch_editorial.approved_revision)
      WHERE jsonb_array_length(dispatch_editorial.published)<40
        AND ($5::text IS NULL OR (dispatch_editorial.revision=$5 AND dispatch_editorial.approved_revision IS DISTINCT FROM $5))
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(dispatch_editorial.published) AS item
          WHERE item->'hidden' IS DISTINCT FROM 'true'::jsonb AND item->>'title'=$2 AND item->>'text'=$3 AND item->>'url'=$4 AND COALESCE(item->'media','{"mode":"illustration"}'::jsonb)=$6::jsonb)
      RETURNING event_id`,[id,title,text,url,revision,JSON.stringify(picture)])).rows[0]??null;
  }
  async function removeEntry(id,at){
    if(typeof at!=='string'||at.length>45||!/^[0-9T:.+Z-]+$/.test(at)||!Number.isFinite(Date.parse(at)))return null;
    // The full timestamp identifies a single entry; reject a stale or ambiguous selection.
    return (await db.query(`UPDATE dispatch_editorial ed SET published=(
      SELECT jsonb_agg(CASE WHEN item->>'at'=$2 AND item->'hidden' IS DISTINCT FROM 'true'::jsonb
        THEN item||'{"hidden":true}'::jsonb ELSE item END ORDER BY pos)
      FROM jsonb_array_elements(ed.published) WITH ORDINALITY AS arr(item,pos)),
      published_at=(
        SELECT MAX((item->>'at')::timestamptz)
        FROM jsonb_array_elements(ed.published) AS arr(item)
        WHERE item->>'at'<>$2 AND item->'hidden' IS DISTINCT FROM 'true'::jsonb),
      auto_blocked=ed.auto_blocked OR NOT EXISTS(
        SELECT 1 FROM jsonb_array_elements(ed.published) AS arr(item)
        WHERE item->>'at'<>$2 AND item->'hidden' IS DISTINCT FROM 'true'::jsonb)
      WHERE event_id=$1 AND published_at IS NOT NULL AND
        (SELECT COUNT(*) FROM jsonb_array_elements(ed.published) AS arr(item)
         WHERE item->>'at'=$2 AND item->'hidden' IS DISTINCT FROM 'true'::jsonb)=1
      RETURNING event_id`,[id,at])).rows[0]??null;
  }
  async function withdraw(id){
    return (await db.query(`UPDATE dispatch_editorial ed SET published=(
      SELECT jsonb_agg(item||'{"hidden":true}'::jsonb ORDER BY pos)
      FROM jsonb_array_elements(ed.published) WITH ORDINALITY AS arr(item,pos)),
      published_at=NULL,approved_revision=NULL,auto_blocked=true
      WHERE event_id=$1 AND published_at IS NOT NULL RETURNING event_id`,[id])).rows[0]??null;
  }
  return {research,run,listAdmin,listPublic,publish,removeEntry,withdraw,latestPublishedAlarm,latestPublishedAlarms};
}
