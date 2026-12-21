const hour = 3600000;
const levels = {2:'II. stupeň', 3:'III. stupeň', 4:'Zvláštní stupeň'};
const kinds = {fire:'Požár', road:'Dopravní nehoda', rescue:'Záchrana', hazmat:'Únik nebezpečné látky', technical:'Technická pomoc'};
const safeSources = new Set(['stredocesky','pardubicky','ustecky','jihomoravsky','vysocina']);
const clean = (value, limit=180) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g,' ').trim().slice(0,limit) : '';
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const current = (value, since, now) => Number.isFinite(value) && value >= since && value <= now;

export function selectImportantTicker(news, events, now=Date.now(), manual=null) {
  const notices = [];
  for (const row of Array.isArray(news) ? news : []) {
    if (row?.sourceKind !== 'firewatch_notice') continue;
    const at = time(row.source_published_at);
    if (!current(at, now-72*hour, now) || !(time(row.tickerUntil)>now)) continue;
    const title = clean(row.tickerText || row.title), id = clean(row.id,100);
    if (!title || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
    notices.push({key:'notice:'+id, label:'Provoz', title, href:'/?view=dispatchStories&notice='+encodeURIComponent(id), at});
  }
  notices.sort((a,b)=>b.at-a.at);
  const incidents = [];
  for (const row of Array.isArray(events) ? events : []) {
    if (row?.is_jpo_event !== true || row.is_closed !== false || row.normalized_status !== 'active'
      || row.status_source !== 'explicit_open' || row.source_record_unavailable || row.closure_inferred
      || row.manual_status_override || !safeSources.has(row.source)) continue;
    const seen=Math.max(...[row.last_source_check_at,row.last_seen_at,row.esp_observed_at].map(v=>time(v)).filter(Number.isFinite));
    const at=time(row.reported_at || row.esp_first_observed_at || row.pub_date);
    if (!current(seen,now-hour,now) || !current(at,now-24*hour,now)) continue;
    const level=Number(row.editorial_alarm?.level ?? row.alarm_level);
    const city=clean(row.city_text,100), id=clean(row.id,150);
    if (!Object.hasOwn(levels,level) || !city || !id) continue;
    const href='/?'+new URLSearchParams({view:'events',day:'all',status:'open',source:row.source,q:city});
    const kind=Object.hasOwn(kinds,row.event_type)?kinds[row.event_type]:'Zásah';
    incidents.push({key:'event:'+id,label:levels[level],title:kind+' · '+city,href,level,at});
  }
  incidents.sort((a,b)=>b.level-a.level||b.at-a.at);
  const manualTitle=clean(manual?.text);
  const primary=manualTitle && time(manual?.until)>now ? [{key:'manual',label:'Provoz',title:manualTitle}] : [];
  return [...new Map([...primary,...notices,...incidents].map(x=>[x.key,x])).values()].slice(0,5);
}

export function startImportantTicker(doc=document, win=window) {
  const panel=doc.getElementById('importantTicker');
  const items=doc.getElementById('importantTickerItems');
  const copies=doc.getElementById('importantTickerCopies');
  const control=doc.getElementById('importantTickerPause');
  if (!panel||!items||!copies||!control) return;
  let previous='',busy=false,paused=false;
  try { paused=win.sessionStorage.getItem('fwImportantTickerPause')==='1'; } catch {}
  function updateControl() {
    panel.dataset.paused=String(paused);
    control.setAttribute('aria-pressed',String(paused));
    control.title=paused?'Spustit posun':'Pozastavit posun';
    control.setAttribute('aria-label',control.title+' důležitých informací');
    control.querySelector('span').textContent=paused?'▶':'Ⅱ';
  }
  updateControl();
  control.addEventListener('click',()=>{
    paused=!paused;
    try{win.sessionStorage.setItem('fwImportantTickerPause',paused?'1':'0');}catch{}
    updateControl();
  });
  const piece=(row,copy)=>{
    const li=doc.createElement('li');
    const link=doc.createElement(copy||!row.href?'span':'a');
    link.className='importantTickerLink';
    if (!copy&&row.href) link.href=row.href;
    const tag=doc.createElement('span');
    tag.className='importantTickerTag';
    tag.textContent=row.label;
    const title=doc.createElement('span');
    title.textContent=row.title;
    link.append(tag,title);
    li.append(link);
    return li;
  };
  const get=async path=>{
    const ctrl=new AbortController(), timer=win.setTimeout(()=>ctrl.abort(),8000);
    try{
      const response=await win.fetch(path,{cache:'no-store',credentials:'omit',signal:ctrl.signal});
      if(!response.ok)return [];
      const data=await response.json();
      return data.ok && Array.isArray(data.items)?data.items:[];
    }catch{return [];}finally{win.clearTimeout(timer);}
  };
  async function refresh(){
    if(doc.hidden||busy)return;
    busy=true;
    try{
      const [news,events,[manual]]=await Promise.all([get('/api/hzs-news'),get('/api/events?status=open&limit=35'),get('/api/ticker-notice')]);
      const rows=selectImportantTicker(news,events,Date.now(),manual);
      const signature=JSON.stringify(rows);
      if(signature!==previous){
        items.replaceChildren(...rows.map(row=>piece(row,false)));
        copies.replaceChildren(...rows.map(row=>piece(row,true)));
        panel.style.setProperty('--fw-ticker-duration',Math.max(28,rows.reduce((n,x)=>n+x.title.length+x.label.length,0)/3.7)+'s');
        panel.hidden=!rows.length;
        previous=signature;
      }
    }finally{busy=false;}
  }
  doc.addEventListener('visibilitychange',()=>{if(!doc.hidden)void refresh();});
  doc.addEventListener('firewatch:ticker-changed',()=>void refresh());
  win.setInterval(refresh,60000);
  void refresh();
}

if (typeof document !== 'undefined') startImportantTicker();
