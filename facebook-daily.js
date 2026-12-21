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
// One approved edition for the 10 December morning run (9 December's data).
const detailedEditionDay='2026-12-09';
const typeIcons={fire:'🔥',traffic:'🚗',tech:'🛠️',rescue:'🧑‍🚒',hazmat:'⚠️',false_alarm:'🚨',other:'•'};
const editionTypes={tech:'Technická pomoc',rescue:'Záchrana osob a zvířat'};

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
function incidentSummary(row,detailed=false){
  const kind=publishedType(row);
  const title=String(row.title||'').toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  if(kind==='tech'&&/odstraneni stromu|spadly strom/.test(title)){
    return detailed&&!/komunikac|silnic/.test(title)?'Odstranění stromu':'Odstranění stromu z komunikace';
  }
  if(detailed&&kind==='tech'&&/uzavreni hlavniho privodu vody/.test(title))return 'Uzavření hlavního přívodu vody';
  if(detailed&&kind==='traffic'&&/\bdn 2 oa\b|\bstret dvou osobnich/.test(title))return 'Nehoda dvou osobních aut';
  if(kind==='hazmat'&&/provoznich kapalin/.test(title))return 'Likvidace uniklých provozních kapalin';
  if(kind==='fire'){
    if(detailed&&/sazi v komine/.test(title))return 'Požár sazí v komíně';
    if(detailed&&/pozar\s*[-–]\s*skladka\b/.test(title))return 'Požár skládky';
    if(/kompost/.test(title))return 'Požár kompostu';
    if(/prumyslove objekt/.test(title))return 'Požár průmyslového objektu';
    if(/nizke budovy/.test(title))return 'Požár nízké budovy';
  }
  return singleTypes[kind]||null;
}
function recurringPlaces(incidents){
  const places=new Map();
  for(const row of incidents.values()){
    const city=publicCity(row);
    if(!city||row.source==='praha')continue;
    const key=`${row.source}:${String(row.district_text||'').trim().toLowerCase()}:${city.toLowerCase()}`;
    const place=places.get(key)||{city,rows:[]};
    place.rows.push(row);
    places.set(key,place);
  }
  return [...places.values()].filter(p=>p.rows.length>=3)
    .sort((a,b)=>b.rows.length-a.rows.length||a.city.localeCompare(b.city,'cs'))
    .slice(0,2).map(p=>{
      const specifics=[...new Set(p.rows.map(r=>incidentSummary(r,true))
        .filter((s,i)=>s&&s!==singleTypes[publishedType(p.rows[i])]))].slice(0,2);
      const kind=publishedType(p.rows[0]);
      const fallback=p.rows.every(r=>publishedType(r)===kind)&&Object.hasOwn(types,kind)
        ? ` (${(editionTypes[kind]||types[kind]).toLocaleLowerCase('cs')})` : '';
      return `• ${p.city}: ${p.rows.length} ${p.rows.length<=4?'zásahy':'zásahů'}`
        +(specifics.length ? `, například ${specifics.map(s=>s.toLocaleLowerCase('cs')).join(' a ')}.` : fallback+'.');
    });
}
const gradeName=level=>({2:'II. stupeň poplachu',3:'III. stupeň poplachu',4:'zvláštní stupeň poplachu'})[level];

const weekdayPlural=['nedělí','pondělků','úterků','střed','čtvrtků','pátků','sobot'];
const dayNumber = day => Math.floor(Date.parse(day+'T00:00:00Z')/86400000);
const gradeLabel = level => level===1?'I. stupeň poplachu':gradeName(level);

function dailyHighlight(day, incidents, top, baseline) {
  const count=incidents.size;
  if(count<12)return null;
  const local=[...incidents.values()].filter(r=>r.source==='stredocesky'&&r.source_kind==='esp').length;
  if(baseline?.length===4&&baseline.every(n=>Number.isInteger(n)&&n>=0)){
    const avg=baseline.reduce((a,b)=>a+b,0)/4;
    if(local>=5&&avg>=10&&Math.abs(local-avg)>=8&&Math.abs(local-avg)/avg>=0.25){
      const weekday=weekdayPlural[new Date(day+'T00:00:00Z').getUTCDay()];
      return `Ve Středočeském kraji FireWatch zaznamenal ${local} zásahů. Průměr předchozích čtyř ${weekday} se srovnatelným pokrytím byl ${avg.toLocaleString('cs-CZ',{maximumFractionDigits:1})}.`;
    }
  }
  const meaningful=top.filter(([key])=>Object.hasOwn(types,key));
  const options=[];
  const leader=meaningful[0];
  if(leader && leader[1]>=Math.ceil(count/3)){
    const [key,n]=leader;
    const percent=Math.round(100*n/count);
    options.push(`Z každých 100 evidovaných výjezdů připadlo přibližně ${percent} na kategorii „${types[key]}“.`);
  }
  const spread=meaningful.map(([key,n])=>[key,n,new Set(
    [...incidents.values()].filter(r=>publishedType(r)===key).map(r=>r.source)).size])
    .filter(([key,n,regions])=>n>=5&&regions>=3)
    .sort((a,b)=> b[2]-a[2]||a[1]-b[1]||a[0].localeCompare(b[0]));
  if(spread.length){
    const [key,n,width]=spread[0];
    options.push(`Kategorii „${types[key]}“ eviduje FireWatch v ${width} krajích; dohromady šlo o ${n} výjezdů.`);
  }
  const [first,second]=meaningful;
  if(first&&second&&second[1]>=5){
    const share=Math.round((first[1]+second[1])*100/count);
    if(share>=55&&share<100){
      options.push(`Dvě nejčastější kategorie („${types[first[0]]}“ a „${types[second[0]]}“) tvořily dohromady ${share} % evidovaných výjezdů.`);
    }
  }
  return options.length ? options[dayNumber(day)%options.length] : null;
}

