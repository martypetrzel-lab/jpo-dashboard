import {createHash} from 'node:crypto';
import {parse} from 'node-html-parser';

const base='https://pkr.kr-stredocesky.cz/pkr/zasahy-jpo/?stupen_poplachu__exact=';
const levels=Object.freeze({2:['2','II.'],3:['3','III.'],4:['Z','Z - zvláštní']});
const monthNames='ledna února března dubna května června července srpna září října listopadu prosince'.split(' ');
const expected=['Název','Typ','Stav','Místo události','Stupeň poplachu','Poslední aktualizace dat'];
const hour=3_600_000, maxBytes=256*1024;
const prague=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
});
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]+/g,' ').replace(/\s+/gu,' ').trim();
const normalized=value=>clean(value).normalize('NFC').toLocaleLowerCase('cs-CZ');
function parsedTime(value,now) {
  const match=normalized(value).match(/^(\d{1,2})\. ([\p{L}]+) (\d{4}), (\d{1,2}):(\d{2})$/u);
  if(!match)return null;
  const [,d,m,y,h,min]=match,month=monthNames.indexOf(m)+1;
  if(!month||+d<1||+d>31||+h>23||+min>59)return null;
  const pad=x=>String(x).padStart(2,'0');
  const wall=`${y}-${pad(month)}-${pad(d)}T${pad(h)}:${min}:00`;
  const utc=Date.parse(wall+'Z');
  if(!Number.isFinite(utc))return null;
  const possible=[1,2].map(n=>utc-hour*n).filter(t=>prague.format(t).replace(' ','T')===wall);
  if(possible.length!==1||possible[0]>now+5*60_000||possible[0]<now-14*24*hour)return null;
  return new Date(possible[0]).toISOString();
}

export function parsePkrAlarmRows(html,level,now=new Date()) {
  if(!Object.hasOwn(levels,level)||typeof html!=='string'||Buffer.byteLength(html)>maxBytes||!Number.isFinite(+now))return [];
  const [query,display]=levels[level], sourceUrl=base+query;
  const page=parse(html);
  if(!page.querySelector('#changelist #result_list_wrapper'))return [];
  const table=page.querySelector('#changelist #result_list_wrapper table#result_list');
  if(!table)return [];
  const head=table.querySelector('thead tr');
  if(!head||head.children.map(node=>clean(node.text)).join('|')!==expected.join('|'))return [];
  const body=table.querySelector('tbody');
  if(!body)return [];
  const out=new Map();
  for(const row of body.children.slice(0,50)) {
    if(row.tagName!=='TR')continue;
    const cols=row.children;
    if(cols.length!==6||cols.some((cell,i)=>cell.tagName!==(i===0?'TH':'TD')))continue;
    const title=clean(cols[0].text);
    const plainStatus=normalized(cols[2].text);
    const status=plainStatus==='ukončená'?'ukončená'
      : plainStatus==='probíhá zásah'?'probíhá zásah'
      : plainStatus==='nová'?'nová':null;
    const city=clean(cols[3].structuredText.split('\n')[0]);
    const officialLevel=normalized(cols[4].text);
    if(!title||title.length>300||!city||city.length>120||!status)continue;
    if(officialLevel!==normalized(display)&&!(Number(level)===4&&officialLevel==='z'))continue;
    const type=clean(cols[1].querySelector('span[title]')?.getAttribute('title'));
    if(!type||!normalized(title).startsWith(normalized(type)+' - ')||
       !normalized(title).endsWith(' - '+normalized(city)))continue;
    const updatedAt=parsedTime(cols[5].text,+now);
    if(!updatedAt)continue;
    const key=createHash('sha256').update(JSON.stringify([normalized(title),normalized(city),Number(level),updatedAt])).digest('hex');
    out.set(key,{key,title,city,level:Number(level),status,updated_at:updatedAt,source_url:sourceUrl});
  }
  return [...out.values()];
}

