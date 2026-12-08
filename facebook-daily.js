const pageId='61587385144926';
const graph='https://graph.facebook.com/v27.0';
const displayDay=new Intl.DateTimeFormat('cs-CZ',{timeZone:'UTC',dateStyle:'long'});
const localClock=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
const labels={
  stredocesky:'Středočeský',pardubicky:'Pardubický',praha:'Praha (vybrané události)',
  vysocina:'Vysočina',ustecky:'Ústecký',jihomoravsky:'Jihomoravský',plzensky:'Plzeňský (jen ukončené)'
};
const types={fire:'Požáry',traffic:'Dopravní nehody',tech:'Technické pomoci',rescue:'Záchrany',hazmat:'Úniky nebezpečných látek',false_alarm:'Plané poplachy'};

export function facebookDailyWindow(now=new Date()){
  const p=Object.fromEntries(localClock.formatToParts(now).map(x=>[x.type,x.value]));
  if(p.hour!=='07'||Number(p.minute)>9)return null;
  const today=`${p.year}-${p.month}-${p.day}`;
  const day=new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  return {day,today};
}

const localDayName=new Intl.DateTimeFormat('cs-CZ',{timeZone:'UTC',weekday:'long'});
const singleTypes={fire:'Požár',traffic:'Dopravní nehoda',tech:'Technická pomoc',rescue:'Záchrana osob nebo zvířat',hazmat:'Únik nebezpečných látek',false_alarm:'Planý poplach'};
const categoryOfSubtype=new Map([
  ['požár','fire'],['dopravní nehoda','traffic'],['technická pomoc','tech'],['záchrana osob a zvířat','rescue'],
  ['únik nebezpečných látek','hazmat'],['planý poplach','false_alarm']
]);
function publishedType(row){
  // These adapters store the primary source category as subtype. Prefer it
  // over an incident keyword found in the longer title.
  if(['vysocina','ustecky','jihomoravsky','plzensky'].includes(row.source)){
    const category=categoryOfSubtype.get(String(row.subtype||'').trim().toLowerCase());
    if(category)return category;
  }
  return Object.hasOwn(types,row.event_type)?row.event_type:'other';
}
function publicCity(row){
  const city=String(row.city_text||'').trim();
  return city.length>=2&&city.length<=65&&/^\p{Lu}[\p{L}\p{M} .–-]*$/u.test(city)?city:null;
}
function incidentSummary(row){
  const kind=publishedType(row);
  const title=String(row.title||'').toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  if(kind==='tech'&&/odstraneni stromu|spadly strom/.test(title))return 'Odstranění stromu z komunikace';
  if(kind==='hazmat'&&/provoznich kapalin/.test(title))return 'Likvidace uniklých provozních kapalin';
  if(kind==='fire'){
    if(/kompost/.test(title))return 'Požár kompostu';
    if(/prumyslove objekt/.test(title))return 'Požár průmyslového objektu';
    if(/nizke budovy/.test(title))return 'Požár nízké budovy';
  }
  return singleTypes[kind]||null;
}
const gradeName=level=>({2:'II. stupeň poplachu',3:'III. stupeň poplachu',4:'zvláštní stupeň poplachu'})[level];

