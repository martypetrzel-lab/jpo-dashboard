import {createHash} from 'node:crypto';
import {parse} from 'node-html-parser';
import {listFirewatchNotices} from './firewatch-notices.js';

const origin='https://hzscr.gov.cz';
const regions=[
  ['stredocesky-kraj','Středočeský kraj'],['hlavni-mesto-praha','Praha'],
  ['jihomoravsky-kraj','Jihomoravský kraj'],['liberecky-kraj','Liberecký kraj'],
  ['zlinsky-kraj','Zlínský kraj','zpravodajstvi-2'],['pardubicky-kraj','Pardubický kraj'],
  ['ustecky-kraj','Ústecký kraj'],['vysocina-kraj','Kraj Vysočina'],
  ['plzensky-kraj','Plzeňský kraj'],['jihocesky-kraj','Jihočeský kraj'],
  ['karlovarsky-kraj','Karlovarský kraj'],['kralovehradecky-kraj','Královéhradecký kraj'],
  ['moravskoslezsky-kraj','Moravskoslezský kraj'],['olomoucky-kraj','Olomoucký kraj'],
];
export const hzsRegions=new Map(regions.map(([id,label,view='zpravodajstvi'])=>[id,{id,label,url:`${origin}/${id}/${view}`}]));

const hour=3_600_000;
const norm=text=>String(text??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/\s+/gu,' ').trim();
const tidy=text=>String(text??'').replace(/\s+/gu,' ').trim();
const denyHeadline=/\b(?:cvicen\w*|cvicil\w*|simulac\w*|soutez\w*|prevenc\w*|rady|radi|varovani|piet\w*|navod\w*|histor\w*|vyroci|kurz\w*|prevzal\w*|exkurz\w*|zkousk\w*|nabor\w*|seminar\w*|porad\w*)\b/;
const sensitive=/\b(?:atentat\w*|teror\w*|bomb\w*|strelb\w*|utocnik\w*|napaden\w*|ozbrojen\w* utok\w*|utok\w* na (?:skol\w*|lid\w*|osob\w*)|zhar\w*|zamerne zaloz\w*|vrazd\w*|sebevrazd\w*|pohresovan\w*|vybusnin\w*)\b/;
const drill=/\b(?:nametem cviceni|v ramci (?:taktickeho|proverovaciho) cviceni|slo o cviceni|simulovany pozar)\b/;

const types=[
  ['fire',/\b(?:pozar\w*|hori|horel\w*)\b/,'Požár','HZS zveřejnil zprávu o zásahu u požáru.'],
  ['road',/\b(?:doprav\w* nehod\w*|nehod\w* na silnic\w*|stret\w*.*(?:voz\w*|aut\w*|dodav\w*)|voz\w*.*nehod\w*)\b/,'Dopravní nehoda','HZS zveřejnil zprávu o zásahu u dopravní nehody.'],
  ['hazmat',/\b(?:unik\w* (?:plyn\w*|nebezpecn\w* lat\w*|chemik\w*|provozn\w* kapalin\w*))\b/,'Únik nebezpečné látky','HZS zveřejnil zprávu o zásahu při úniku látky.'],
  ['rescue',/\b(?:zachranil\w*|zachran\w* (?:osob\w*|zvirat\w*))\b/,'Záchrana','HZS zveřejnil zprávu o záchranném zásahu.'],
  ['technical',/\b(?:spadl\w* strom\w*|odstran\w* strom\w*|technick\w* pomoc\w*|cerpan\w* vod\w*)\b/,'Technická pomoc','HZS zveřejnil zprávu o zásahu technické pomoci.'],
];
const action=/\b(?:zasah\w*|vyjel\w*|vyjezd\w*|hasebn\w*|hasici|jednotk\w*|lokaliz\w*|uhasi\w*)\b/;
const typeOf=(title,lead)=> {
  if(denyHeadline.test(title)||/\butok\w*\b/.test(title)||drill.test(lead)||sensitive.test(title+' '+lead)||!action.test(lead))return null;
  return types.find(([,cue])=>cue.test(title)&&cue.test(lead))
    ?? types.find(([,cue])=>cue.test(lead));
};
function safePath(value,region) {
  try {
    const u=new URL(value,origin);
    const parts=u.pathname.split('/');
    if(u.origin!==origin||u.username||u.password||parts.length!==3||parts[1]!==region||!/^[a-z0-9][a-z0-9-]{9,240}$/.test(parts[2])||/^zpravodajstvi(?:-|$)/.test(parts[2]))return null;
    return origin+u.pathname;
  }catch{return null;}
}