export async function ensurePkrEditorialSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS pkr_editorial_evidence (
    key TEXT PRIMARY KEY, title TEXT NOT NULL, city TEXT NOT NULL, level INTEGER NOT NULL CHECK(level IN (2,3,4)),
    status TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL, source_url TEXT NOT NULL, observed_at TIMESTAMPTZ NOT NULL
  )`);
  await db.query(`CREATE TABLE IF NOT EXISTS pkr_editorial_poll (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton), last_attempt_at TIMESTAMPTZ NOT NULL
  )`);
}

async function boundedHtml(response) {
  if(!response.ok||!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')||''))throw new Error('invalid_pkr_response');
  if(Number(response.headers.get('content-length'))>maxBytes)throw new Error('pkr_limit');
  if(!response.body?.getReader)throw new Error('pkr_no_body');
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxBytes)throw new Error('pkr_limit');
      chunks.push(value);
    }
  } finally {await reader.cancel().catch(()=>{}); reader.releaseLock();}
  return Buffer.concat(chunks).toString('utf8');
}
function pkrPageIsExpected(html,level) {
  const doc=parse(html);
  const scope=doc.querySelector('#changelist #result_list_wrapper');
  if(!scope)return false;
  const filter=doc.querySelector('#changelist input[name="stupen_poplachu__exact"]')?.getAttribute('value');
  if(filter!==levels[level][0])return false;
  const head=scope.querySelector('table#result_list thead tr');
  return head?.children.map(node=>clean(node.text)).join('|')===expected.join('|')||
    /^Nalezeno záznamů:\s*0$/.test(clean(doc.querySelector('#paginator_result_count')?.text));
}

export function makePkrEditorial(db,{fetcher=fetch,now=()=>new Date()}={}) {
  let inflight=null;
  async function run() {
    const checkedAt=new Date(now()).toISOString();
    const claim=await db.query(`INSERT INTO pkr_editorial_poll(singleton,last_attempt_at) VALUES(TRUE,$1)
      ON CONFLICT(singleton) DO UPDATE SET last_attempt_at=EXCLUDED.last_attempt_at
      WHERE pkr_editorial_poll.last_attempt_at <= EXCLUDED.last_attempt_at - INTERVAL '30 minutes'
      RETURNING singleton`,[checkedAt]);
    if(!claim.rows.length)return {checked:0,stored:0,failed:0,throttled:true};
    let checked=0,stored=0,failed=0;
    for(const level of [2,3,4]) {
      try {
        const response=await fetcher(base+levels[level][0],{method:'GET',redirect:'error',signal:AbortSignal.timeout(6000),
          headers:{accept:'text/html','user-agent':'FireWatchCZ editorial evidence (https://firewatchcz.cz/)'}});
        const html=await boundedHtml(response);
        if(!pkrPageIsExpected(html,level))throw new Error('unrecognized_pkr_page');
        const records=parsePkrAlarmRows(html,level,new Date(checkedAt));
        for(const row of records) {
          const result=await db.query(`INSERT INTO pkr_editorial_evidence(key,title,city,level,status,updated_at,source_url,observed_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(key) DO NOTHING RETURNING key`,
          [row.key,row.title,row.city,row.level,row.status,row.updated_at,row.source_url,checkedAt]);
          stored+=result.rows.length;
        }
        checked++;
      } catch {failed++;}
    }
    await db.query(`DELETE FROM pkr_editorial_evidence WHERE observed_at < $1::timestamptz - INTERVAL '60 days'`,[checkedAt]);
    return {checked,stored,failed,throttled:false};
  }
  function refresh() {
    if(!inflight)inflight=run().finally(()=>{inflight=null;});
    return inflight;
  }
  async function list() {
    const {rows}=await db.query(`SELECT key,title,city,level,status,updated_at,source_url,observed_at
      FROM pkr_editorial_evidence ORDER BY updated_at DESC,key ASC LIMIT 150`);
    return rows;
  }
  return {refresh,list};
}
