(() => {
  const panel=document.getElementById('dispatchStoriesCard');
  if(!panel)return;
  const list=document.getElementById('dispatchStoriesList');
  const admin=document.getElementById('dispatchStoryAdmin');
  const queue=document.getElementById('dispatchStoryQueue');
  const search=document.getElementById('dispatchStorySearch');
  const status=document.getElementById('dispatchStoryStatus');
  const pkrStatus=document.getElementById('dispatchStoryPkrStatus');
  const pkrItems=document.getElementById('dispatchStoryPkrItems');
  let isAdmin=false,adminLoad=0,publicLoad=0,searchTerm='';
  const el=(tag,text,className)=>{const a=document.createElement(tag);if(text)a.textContent=text;if(className)a.className=className;return a;};
  const btn=(text,handler)=>{const a=el('button',text,'btn');a.type='button';a.addEventListener('click',handler);return a;};
  const link=(url,text,external=false)=>{
    const anchor=el('a',text);
    const resolved=new URL(url,location.origin);
    if(resolved.protocol==='https:' || (!external && resolved.origin===location.origin))anchor.href=resolved.href;
    if(external){anchor.target='_blank';anchor.rel='noopener noreferrer';}
    return anchor;
  };
  const storyUrl=id=>'/?view=dispatchStories&story='+encodeURIComponent(id);
  const localTime=new Intl.DateTimeFormat('cs-CZ',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Prague'});
  const dates=t=>t?localTime.format(new Date(t)):'';
  const levels={1:'I. stupeň',2:'II. stupeň',3:'III. stupeň',4:'zvláštní stupeň'};
  async function api(url,body){
    const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    if(!r.ok)throw new Error(String(r.status));
    return r.json();
  }
  const illustration='/dispatch-story-illustration.svg';
  const displaySource=value=>{
    try{return new URL(value).hostname==='hzscr.gov.cz'?'HZS Středočeského kraje':'Facebook (původní příspěvek)';}
    catch{return 'původní zdroj';}
  };
  function picture(media){
    const figure=el('figure',null,'dispatchStoryMedia'),image=el('img');
    image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';
    const caption=el('figcaption',null,'hint');
    function showIllustration(){
      image.alt='Ilustrační grafika FireWatch CZ, nikoliv snímek zásahu';image.src=illustration;
      caption.textContent='Ilustrační grafika: FireWatch CZ';
      if(media?.source)caption.append(document.createTextNode(' · Foto: '),link(media.source,media.credit+' ↗',true));
    }
    if(media?.mode==='photo'&&media.image&&media.source){
      image.alt='Fotografie ze zásahu';image.src=media.image;
      caption.append(document.createTextNode('Foto: '),link(media.source,media.credit+' ↗',true));
      image.addEventListener('error',showIllustration,{once:true});
    }else showIllustration();
    figure.append(image,caption);return figure;
  }
  const hzsSection=document.getElementById('hzsRegionalNews');
  const hzsRegion=document.getElementById('hzsNewsRegion');
  const hzsList=document.getElementById('hzsNewsList');
  const hzsStatus=document.getElementById('hzsNewsStatus');
  const hzsKind=document.getElementById('hzsNewsKind');
  const hzsKinds=new Map([['fire','Požár'],['road','Dopravní nehoda'],['rescue','Záchrana'],
    ['hazmat','Únik nebezpečné látky'],['technical','Technická pomoc']]);
  const newsDay=new Intl.DateTimeFormat('cs-CZ',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Prague'});
  const newsTime=new Intl.DateTimeFormat('cs-CZ',{hour:'numeric',minute:'2-digit',timeZone:'Europe/Prague'});
  const monthKey=new Intl.DateTimeFormat('sv-SE',{year:'numeric',month:'2-digit',timeZone:'Europe/Prague'});
  const monthLabel=new Intl.DateTimeFormat('cs-CZ',{year:'numeric',month:'long',timeZone:'Europe/Prague'});
  function appendMonths(root,entries,openMonths){
    const months=new Map();
    for(const entry of entries.sort((a,b)=>b.at-a.at)){
      const key=monthKey.format(entry.at);
      if(!months.has(key))months.set(key,[]);
      months.get(key).push(entry);
    }
    const initiallyOpen=!openMonths.size;
    for(const [key,items] of months){
      const bucket=el('details',null,'newsMonth'),head=el('summary',null,'newsMonthHeading');
      if(!openMonths.has(key))openMonths.set(key,initiallyOpen&&key===months.keys().next().value);
      bucket.open=openMonths.get(key);
      bucket.addEventListener('toggle',()=>openMonths.set(key,bucket.open));
      const label=monthLabel.format(items[0].at);
      head.append(el('span',label[0].toLocaleUpperCase('cs-CZ')+label.slice(1)),el('span',String(items.length),'newsMonthCount'));
      const grid=el('div',null,'hzsNewsGrid');
      grid.append(...items.map(x=>x.card));bucket.append(head,grid);root.append(bucket);
    }
  }
  const hzsMonths=new Map(), editorialMonths=new Map();

  let hzsSequence=0,hzsRows=[],hzsCount=0;
  const initialNotice=new URLSearchParams(location.search).get('notice');
  let noticeSection=null, noticeAnchorUsed=false;
  function renderNotices(rows){
    if(!noticeSection){
      noticeSection=el('details',null,'newsMonth newsNotices');
      list.after(noticeSection);
    }
    noticeSection.replaceChildren();
    noticeSection.hidden=!rows.length;
    if(!rows.length)return;
    const heading=el('summary','Provozní informace FireWatch','newsMonthHeading');
    heading.id='firewatchNoticeHeading';
    const grid=el('div',null,'hzsNewsGrid');
    for(const row of rows){
      if(!/^[a-z0-9-]+$/.test(row.id)||!Number.isFinite(Date.parse(row.source_published_at)))continue;
      const card=el('article',null,'hzsNewsCard');
      card.id='notice-'+row.id;
      card.append(el('div',row.source_label,'hzsNewsTags'),el('h4',row.title,'hzsNewsTitle'),
        el('p','Stav ověřen '+dates(row.source_published_at),'hint'));
      for(const line of String(row.summary).split('\n'))if(line)card.append(el('p',line,'hzsNewsIntro'));
      const footer=el('div',null,'hzsNewsFooter');
      for(const source of row.sources||[]){
        try{if(new URL(source.url).protocol==='https:')footer.append(link(source.url,source.label+' ↗',true));}catch{}
      }
      card.append(footer);grid.append(card);
    }
    noticeSection.append(heading,grid);
    if(!noticeAnchorUsed && initialNotice){
      const target=document.getElementById('notice-'+initialNotice);
      if(target){noticeSection.open=true;noticeAnchorUsed=true;target.scrollIntoView();}
    }
  }
  function showHzsCount(){
    hzsStatus.textContent=hzsCount?'Zobrazené zprávy: '+hzsCount:'Pro tento výběr zatím nemáme žádnou zprávu.';
  }
  function renderHzsNews(){
    if(!hzsList)return;
    hzsList.replaceChildren();
    hzsCount=0;
    const entries=[];
    for(const row of hzsRows){
      if(hzsKind?.value&&hzsKind.value!==row.kind)continue;
      let url;
      try{url=new URL(row.url);}catch{continue;}
      const reviewed=row.sourceKind==='hzs_reviewed' && url.origin==='https://x.com' && /^\/HZS_Pardubice\/status\/\d+$/.test(url.pathname);
      if((url.origin!=='https://hzscr.gov.cz'&&!reviewed)||url.username||url.password)continue;
      const published=new Date(row.source_published_at);
      if(!Number.isFinite(published.getTime()))continue;
      const card=el('article',null,'hzsNewsCard');
      if(hzsKinds.has(row.kind))card.dataset.kind=row.kind;
      const tags=el('div',null,'hzsNewsTags');
      tags.append(el('span',hzsKinds.get(row.kind)||'Zásah','hzsNewsTag hzsNewsType'),
        el('span',String(row.source_label??'').replace(/^HZS · /,'')||'Krajský HZS','hzsNewsTag'));
      const time=el('time',newsDay.format(published)+' · '+newsTime.format(published),'hint');time.dateTime=published.toISOString();
      const [intro,...details]=String(row.summary??'').split('\n').map(v=>v.trim()).filter(Boolean);
      card.append(tags,el('h5',row.title,'hzsNewsTitle'),time);
      if(intro)card.append(el('p',intro,'hzsNewsIntro'));
      if(details.length){
        const facts=el('details',null,'hzsNewsFacts'),items=el('ul');
        for(const detail of details)items.append(el('li',detail));
        facts.append(el('summary','Podrobnosti zásahu'),items);
        card.append(facts);
      }
      const footer=el('div',null,'hzsNewsFooter');
      footer.append(link(url.href,'Původní zpráva HZS ↗',true));
      for(const source of row.related_sources||[]){
        try{if(new URL(source.url).protocol==='https:')footer.append(link(source.url,source.label+' ↗',true));}catch{}
      }
      if(isAdmin)footer.append(btn('Skrýt zprávu',async()=>{
        if(!window.confirm('Skrýt tuto samostatnou zprávu HZS na FireWatch? Výjezdů se změna nedotkne.'))return;
        try{
          await api('/api/admin/hzs-news/'+encodeURIComponent(row.id)+'/hide',{confirmed:true});
          hzsRows=hzsRows.filter(r=>r.id!==row.id);renderHzsNews();
          hzsStatus.textContent='Zpráva byla skryta.';
        }catch{hzsStatus.textContent='Zprávu se nepodařilo skrýt.';}
      }));
      card.append(footer);entries.push({card,at:+published});hzsCount++;
    }
    appendMonths(hzsList,entries,hzsMonths);
  }
  async function loadHzsNews(){
    if(!hzsSection||hzsSection.hidden)return;
    const seq=++hzsSequence;
    hzsStatus.textContent='Načítám zprávy HZS…';
    try{
      const data=await api('/api/hzs-news?archive=1'+(hzsRegion.value?'&region='+encodeURIComponent(hzsRegion.value):''));
      if(seq!==hzsSequence)return;
      if(hzsRegion.options.length===1)for(const r of data.regions){
        const option=el('option',r.label);option.value=r.id;hzsRegion.append(option);
      }
      if(!hzsRegion.value)renderNotices(data.items.filter(r=>r.sourceKind==='firewatch_notice'));
      hzsRows=data.items.filter(r=>r.sourceKind!=='firewatch_notice');renderHzsNews();
      showHzsCount();
    }catch{if(seq===hzsSequence)hzsStatus.textContent='Zprávy HZS se nepodařilo obnovit.';}
  }
  hzsRegion?.addEventListener('change',()=>{hzsMonths.clear();hzsRows=[];renderHzsNews();void loadHzsNews();});
  hzsKind?.addEventListener('change',()=>{hzsMonths.clear();renderHzsNews();showHzsCount();});
  document.getElementById('hzsNewsRefresh')?.addEventListener('click',()=>void loadHzsNews());

  async function loadPublic(){
    const seq=++publicLoad;
    const id=new URLSearchParams(location.search).get('story');
    list.textContent='Načítám zveřejněné zprávy…';
    try{
      const data=await api('/api/dispatch-stories'+(id?'?event='+encodeURIComponent(id):'?archive=1'));
      if(seq!==publicLoad)return;
      list.replaceChildren();
      if(id)list.append(link('/?view=dispatchStories','← Všechny zprávy ze zásahů'));
      if(!data.items.length)list.append(el('p',id?'Tato zpráva není dostupná.':'Zatím nebyla zveřejněna žádná zpráva.','hint'));
      const entries=[];
      for(const row of data.items){
        const article=el('article',null,id?'dispatchStoryEntry':'hzsNewsCard');
        const lastAlarm=[...row.published].reverse().find(entry=>levels[entry.alarm_level]);
        article.append(el('h3',row.published[0].title,'hzsNewsTitle'),
          el('p',[row.city_text,levels[row.verified_alarm_level]?(lastAlarm?'Nejvyšší: ':'')+levels[row.verified_alarm_level]:null,
            lastAlarm?'Poslední potvrzený HZS: '+levels[lastAlarm.alarm_level]:null].filter(Boolean).join(' · '),'hint'));
        if(!id){
          const at=Date.parse(row.published_at||row.published.at(-1)?.at);
          if(!Number.isFinite(at))continue;
          const time=el('time',dates(at),'hint');time.dateTime=new Date(at).toISOString();
          const footer=el('div',null,'hzsNewsFooter');
          footer.append(link(storyUrl(row.event_id),'Otevřít zprávu →'));article.append(time,footer);
          entries.push({card:article,at});continue;
        }
        const timeline=el('ol',null,'dispatchTimeline');
        for(const entry of [...row.published].reverse()){
          const item=el('li');
          item.append(el('strong',entry.title),el('p','Zveřejněno '+dates(entry.at),'hint'),el('p',entry.text,'dispatchStoryText'),link(entry.url,'Zdroj textu: '+displaySource(entry.url)+' ↗',true),picture(entry.media));
          timeline.append(item);
        }
        article.append(timeline);list.append(article);
      }
      if(!id)appendMonths(list,entries,editorialMonths);
    }catch{if(seq===publicLoad)list.textContent='Zprávy se nepodařilo načíst. Zkus obnovit stránku.';}
  }
  function field(form,label,tag,value,max){
    const wrap=el('label',label), control=el(tag);
    if(tag==='textarea')control.rows=4;
    control.value=value||'';control.maxLength=max;control.required=true;
    wrap.append(control);form.append(wrap);return control;
  }
  async function loadPkrLeads(seq){
    if(!pkrStatus||!pkrItems)return;
    pkrStatus.textContent='Načítám ověření z krajského portálu…';
    try{
      const data=await api('/api/admin/dispatch-stories/pkr');
      if(!isAdmin||seq!==adminLoad)return;
      const rows=Array.isArray(data.items)?data.items:[];
      pkrItems.replaceChildren(...rows.map(row=>{
        const item=el('li');
        const status={open:'probíhá zásah',closed:'ukončeno',active:'probíhá zásah',completed:'ukončeno'}[row.status]||row.status;
        item.append(el('strong',row.title),el('p',[levels[row.level],status,dates(row.updated_at)].filter(Boolean).join(' · '),'hint'),
          link(row.source_url,'Původní přehled kraje ↗',true));
        return item;
      }));
      pkrStatus.textContent=rows.length?'Ověřeno na portálu kraje. Pokud výjezd v ESP chybí, zůstane tady a nevznikne duplicitní záznam.':'Zatím nemáme uložená ověření z krajského portálu.';
    }catch{if(isAdmin&&seq===adminLoad)pkrStatus.textContent='Ověření z krajského portálu se nepodařilo načíst.';}
  }
  async function loadQueue(message=''){
    if(!isAdmin || !admin.open || panel.hidden)return;
    const seq=++adminLoad;
    status.textContent='Načítám redakční frontu…';
    void loadPkrLeads(seq);
    try{
      const {items}=await api('/api/admin/dispatch-stories?q='+encodeURIComponent(searchTerm));
      if(!isAdmin || seq!==adminLoad)return;
      queue.replaceChildren(...items.map(buildDraft));
      status.textContent=message|| (items.length?'Výsledek dohledání vždy porovnej se zdrojem. Kontrola musí být potvrzena pro každou publikaci.':'Žádné výjezdy pro tento výběr.');
    }catch{if(seq===adminLoad)status.textContent='Redakční frontu se nepodařilo načíst.';}
  }
  function buildDraft(row){
    const card=el('details',null,'dispatchStoryEntry');
    const pending=row.draft && row.revision!==row.approved_revision;
    const state=pending?'Návrh ke kontrole':row.published.length?'Zveřejněno':row.checked_at?'Bez nového návrhu':'Čeká na dohledání';
    card.append(el('summary',[(row.city_text||row.id),dates(row.occurred_at),levels[row.verified_alarm_level],state].filter(Boolean).join(' · ')));
    const root='/api/admin/dispatch-stories/'+encodeURIComponent(row.id);
    const feedback=el('p',null,'hint');feedback.setAttribute('role','status');
    const run=btn('Dohledat informace',async()=>{
      run.disabled=true;feedback.textContent='Hledám ve zpravodajství HZS…';
      try{
        const result=await api(root+'/research',{});
        await loadQueue(result.found?'Návrh je ve frontě. Otevři znovu výjezd a porovnej ho se zdrojem.':
          result.ambiguous?'Našel jsem víc možných článků; žádný nový návrh jsem neuložil.':'Ve zpravodajství HZS teď nemám jednoznačný článek. Můžeš vložit ověřený odkaz ručně.');
      }catch{feedback.textContent='Dohledávání se teď nepodařilo. Zkus to později.';}finally{run.disabled=false;}
    });
    card.append(run,feedback);
    if(row.draft)card.append(link(row.draft.url,'HZS: '+row.draft.headline,true));
    if(row.references_found?.length){
      const refs=el('details');refs.append(el('summary','Další nalezené články (ke kontrole)'));
      const items=el('ul');
      for(const ref of row.references_found){
        const li=el('li');li.append(link(ref.url,ref.source+': '+ref.title,true));items.append(li);
      }
      refs.append(items);card.append(refs);
    }
    if(row.published.length){
      card.append(link(storyUrl(row.id),'Otevřít zveřejněnou zprávu'));
      const publishedList=el('ul',null,'dispatchTimeline');
      for(const entry of [...row.published].reverse()){
        const item=el('li');
        const remove=btn('Odstranit příspěvek',async()=>{
          if(!window.confirm('Odstranit tento příspěvek z veřejné časové osy? Samotný zásah ani potvrzený stupeň se nezmění.'))return;
          remove.disabled=true;
          try{
            await api(root+'/remove-entry',{at:entry.at});
            await loadPublic();await loadQueue('Příspěvek byl odstraněn z webu.');
          }catch{feedback.textContent='Příspěvek se nepodařilo odstranit. Obnov redakci a zkus to znovu.';remove.disabled=false;}
        });
        remove.setAttribute('aria-label','Odstranit příspěvek: '+entry.title);
        item.append(el('strong',entry.title),el('p',dates(entry.at),'hint'),remove);publishedList.append(item);
      }
      card.append(publishedList);
      const hide=btn('Stáhnout celou zprávu z webu',async()=>{
        if(!window.confirm('Stáhnout celou zprávu včetně zveřejněné časové osy?'))return;
        hide.disabled=true;
        try{await api(root+'/withdraw',{});await loadPublic();await loadQueue('Zpráva byla stažena z webu.');}
        catch{feedback.textContent='Stažení se nepodařilo.';hide.disabled=false;}
      });
      card.append(hide);
    }
    const form=el('form',null,'dispatchStoryForm');
    const title=field(form,'Titulek','input',pending?row.draft.title:(row.published[0]?.title||''),120);
    const content=field(form,'Text aktualizace','textarea',pending?row.draft.text:'',1400);
    const source=field(form,'Odkaz na článek HZS nebo veřejný příspěvek na Facebooku','input',pending?row.draft.url:'',700);
    source.type='url';
    const draftMedia=pending?row.draft.media:null;
    const modeLabel=el('label','Obrázek ke zprávě'),mode=el('select');
    for(const [value,title] of [['illustration','Ilustrační grafika FireWatch'],['link','Ilustrace a odkaz na originální fotku'],['photo','Zobrazit fotku HZS se svolením']]){
      const option=el('option',title);option.value=value;mode.append(option);
    }
    mode.value=draftMedia?.mode||'illustration';modeLabel.append(mode);form.append(modeLabel);
    const photoSource=field(form,'Odkaz na původní článek nebo příspěvek s fotkou','input',draftMedia?.source,700);
    const credit=field(form,'Zdroj fotografie / autor','input',draftMedia?.credit,120);
    const image=field(form,'Přímá adresa fotky na webu HZS','input',draftMedia?.image,500);photoSource.type='url';image.type='url';
    const permissionLine=el('label',null,'checkLabel'),permission=el('input');permission.type='checkbox';
    permissionLine.append(permission,document.createTextNode(' Mám svolení nebo licenci k zobrazení snímku na FireWatch.'));
    form.append(permissionLine);
    const preview=el('div',null,'dispatchStoryPreview');form.append(preview);
    function mediaValue(){
      if(mode.value==='illustration')return {mode:'illustration'};
      const m={mode:mode.value,source:photoSource.value,credit:credit.value};
      return mode.value==='photo'?{...m,image:image.value,permission:permission.checked}:m;
    }
    function syncMedia(){
      for(const field of [photoSource,credit]){field.parentElement.hidden=mode.value==='illustration';field.required=!field.parentElement.hidden;}
      image.parentElement.hidden=mode.value!=='photo';image.required=!image.parentElement.hidden;
      permissionLine.hidden=mode.value!=='photo';permission.required=!permissionLine.hidden;
      if(mode.value!=='photo')permission.checked=false;
      const m=mediaValue();
      // Never fetch an unapproved remote photo from the form preview.
      const display=(m.source?.startsWith('https://')&&m.credit)?{...m,mode:'link'}:{mode:'illustration'};
      try{preview.replaceChildren(picture(display));}catch{preview.replaceChildren(picture());}
    }
    for(const field of [mode,photoSource,credit])field.addEventListener('change',syncMedia);
    syncMedia();
    const approval=el('label',null,'checkLabel'), checkbox=el('input');checkbox.type='checkbox';checkbox.required=true;
    approval.append(checkbox,document.createTextNode(' Ověřil/a jsem, že zdroj patří k tomuto zásahu a text je vhodný ke zveřejnění.'));
    const publish=el('button','Zveřejnit na webu','btn primary');publish.type='submit';
    const copy=btn('Zkopírovat text na Facebook',async()=>{
      try{const m=mediaValue(); await navigator.clipboard.writeText([title.value,content.value,source.value?'Zdroj textu: '+displaySource(source.value)+' · '+source.value:'',m.source?'Zdroj fotografie: '+m.credit+' · '+m.source:''].filter(Boolean).join('\n\n'));feedback.textContent='Text je ve schránce. Na Facebook se nic neposlalo.';}
      catch{feedback.textContent='Kopírování se nezdařilo. Text můžeš označit a zkopírovat ručně.';}
    });
    form.append(approval,publish,copy);
    form.addEventListener('submit',async e=>{
      e.preventDefault();publish.disabled=true;
      try{
        await api(root+'/publish',{title:title.value,text:content.value,url:source.value,media:mediaValue(),reviewed:checkbox.checked,revision:pending?row.revision:null});
        await loadPublic();await loadQueue('Aktualizace je zveřejněná na webu; Facebook se neměnil.');
      }catch{feedback.textContent='Publikace neproběhla. Zkontroluj odkaz, délku textu a zda stejná verze už není zveřejněná.';}
      finally{publish.disabled=false;}
    });
    card.append(form);return card;
  }
  search.addEventListener('submit',e=>{e.preventDefault();searchTerm=new FormData(search).get('q').trim();void loadQueue();});
  admin.addEventListener('toggle',()=>{if(admin.open)void loadQueue();});
  window.FireWatchStories={
    open(){
      if(hzsSection)hzsSection.hidden=new URLSearchParams(location.search).has('story');
      if(noticeSection)noticeSection.hidden=Boolean(hzsSection?.hidden);
      void loadPublic();void loadQueue();void loadHzsNews();
    },
    auth(value){const changed=value!==isAdmin;isAdmin=value;admin.hidden=!value;if(changed)renderHzsNews();if(!value){++adminLoad;queue.replaceChildren();status.textContent='';pkrItems?.replaceChildren?.();if(pkrStatus)pkrStatus.textContent='';admin.open=false;}else if(changed)void loadQueue();}
  };
})();