export function hzsNewsCandidates(region,html) {
  const links=new Set();
  for(const a of parse(html).querySelectorAll('main h3 a[href]').slice(0,30)){
    const url=safePath(a.getAttribute('href'),region);
    const summary=a.parentNode?.parentNode?.querySelector('p')?.text??'';
    const title=norm(a.text),lead=norm(summary);
    if(url&&typeOf(title,lead))links.add(url);
    if(links.size>=6)break;
  }
  return [...links];
}

function iso(value) {
  if(!/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value??''))return null;
  const time=Date.parse(value);
  return Number.isFinite(time)?new Date(time).toISOString():null;
}
function placeFromLead(lead){
  // Use only clearly introduced municipality labels, never an address or an inferred point.
  const match=lead.match(/\bv obci ([\p{Lu}][\p{L}.-]*(?: (?:[\p{Lu}][\p{L}.-]*|nad|pod|u|ve|v)){0,3})(?=[,.;]| (?:na|se|byl|dnes|včera|zasáhl)\b|$)/u);
  const city=match?.[1]?.replace(/\.$/,'');
  return city&&city.length<=48?city:null;
}

export function hzsNewsFromArticle(region,source,html,now=Date.now()) {
  const sourceDef=hzsRegions.get(region);
  if(!sourceDef||safePath(source,region)!==source)return null;
  const doc=parse(html);
  const h=doc.querySelector('main h1'), body=doc.querySelector('#article-chapter-content');
  const lead=tidy(h?.parentNode?.parentNode?.querySelector('p')?.text);
  const type=typeOf(norm(h?.text),norm(lead));
  const published=iso(doc.querySelector('meta[property="article:published_time"]')?.getAttribute('content'));
  if(!h||!body||!type||!published)return null;
  const publishedMs=Date.parse(published);
  if(publishedMs>now+5*60_000||publishedMs<now-4*24*hour)return null;
  const paras=body.querySelectorAll('p').slice(0,65).map(p=>norm(p.text).slice(0,2200));
  if(!paras.length||paras.some(p=>sensitive.test(p)))return null;
  const [kind,,label,intro]=type;
  const headline=norm(h.text), brief=norm(lead);
  const combined=headline+' '+brief;
  const evidence=[brief,...paras];
  const says=pattern=>evidence.some(p=>pattern.test(p));
  const counts={dve:2,dvou:2,tri:3,ctyri:4,ctyr:4,pet:5,peti:5,sest:6,sesti:6,sedm:7,sedmi:7,osm:8,osmi:8,devet:9,deviti:9,deset:10,deseti:10,sedmnacti:17};
  const num='(\\d{1,2}|'+Object.keys(counts).join('|')+')';
  const unitEvidence=[
    new RegExp('\\bze '+num+' jednotek pozarni ochrany\\b'),
    new RegExp('\\b'+num+' jednot(?:ek|ky)(?: pozarni ochrany| hasicu)? zasahoval\\w*\\b')
  ];
  const dispatchEvidence=new RegExp('\\b(?:vyjelo|vyjely|vyjelo celkem|vyslalo|vyslano) (?:celkem )?'+num+' jednot(?:ek|ky)\\b');
  const getUnitCounts=patterns=>[...new Set(evidence
    .flatMap(p=>patterns.map(re=>p.match(re)?.[1]).filter(Boolean))
    .map(n=>counts[n]??Number(n)).filter(n=>n>=2&&n<=60))];
  const unitCounts=getUnitCounts(unitEvidence);
  const dispatched=getUnitCounts([dispatchEvidence]);
  const place=placeFromLead(lead);
  let subject=label, description=intro;
  const details=[];
  if(kind==='fire'){
    if(/\b(?:prumyslov\w* hal\w*|hal\w* v prumyslov\w* areal\w*|prumyslov\w* objekt\w*)\b/.test(combined)){
      if(/\bpozar\w* technologick\w* zarizen\w*\b/.test(combined)){
        subject='Požár technologického zařízení';
        description='Hasiči zasahovali u požáru technologického zařízení v průmyslovém objektu.';
      }else{
        subject='Požár v průmyslovém objektu';
        description=place?'Hasiči zasahovali u požáru v průmyslovém objektu v obci '+place+'.':'Hasiči zasahovali u požáru v průmyslovém objektu.';
      }
    }else if(/\bpozar\w* (?:(?:bytov\w*|rodinn\w*|polorouben\w*) )?dom\w*\b/.test(combined)){
      subject='Požár domu';
      description=place?'Hasiči zasahovali u požáru domu v obci '+place+'.':'HZS informoval o zásahu u požáru domu.';
    }else if(/\bpozar\w* (?:garaz\w*|aut\w*|voz\w*|les\w*)\b/.test(combined)){
      if(/\bpoz\w* les\w*/.test(combined))subject='Lesní požár';
      else if(/\bpoz\w* garaz\w*/.test(combined))subject='Požár garáže';
      else subject='Požár vozidla';
    }
    const grade=combined.match(/\b(?:vyhlaseni|vyhlasen\w*)\s+(treti\w*|druh\w*|zvlastn\w*|iii\.|ii\.|[23]\.)\s+stup\w*\s+(?:pozarniho\s+)?poplachu\b/);
    const level=/^(treti|iii\.|3\.)/.test(grade?.[1]??'')?'III. stupeň':/^(druh|ii\.|2\.)/.test(grade?.[1]??'')?'II. stupeň':grade?'zvláštní stupeň':null;
    if(level)details.push('V průběhu zásahu byl podle HZS vyhlášen '+level+' požárního poplachu.');
    if(says(/\b(?:pozar byl zcela zlikvidovan|hasici pozar zcela uhasili|velitel zasahu ohlasil likvidaci pozaru|jeho (?:uplnou )?likvidaci ohlasil velitel zasahu)\b/))details.push('HZS ve zprávě potvrdil likvidaci požáru.');
    else if(says(/\b(?:pozar (?:se podarilo lokalizovat|byl lokalizovan)|podarilo(?: se)? (?:hasicum )?(?:lokalizovat pozar|pozar lokalizovat))\b/))details.push('Hasičům se podle HZS podařilo zastavit další šíření požáru.');
    if(says(/\b(?:doslo (?:take )?k propadu strechy|strecha (?:objektu )?se propadla)\b/))details.push('Během požáru se propadla střecha objektu.');
    if(says(/\b(?:zamestnanci|obyvatele) [^.]{0,80}\bse stihli samostatne evakuovat\b/))details.push('Podle zprávy se lidé z objektu evakuovali vlastními silami.');
    if(says(/\b(?:museli [^.]{0,80}\bfiltry [^.]{0,65}\bvyjmout|museli [^.]{0,60}\bvyjmout filtry)\b/))details.push('Hasiči při zásahu vyjmuli filtry z technologického zařízení.');
  }
  if(kind==='road'){
    if(/\b(?:serii|nekolik)\b.{0,70}\b(?:vyjezd\w*|nehod\w*)\b/.test(brief)){
      subject='Několik výjezdů k dopravním nehodám';
      description='Krajský HZS v jedné zprávě shrnul několik samostatných zásahů u dopravních nehod.';
    }else if(/\bdodavk\w*\b.{0,70}\b(?:potok\w*|koryt\w*)\b/.test(combined)){
      subject='Dodávka skončila v potoce';
      description=place?'Hasiči zasahovali po sjezdu dodávky do potoka v obci '+place+'.':'Hasiči zasahovali po sjezdu dodávky ze silnice do potoka.';
    }else if(/\b(?:stret\w* dodavk\w* a osobn\w* aut\w*|stret dodavk\w* a osobn\w* automobil\w*)\b/.test(combined)){
      subject='Střet dodávky a osobního auta';
      description='Krajský HZS informoval o zásahu po střetu dodávky s osobním autem.';
    }
    if(says(/\b(?:vyprostili|vyprostovaly|vyprostovali) (?:jednu |dve |tri |ctyri )?osob\w*\b/))details.push('Hasiči z vozidel vyprošťovali osoby.');
    if(says(/\b(?:zacaly unikat provozni kapaliny|unikle latky sorbentem)\b/))details.push('Jednotky na místě řešily také únik provozních kapalin.');
    if(says(/\b(?:komunikace musela byt|silnice [^.]{0,65}zustavala) obousmerne uzavren\w*\b/))details.push('Silnice byla podle článku při zásahu uzavřená v obou směrech.');
  }
  if(unitCounts.length===1)details.push('Zpráva uvádí účast '+unitCounts[0]+' jednotek.');
  else if(!unitCounts.length&&dispatched.length===1)details.push('Podle HZS na místo vyjelo '+dispatched[0]+' jednotek.');

  const latest=iso(doc.querySelector('meta[property="article:modified_time"]')?.getAttribute('content'));
  const modified=latest&&latest>=published&&Date.parse(latest)<=now+5*60_000?latest:published;
  const id=createHash('sha256').update(source).digest('hex').slice(0,32);
  return {id,region,source,url:source,sourceLabel:'HZS · '+sourceDef.label,published,modified,kind,
    title:subject+(place?' · '+place:''),summary:[description,...details.slice(0,5)].join('\n')};
}

