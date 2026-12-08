(() => {
  const panel=document.getElementById('dispatchStoriesCard');
  if(!panel)return;
  const list=document.getElementById('dispatchStoriesList');
  const admin=document.getElementById('dispatchStoryAdmin');
  const queue=document.getElementById('dispatchStoryQueue');
  const search=document.getElementById('dispatchStorySearch');
  const status=document.getElementById('dispatchStoryStatus');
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
  const levels={2:'II. stupeň',3:'III. stupeň',4:'zvláštní stupeň'};
  async function api(url,body){
    const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    if(!r.ok)throw new Error(String(r.status));
    return r.json();
  }
  async function loadPublic(){
    const seq=++publicLoad;
    const id=new URLSearchParams(location.search).get('story');
    list.textContent='Načítám zveřejněné zprávy…';
    try{
      const data=await api('/api/dispatch-stories'+(id?'?event='+encodeURIComponent(id):''));
      if(seq!==publicLoad)return;
      list.replaceChildren();
      if(id)list.append(link('/?view=dispatchStories','← Všechny zprávy ze zásahů'));
      if(!data.items.length)list.append(el('p',id?'Tato zpráva není dostupná.':'Zatím nebyla zveřejněna žádná zpráva.','hint'));
      for(const row of data.items){
        const article=el('article',null,'dispatchStoryEntry');
        article.append(el('h3',row.published[0].title),
          el('p',[row.city_text,levels[row.verified_alarm_level]].filter(Boolean).join(' · '),'hint'));
        if(!id)article.append(link(storyUrl(row.event_id),'Odkaz na zprávu'));
        const timeline=el('ol',null,'dispatchTimeline');
        for(const entry of [...row.published].reverse()){
          const item=el('li');
          item.append(el('strong',entry.title),el('p','Zveřejněno '+dates(entry.at),'hint'),el('p',entry.text,'dispatchStoryText'),link(entry.url,'Původní zdroj ↗',true));
          timeline.append(item);
        }
        article.append(timeline);list.append(article);
      }
    }catch{if(seq===publicLoad)list.textContent='Zprávy se nepodařilo načíst. Zkus obnovit stránku.';}
  }
  function field(form,label,tag,value,max){
    const wrap=el('label',label), control=el(tag);
    if(tag==='textarea')control.rows=4;
    control.value=value||'';control.maxLength=max;control.required=true;
    wrap.append(control);form.append(wrap);return control;
  }
  async function loadQueue(message=''){
    if(!isAdmin || !admin.open || panel.hidden)return;
    const seq=++adminLoad;
    status.textContent='Načítám redakční frontu…';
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
    if(row.published.length){
      card.append(link(storyUrl(row.id),'Otevřít zveřejněnou zprávu'));
      const hide=btn('Stáhnout z webu',async()=>{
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
    const approval=el('label',null,'checkLabel'), checkbox=el('input');checkbox.type='checkbox';checkbox.required=true;
    approval.append(checkbox,document.createTextNode(' Ověřil/a jsem, že zdroj patří k tomuto zásahu a text je vhodný ke zveřejnění.'));
    const publish=el('button','Zveřejnit na webu','btn primary');publish.type='submit';
    const copy=btn('Zkopírovat text na Facebook',async()=>{
      try{await navigator.clipboard.writeText([title.value,content.value,source.value].filter(Boolean).join('\n\n'));feedback.textContent='Text je ve schránce. Na Facebook se nic neposlalo.';}
      catch{feedback.textContent='Kopírování se nezdařilo. Text můžeš označit a zkopírovat ručně.';}
    });
    form.append(approval,publish,copy);
    form.addEventListener('submit',async e=>{
      e.preventDefault();publish.disabled=true;
      try{
        await api(root+'/publish',{title:title.value,text:content.value,url:source.value,reviewed:checkbox.checked,revision:pending?row.revision:null});
        await loadPublic();await loadQueue('Aktualizace je zveřejněná na webu; Facebook se neměnil.');
      }catch{feedback.textContent='Publikace neproběhla. Zkontroluj odkaz, délku textu a zda stejná verze už není zveřejněná.';}
      finally{publish.disabled=false;}
    });
    card.append(form);return card;
  }
  search.addEventListener('submit',e=>{e.preventDefault();searchTerm=new FormData(search).get('q').trim();void loadQueue();});
  admin.addEventListener('toggle',()=>{if(admin.open)void loadQueue();});
  window.FireWatchStories={
    open(){void loadPublic();void loadQueue();},
    auth(value){const changed=value!==isAdmin;isAdmin=value;admin.hidden=!value;if(!value){++adminLoad;queue.replaceChildren();status.textContent='';admin.open=false;}else if(changed)void loadQueue();}
  };
})();