export function formatFacebookDaily(day,rows){
  const incidents=new Map(),continued=new Map();
  for(const row of rows){
    if(row?.id&&row.is_jpo_event!==false&&Object.hasOwn(labels,row.source)&&row.source_kind!=='manual'){
      if(row.carryover===true){
        if(gradeName(row.verified_alarm_level)&&publicCity(row)&&incidentSummary(row))continued.set(String(row.id),row);
      }else incidents.set(String(row.id),row);
    }
  }
  if(!incidents.size)return null;
  const regions=new Map(),counts=new Map();
  for(const row of incidents.values()){
    regions.set(row.source,1+(regions.get(row.source)||0));
    const key=publishedType(row);
    counts.set(key,1+(counts.get(key)||0));
  }
  const date=new Date(day+'T00:00:00Z');
  const top=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const lines=[
    `🚒 FireWatch CZ | Přehled zásahů • ${localDayName.format(date)} ${displayDay.format(date)}`,
    `Evidované zásahy: ${incidents.size}\n`+top.map(([key,n])=>`${types[key]||'Ostatní události'}: ${n}`).join(' · '),
    '📍 Podle krajů\n'+[...regions].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))
      .map(([key,n])=>`${labels[key]}: ${n}`).join(' · ')
  ];
  const examples=[],seen=new Set();
  const preference={fire:0,hazmat:1,tech:2,traffic:3};
  const picks=[...incidents.values()].filter(r=>publicCity(r)&&Object.hasOwn(preference,publishedType(r)))
    .sort((a,b)=>Number(b.verified_alarm_level||0)-Number(a.verified_alarm_level||0)||
      preference[publishedType(a)]-preference[publishedType(b)]||String(b.event_day||'').localeCompare(String(a.event_day||'')));
  for(const row of picks){
    const summary=incidentSummary(row),city=publicCity(row);
    const key=summary+'|'+city;
    if(!summary||seen.has(key))continue;
    seen.add(key);
    examples.push(`• ${city}: ${summary}${gradeName(row.verified_alarm_level)?` (${gradeName(row.verified_alarm_level)})`:''}`);
    if(examples.length===4)break;
  }
  if(examples.length)lines.push('🔥 Z výjezdů dne\n'+examples.join('\n'));
  if(continued.size){
    const previous=[...continued.values()].sort((a,b)=>b.verified_alarm_level-a.verified_alarm_level).slice(0,2);
    lines.push('🚨 Pokračující zásahy z dřívějška\n'+previous.map(r=>`• ${publicCity(r)}: ${incidentSummary(r)}, ${gradeName(r.verified_alarm_level)}. Ve FireWatchi při sestavení souhrnu vedený jako probíhající.`).join('\n')+
      '\nTyto zásahy nejsou v počtu nových výjezdů za uvedený den.');
  }
  lines.push('Jde o záznamy ve FireWatchi, nikoli o úplný součet výjezdů HZS. Pokrytí se liší podle kraje.',
    `https://firewatchcz.cz/?view=events&day=custom&from=${day}&to=${day}`);
  return lines.join('\n\n');
}

function facebookClient(token,fetchImpl) {
  async function request(path,body) {
    return fetchImpl(graph+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+token},
      ...(body?{body:new URLSearchParams(body)}:{}),
      signal:AbortSignal.timeout(9000),redirect:'error'
    });
  }
  return {
    async ownsTarget(){
      try{
        const response=await request('/me?fields=id');
        if(!response.ok)return response.status===400||response.status===401||response.status===403?'token_rejected':'identity_unavailable';
        const json=await response.json();
        return json.id===pageId?'ok':'wrong_page_token';
      }catch{return 'identity_unavailable';}
    },
    async send(message){
      try{
        const response=await request('/'+pageId+'/feed',{message});
        if(!response.ok)return {state:response.status>=500?'uncertain':'rejected'};
        const json=await response.json();
        return typeof json.id==='string'&&new RegExp('^'+pageId+'_[0-9]+$').test(json.id)
          ?{state:'published',post_id:json.id}:{state:'uncertain'};
      }catch{return {state:'uncertain'};}
    }
  };
}