async function download(url,fetcher){
  const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(7500),headers:{
    Accept:'text/html','User-Agent':'FireWatchCZ regional HZS summaries (+https://firewatchcz.cz/)'
  }});
  if(!res.ok||!res.body||!/text\/html/i.test(res.headers.get('content-type')||''))throw Error('source_unavailable');
  const decoder=new TextDecoder();let total=0,html='';
  for await(const buf of res.body){
    total+=buf.byteLength;if(total>1_800_000)throw Error('source_too_large');
    html+=decoder.decode(buf,{stream:true});
  }
  return html+decoder.decode();
}
// Verified editorial addition from an official regional HZS channel (not a dispatch record).
const semtinNews=Object.freeze({
  url:'https://x.com/HZS_Pardubice/status/2134510262652653877',
  region:'pardubicky-kraj',
  published:'2026-12-20T04:44:38.556Z',
  title:'Požár kamionů na odstavné ploše v Semtíně',
  summary:[
    'V neděli 20. prosince kolem jedné ráno začalo hořet na odstavné ploše v pardubickém Semtíně. Požár zasáhl pět kamionů s návěsy a dva osobní automobily.',
    'Podle HZS na místě zasahovalo šest jednotek. Hasiči zastavili další šíření požáru, dohašování ztěžoval náklad ve dvou návěsech.',
    'HZS předběžně odhadl škodu na více než 100 milionů korun. Citované zprávy neuvádějí stupeň poplachu ani přesný čas ukončení zásahu.',
  ].join('\n'),
  secondary:'https://www.irozhlas.cz/zpravy-domov/v-pardubicich-shorelo-pet-kamionu-a-dve-osobni-auta-skoda-presahla-100-milionu_2612200811_pta',
});
const semtinId=createHash('sha256').update(semtinNews.url).digest('hex').slice(0,32);
function reviewedRegionalNews(r) {
  return r.id===semtinId && r.url===semtinNews.url && r.region===semtinNews.region;
}
export async function ensureHzsNewsSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS hzs_regional_news (
    id text PRIMARY KEY, region text NOT NULL, url text NOT NULL UNIQUE,
    source_published_at timestamptz NOT NULL, source_modified_at timestamptz NOT NULL,
    kind text NOT NULL, title text NOT NULL, summary text NOT NULL,
    changed_at timestamptz NOT NULL DEFAULT NOW(), hidden boolean NOT NULL DEFAULT false
  )`);
  await db.query(`INSERT INTO hzs_regional_news(id,region,url,source_published_at,source_modified_at,kind,title,summary)
    VALUES($1,$2,$3,$4,$4,'fire',$5,$6) ON CONFLICT DO NOTHING`,
    [semtinId,semtinNews.region,semtinNews.url,semtinNews.published,semtinNews.title,semtinNews.summary]);
}
export function makeHzsNews(db,{fetcher=fetch,now=Date.now}={}) {
  let running=false,cursor=0;
  let wakeAt=0;
  const checkedAt=new Map();
  async function run(){
    if(running||now()<wakeAt)return null;
    running=true; wakeAt=now()+10*60_000;
    const batch=Array.from({length:Math.min(4,regions.length)},(_,i)=>regions[(cursor+i)%regions.length][0]);
    cursor=(cursor+batch.length)%regions.length;
    const result={regions:batch.length,read:0,errors:0,processed:0,changed:0};
    try {
      // Only two simultaneous source requests, from known URLs.
      async function scan(region){
        let candidates;
        try{
          const source=hzsRegions.get(region);
          const html=await download(source.url,fetcher);
          if(!parse(html).querySelector('main h1'))throw Error('listing_structure');
          candidates=hzsNewsCandidates(region,html);
          result.read++;
        }catch{result.errors++;return;}
        for(const candidate of candidates){
          const last=checkedAt.get(candidate);
          if(last!=null&&now()-last<4*hour)continue;
          try{
            const art=hzsNewsFromArticle(region,candidate,await download(candidate,fetcher),now());
            if(art){
              const {rows}=await db.query(`INSERT INTO hzs_regional_news(id,region,url,source_published_at,source_modified_at,kind,title,summary)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8)
                ON CONFLICT(id) DO UPDATE SET source_modified_at=EXCLUDED.source_modified_at,kind=EXCLUDED.kind,
                  title=EXCLUDED.title,summary=EXCLUDED.summary,changed_at=NOW()
                WHERE NOT hzs_regional_news.hidden AND hzs_regional_news.source_modified_at<=EXCLUDED.source_modified_at
                  AND (hzs_regional_news.title,hzs_regional_news.summary,hzs_regional_news.kind,hzs_regional_news.source_modified_at)
                    IS DISTINCT FROM (EXCLUDED.title,EXCLUDED.summary,EXCLUDED.kind,EXCLUDED.source_modified_at)
                RETURNING id`,[art.id,art.region,art.url,art.published,art.modified,art.kind,art.title,art.summary]);
              result.processed++;result.changed+=rows.length;
            }
            checkedAt.set(candidate,now());
            while(checkedAt.size>180)checkedAt.delete(checkedAt.keys().next().value);
          }catch{result.errors++;}
        }
      }
      for(let j=0;j<batch.length;j+=2)await Promise.all(batch.slice(j,j+2).map(scan));
      return result;
    }finally{running=false;}
  }
  async function list(region,archive=false){
    const {rows}=await db.query(`SELECT id,region,url,kind,title,summary,source_published_at,source_modified_at
      FROM hzs_regional_news WHERE NOT hidden AND ($1::text IS NULL OR region=$1)
        AND source_published_at>=NOW()-($2::int * INTERVAL '1 day')
      ORDER BY source_published_at DESC,id LIMIT $3`,[region??null,archive?366:30,archive?500:30]);
    const regional=rows.filter(r=>hzsRegions.has(r.region)&&(safePath(r.url,r.region)===r.url||reviewedRegionalNews(r)))
      .map(r=>({...r,source_label:'HZS · '+hzsRegions.get(r.region).label,
        ...(reviewedRegionalNews(r)?{sourceKind:'hzs_reviewed',related_sources:[{label:'ČTK / iROZHLAS',url:semtinNews.secondary}]}:{})}));
    // If the same incident is later published on the official HZS web, prefer that article.
    const webDuplicate=regional.some(r=>r.region===semtinNews.region&&r.id!==semtinId&&r.kind==='fire'&&
      /kamion/.test(norm(r.title+' '+r.summary))&&/semtin|pardubic/.test(norm(r.title+' '+r.summary))&&
      new Date(r.source_published_at).toISOString().slice(0,10)==='2026-12-20');
    if(webDuplicate) return region ? regional.filter(r=>r.id!==semtinId) : [...listFirewatchNotices(now()),...regional.filter(r=>r.id!==semtinId)];
    return region ? regional : [...listFirewatchNotices(now()), ...regional];
  }
  async function hide(id){
    if(!/^[a-f0-9]{32}$/.test(id))return false;
    const {rows}=await db.query('UPDATE hzs_regional_news SET hidden=true WHERE id=$1 AND NOT hidden RETURNING id',[id]);
    return rows.length===1;
  }
  return {run,list,hide};
}