function alarmFollowup(row, alarms) {
  const peak=gradeName(row.verified_alarm_level);
  const editorial=alarms.get(String(row.id));
  const latest=gradeLabel(editorial?.level);
  let link;
  try {
    const url=new URL(editorial?.url);
    if(url.protocol==='https:'&&url.hostname==='hzscr.gov.cz'&&!url.username&&!url.password)link=url.href;
  }catch{}
  const change=link&&latest&&Number(editorial.level)<Number(row.verified_alarm_level)
    ? ` Poslední potvrzená změna od HZS: ${latest}. Zdroj: ${link}` : '';
  return `${publicCity(row)}: ${incidentSummary(row)}. Nejvyšší potvrzený: ${peak}. FireWatch zásah při sestavení přehledu stále vedl jako probíhající.${change}`;
}

export function formatFacebookDaily(day,rows,{baseline=null,alarms=new Map()}={}){
  const incidents=new Map(),continued=new Map();
  for(const row of rows){
    if(row?.id&&row.is_jpo_event!==false&&Object.hasOwn(labels,row.source)&&row.source_kind!=='manual'&&row.source_kind!=='plzen_public_map'){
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
  const regionCounts=[...regions].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
  const detailed=day===detailedEditionDay;
  const lines=detailed?[
    `🚒 FireWatch CZ | Denní souhrn zásahů • ${localDayName.format(date)} ${displayDay.format(date)}`,
    `Evidované zásahy: ${incidents.size}`,
    '📊 Přehled podle typu\n'+top.map(([key,n])=>`${typeIcons[key]} ${editionTypes[key]||types[key]||'Ostatní události'}: ${n}`).join('\n'),
    '🗺️ Přehled podle krajů\n'+regionCounts
      .map(([key,n])=>key==='plzensky'?`• Plzeňský: ${n} (jen ukončené zásahy)`:`• ${labels[key]}: ${n}`).join('\n')
  ]:[
    `🚒 FireWatch CZ | Přehled zásahů • ${localDayName.format(date)} ${displayDay.format(date)}`,
    `Evidované zásahy: ${incidents.size}\n`+top.map(([key,n])=>`${types[key]||'Ostatní události'}: ${n}`).join(' · '),
    '📍 Podle krajů\n'+regionCounts
      .map(([key,n])=>`${labels[key]}: ${n}`).join(' · ')
  ];
  const [first,second]=top;
  const highlight=detailed&&incidents.size>=12&&first&&second&&second[1]>=3&&
      Object.hasOwn(types,first[0])&&Object.hasOwn(types,second[0])
    ? `Dvě nejčastější kategorie: ${(editionTypes[first[0]]||types[first[0]]).toLocaleLowerCase('cs')} a ${(editionTypes[second[0]]||types[second[0]]).toLocaleLowerCase('cs')}. Dohromady ${first[1]+second[1]} z ${incidents.size} evidovaných zásahů.`
    : dailyHighlight(day,incidents,top,baseline);
  if(highlight){
    if(detailed)lines[1]+='\n'+highlight;
    else lines.push('🔎 Co z čísel vyčnívá\n'+highlight);
  }
  if(detailed){
    const places=recurringPlaces(incidents);
    if(places.length)lines.push('📍 Kde se vyjíždělo opakovaně\n'+places.join('\n'));
  }
  const examples=[],seen=new Set();
  const preference={fire:0,hazmat:1,tech:2,traffic:3};
  const picks=[...incidents.values()].filter(r=>publicCity(r)&&Object.hasOwn(preference,publishedType(r)))
    .sort((a,b)=>Number(b.verified_alarm_level||0)-Number(a.verified_alarm_level||0)||
      preference[publishedType(a)]-preference[publishedType(b)]||
      Number(detailed&&incidentSummary(b,true)!==singleTypes[publishedType(b)])-
      Number(detailed&&incidentSummary(a,true)!==singleTypes[publishedType(a)])||
      String(b.event_day||'').localeCompare(String(a.event_day||'')));
  const exampleKinds=new Set();
  function addExample(row) {
    const summary=incidentSummary(row,detailed),city=publicCity(row);
    const key=summary+'|'+city;
    if(!summary||seen.has(key)||examples.length>=4)return;
    seen.add(key);
    exampleKinds.add(publishedType(row));
    examples.push(`• ${city}: ${summary}${gradeName(row.verified_alarm_level)?` (${gradeName(row.verified_alarm_level)})`:''}`);
  }
  // Verified major incidents first, then one example per represented type
  // before spending the remaining spaces on additional examples of a type.
  for(const row of picks)if(gradeName(row.verified_alarm_level))addExample(row);
  if(detailed)for(const row of picks)if(incidentSummary(row,true)!==singleTypes[publishedType(row)])addExample(row);
  for(const row of picks)if(!exampleKinds.has(publishedType(row)))addExample(row);
  for(const row of picks)addExample(row);
  if(examples.length)lines.push('🔥 Z výjezdů dne\n'+examples.join('\n'));
  if(continued.size){
    const previous=[...continued.values()].sort((a,b)=>b.verified_alarm_level-a.verified_alarm_level).slice(0,2);
    lines.push('🚨 Pokračující zásahy z dřívějška\n'+previous.map(r=>`• ${alarmFollowup(r,alarms)}`).join('\n')+
      '\nTyto zásahy nejsou v počtu nových výjezdů za uvedený den.');
  }
  lines.push('Jde o záznamy ve FireWatchi, nikoli o úplný součet výjezdů HZS. Pokrytí se liší podle kraje.',
    'Chceš vyzkoušet FireWatch CZ na Androidu? Napiš nám soukromou zprávu.',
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

// Use one local-day rule for both the report and its benchmark.
const eventDaySQL = `(COALESCE(
CASE WHEN start_time_source IN ('manual','explicit','rss_description','esp')
THEN NULLIF(start_time_iso,'')::timestamptz ELSE NULL END,
NULLIF(reported_at,'')::timestamptz,
CASE WHEN source='stredocesky' THEN COALESCE(registered_at,first_seen_at) ELSE NULL END,
NULLIF(pub_date,'')::timestamptz
) AT TIME ZONE 'Europe/Prague')::date`;

export async function readFacebookDailyBaseline(pool,day) {
  const result=await pool.query(`
    WITH target AS (
      SELECT ($1::date - n*7) AS day FROM generate_series(0,4) n
    ), coverage AS (
      SELECT target.day, COUNT(DISTINCT DATE_TRUNC('hour',l.created_at AT TIME ZONE 'Europe/Prague'))::int AS hours
      FROM target LEFT JOIN ingest_log l ON l.source='esp32_firewatch_v1' AND COALESCE(l.error_text,'')=''
        AND l.created_at>=(target.day::timestamp AT TIME ZONE 'Europe/Prague')
        AND l.created_at<((target.day+1)::timestamp AT TIME ZONE 'Europe/Prague')
      GROUP BY target.day
    ), dated AS (
      SELECT ${eventDaySQL} AS day FROM events
      WHERE source='stredocesky' AND source_kind='esp' AND is_jpo_event IS DISTINCT FROM false
    ), totals AS (
      SELECT target.day, COUNT(dated.day)::int AS total
      FROM target LEFT JOIN dated ON dated.day=target.day GROUP BY target.day
    )
    SELECT coverage.hours,totals.total FROM coverage JOIN totals USING(day) ORDER BY coverage.day DESC`,[day]);
  return result.rows.length===5&&result.rows.every(r=>r.hours===24)
    ? result.rows.slice(1).map(r=>r.total) : null;
}

export async function readFacebookDailyRows(pool,day,today){
  // Central Bohemia's RSS pub_date can move when the state changes. Prefer the
  // explicit start, the source report time or the first observation instead.
  const result=await pool.query(`
    WITH dated AS (
      SELECT id,source,source_kind,event_type,is_jpo_event,city_text,district_text,subtype,title,
        verified_alarm_level,is_closed,closure_inferred,manual_status_override,normalized_status,reconciliation_error,
        last_seen_at,esp_observed_at,
        ${eventDaySQL} AS event_day
      FROM events
      WHERE is_jpo_event IS DISTINCT FROM false
        AND source_kind IS DISTINCT FROM 'manual' AND source_kind IS DISTINCT FROM 'plzen_public_map'
    )
    SELECT id,source,source_kind,event_type,is_jpo_event,city_text,district_text,subtype,title,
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

export function makeFacebookDaily({token,pool,getRows=(day,today)=>readFacebookDailyRows(pool,day,today),
  getBaseline=day=>readFacebookDailyBaseline(pool,day),getAlarms=async()=>new Map(),fetchImpl=fetch,log=()=>{}}){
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
      const rows=await getRows(day,today);
      const olderIds=rows.filter(r=>r.carryover&&gradeName(r.verified_alarm_level)).map(r=>String(r.id));
      const [baseline,alarms]=await Promise.all([
        Promise.resolve().then(()=>getBaseline(day)).catch(()=>null),
        Promise.resolve().then(()=>getAlarms(olderIds)).catch(()=>new Map())
      ]);
      const message=formatFacebookDaily(day,rows,{baseline,alarms});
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