export async function readFacebookDailyRows(pool,day,today){
  // Central Bohemia's RSS pub_date can move when the state changes. Prefer the
  // explicit start, the source report time or the first observation instead.
  const result=await pool.query(`
    WITH dated AS (
      SELECT id,source,source_kind,event_type,is_jpo_event,city_text,subtype,title,
        verified_alarm_level,is_closed,closure_inferred,manual_status_override,normalized_status,reconciliation_error,
        last_seen_at,esp_observed_at,
        (COALESCE(
          CASE WHEN start_time_source IN ('manual','explicit','rss_description','esp')
            THEN NULLIF(start_time_iso,'')::timestamptz ELSE NULL END,
          NULLIF(reported_at,'')::timestamptz,
          CASE WHEN source='stredocesky' THEN COALESCE(registered_at,first_seen_at) ELSE NULL END,
          NULLIF(pub_date,'')::timestamptz
        ) AT TIME ZONE 'Europe/Prague')::date AS event_day
      FROM events
      WHERE is_jpo_event IS DISTINCT FROM false
        AND source_kind IS DISTINCT FROM 'manual'
    )
    SELECT id,source,source_kind,event_type,is_jpo_event,city_text,subtype,title,
      verified_alarm_level,event_day::text,(event_day<$1::date) AS carryover
    FROM dated
    WHERE event_day BETWEEN $1::date AND ($2::date-1)
      OR (event_day BETWEEN ($1::date-7) AND ($1::date-1)
        AND verified_alarm_level IN (2,3,4) AND source_kind='esp'
        AND is_closed IS FALSE AND closure_inferred IS DISTINCT FROM TRUE
        AND manual_status_override IS NULL AND normalized_status='active'
        AND reconciliation_error IS NULL
        AND GREATEST(last_seen_at,esp_observed_at)>=NOW()-INTERVAL '90 minutes')
    ORDER BY event_day DESC,source,id`,[day,today]);
  return result.rows;
}

export function makeFacebookDaily({token,pool,getRows=(day,today)=>readFacebookDailyRows(pool,day,today),fetchImpl=fetch,log=()=>{}}){
  let active=false,seenDay=null;
  const client=facebookClient(token,fetchImpl);
  async function run(now=new Date()){
    const window=facebookDailyWindow(now);
    if(!token||active||!window||seenDay===window.day)return;
    const {day,today}=window;
    active=true;
    const key='firewatch_fb_daily:'+pageId+':'+day;
    let claimed=false;
    const record=async(state,extra={})=>{
      const value=JSON.stringify({state,...extra});
      await pool.query('UPDATE app_settings SET value=$2 WHERE key=$1',[key,value]);
      log(JSON.stringify({day,state,...extra}));
    };
    try{
      // Persistent claim precedes all external writes. A restart during an ambiguous POST
      // must skip retrying the date rather than risk a second public post.
      const claim=await pool.query(
        'INSERT INTO app_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING RETURNING key',
        [key,JSON.stringify({state:'claimed'})]);
      seenDay=day;
      if(!claim.rows.length)return;
      claimed=true;
      const coverage=await pool.query(`
        SELECT COUNT(DISTINCT DATE_TRUNC('hour',created_at AT TIME ZONE 'Europe/Prague'))::int AS hours
        FROM ingest_log WHERE source='esp32_firewatch_v1' AND COALESCE(error_text,'')=''
          AND created_at>=($1::date::timestamp AT TIME ZONE 'Europe/Prague')
          AND created_at<($2::date::timestamp AT TIME ZONE 'Europe/Prague')`,[day,today]);
      if((coverage.rows[0]?.hours||0)<18){await record('skipped_sparse_data');return;}
      const message=formatFacebookDaily(day,await getRows(day,today));
      if(!message){await record('skipped_no_records');return;}
      const owner=await client.ownsTarget();
      if(owner!=='ok'){await record(owner);return;}
      const {state,post_id}=await client.send(message);
      await record(state,post_id?{post_id}:{});
    }catch{
      // Don't emit Graph/DB errors or request details; those may contain secrets.
      try{if(claimed)await record('failed_or_uncertain');else log(JSON.stringify({day,state:'database_unavailable'}));}catch{log(JSON.stringify({day,state:'failed_or_uncertain'}));}
    }finally{active=false;}
  }
  return {run};
}
