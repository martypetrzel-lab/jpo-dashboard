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

export function formatFacebookDaily(day,rows){
  const incidents=new Map();
  for(const row of rows){
    if(row?.id&&row.is_jpo_event!==false&&Object.hasOwn(labels,row.source)&&row.source_kind!=='manual')
      incidents.set(String(row.id),row);
  }
  if(!incidents.size)return null;
  const regions=new Map(),counts=new Map();
  for(const row of incidents.values()){
    regions.set(row.source,1+(regions.get(row.source)||0));
    const key=Object.hasOwn(types,row.event_type)?row.event_type:'other';
    counts.set(key,1+(counts.get(key)||0));
  }
  const lines=[
    `🚒 FireWatch CZ | ${displayDay.format(new Date(day+'T00:00:00Z'))}`,
    `Evidované zásahy: ${incidents.size}`,
    [...regions].map(([key,n])=>`${labels[key]}: ${n}`).join(' · ')
  ];
  const top=[...counts].filter(([key])=>key!=='other').sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,3);
  if(top.length)lines.push('Nejčastější: '+top.map(([key,n])=>`${types[key]} (${n})`).join(', ')+'.');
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
    SELECT id,source,source_kind,event_type,is_jpo_event FROM events
    WHERE is_jpo_event IS DISTINCT FROM false
      AND source_kind IS DISTINCT FROM 'manual'
      AND (COALESCE(
        CASE WHEN start_time_source IN ('manual','explicit','rss_description','esp')
          THEN NULLIF(start_time_iso,'')::timestamptz ELSE NULL END,
        NULLIF(reported_at,'')::timestamptz,
        CASE WHEN source='stredocesky' THEN COALESCE(registered_at,first_seen_at) ELSE NULL END,
        NULLIF(pub_date,'')::timestamptz
      ) AT TIME ZONE 'Europe/Prague')::date BETWEEN $1::date AND ($2::date-1)
    ORDER BY source,id`,[day,today]);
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
