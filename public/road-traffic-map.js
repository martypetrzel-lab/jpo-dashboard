(() => {
  const toolbar=document.getElementById('mapLayerModes');
  if(!toolbar)return;
  const panel=document.getElementById('mapTrafficPane'),list=document.getElementById('mapTrafficList');
  const status=document.getElementById('mapTrafficStatus'),kind=document.getElementById('mapTrafficType');
  const count=document.getElementById('mapTrafficCount'), more=document.getElementById('mapTrafficMore');
  const types={closure:['Uzavírka','⊘','#de7834'],accident:['Nehoda','!','#e85448'],works:['Práce na silnici','⚒','#d09026'],queue:['Kolona','≋','#a57ade'],weather:['Sjízdnost / počasí','❄','#57bad6'],restriction:['Omezení','•','#d9a667']};
  const date=new Intl.DateTimeFormat('cs-CZ',{timeZone:'Europe/Prague',dateStyle:'short',timeStyle:'short'});
  let active=false, mode='hzs', requested='hzs', initialized=false, map, layer, selected, info, timer, drawTimer, request, apply, visibleLimit=40;
  const get=(id)=>document.getElementById(id);
  const el=(tag,text,className)=>{const a=document.createElement(tag);if(text)a.textContent=text;if(className)a.className=className;return a;};
  const fmt=value=>value&&Number.isFinite(Date.parse(value))?date.format(new Date(value)):'';
  function timeText(it){
    return it.endsAt?'Platí do: '+fmt(it.endsAt):it.publishedAt?'Ohlášeno: '+fmt(it.publishedAt):'Čas není uveden';
  }
  function selectedItems(){
    return (info?.items||[]).filter(it=>!kind.value||it.type===kind.value);
  }
  function showPopup(it,point){
    const box=el('div',null,'fwTrafficPopup');
    box.append(el('strong',types[it.type]?.[0]||'Dopravní omezení'),el('p',it.title),el('small',timeText(it)));
    const link=el('a',it.link?'Detail ve zdroji ↗':'Oficiální dopravní mapa ↗');
    link.href=it.link||'https://dopravniinfo.gov.cz/';link.target='_blank';link.rel='noopener noreferrer';
    box.append(el('br'),link);
    L.popup({keepInView:true,maxWidth:300}).setLatLng(point).setContent(box).openOn(map);
  }
  function focus(it){
    const points=it.geometry.points;
    selected=it.id;
    if(points.length>1)map.fitBounds(points,{padding:[35,35],maxZoom:14});
    else map.setView(points[0],Math.max(map.getZoom(),13));
    showPopup(it,points[0]);renderRows();
  }
  function renderRows(){
    const items=selectedItems(), located=items.filter(it=>it.geometry&&it.geometry.points.some(pt=>map.getBounds().contains(pt)));
    const noPosition=items.filter(it=>!it.geometry), frame=[...located,...noPosition];
    list.replaceChildren();
    count.textContent=frame.length?String(frame.length):'';
    for(const it of frame.slice(0,visibleLimit)){
      const row=el('li',null,'mapIncident');
      const body=el('div',null,'fwTrafficRowBody');
      const caption=it.geometry?el('button',it.title,'mapIncidentTitle'):el('b',it.title,'mapIncidentTitle');
      if(it.geometry){caption.type='button';caption.setAttribute('aria-pressed',String(it.id===selected));caption.onclick=()=>focus(it);}
      body.append(caption,el('small',(types[it.type]?.[0]||'Omezení')+' · '+(it.geometry?timeText(it):'bez spolehlivé polohy')));
      row.append(body);list.append(row);
    }
    const empty=info?.state==='unavailable'?'Zdroj nyní neposílá data.':info?'V tomto pohledu nejsou dopravní značky.':'Načítám dopravní hlášení…';
    if(!frame.length)list.append(el('li',empty,'mapIncidentsEmpty'));
    more.hidden=frame.length<=visibleLimit;
    if(info?.checkedAt)status.textContent=(info.state==='stale'?'Zdroj neodpovídá • poslední data ':'Aktualizováno ')+fmt(info.checkedAt)+(noPosition.length?' · '+noPosition.length+' bez polohy':'');
    else status.textContent=info?.state==='unavailable'?'Zdroj je nedostupný. To neznamená, že je bez omezení.':'Načítám dopravní data…';
  }
  function pointButton(point, text,color,isGroup,click){
    const dot=el('span',text,isGroup?'fwTrafficDot fwTrafficCluster':'fwTrafficDot');
    dot.style.setProperty('--traffic',color);
    return L.marker(point,{icon:L.divIcon({className:'fwTrafficMarker',html:dot,iconSize:[32,32],iconAnchor:[16,16]}),zIndexOffset:300})
      .on('click',click).addTo(layer);
  }
  function draw(){
    if(!active||mode==='hzs')return;
    layer.clearLayers();
    const groups=new Map(), bounds=map.getBounds().pad(.15),zoom=map.getZoom();
    for(const it of selectedItems()){
      if(!it.geometry)continue;
      const points=it.geometry.points,[point]=points;
      const meta=types[it.type]||types.restriction;
      const isLine=it.geometry.shape==='line';
      const visible=isLine?bounds.intersects(L.latLngBounds(points)):bounds.contains(point);
      if(!visible)continue;
      if(isLine&&zoom>=11)L.polyline(points,{color:meta[2],weight:5,opacity:.8}).on('click',e=>showPopup(it,e.latlng)).addTo(layer);
      const screen=map.project(point,zoom);
      const cell=zoom>=14?point.join('|'):Math.floor(screen.x/45)+'|'+Math.floor(screen.y/45);
      if(!groups.has(cell))groups.set(cell,[]);groups.get(cell).push({it,point,meta});
    }
    for(const group of groups.values()){
      const {it,point,meta}=group[0];
      if(group.length===1){pointButton(point,meta[1],meta[2],false,()=>showPopup(it,point));continue;}
      pointButton(point,String(group.length),'#d98235',true,()=>{
        if(zoom<14){map.fitBounds(group.map(g=>g.point),{padding:[35,35],maxZoom:15});return;}
        const box=el('div',null,'fwTrafficPopup');box.append(el('strong',group.length+' hlášení na tomto místě'));
        for(const entry of group.slice(0,20)){
          const trigger=el('button',entry.it.title,'mapIncidentTitle');trigger.type='button';trigger.onclick=()=>showPopup(entry.it,entry.point);box.append(trigger);
        }
        L.popup({maxWidth:300,keepInView:true}).setLatLng(point).setContent(box).openOn(map);
      });
    }
    renderRows();
  }
  function deferredDraw(){clearTimeout(drawTimer);drawTimer=setTimeout(draw,120);}
  function setMode(value){
    const was=mode;
    mode=value;
    toolbar.querySelectorAll('button[data-map-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mapMode===mode)));
    panel.hidden=mode==='hzs';
    get('mapTrafficTypeWrap').hidden=mode==='hzs';
    apply(mode);
    if(was!==value){visibleLimit=40;selected=null;map.closePopup();}
    if(mode==='hzs'){if(map.hasLayer(layer))map.removeLayer(layer);return;}
    if(!map.hasLayer(layer))layer.addTo(map);
    draw();
  }
  async function fetchState(first=false){
    if(!active||request||(!first&&mode==='hzs'))return;
    request=new AbortController();
    const controller=request;
    try{
      const payload=await (await fetch('/api/map/traffic',{cache:'no-store',signal:controller.signal})).json();
      if(!active||controller.signal.aborted)return;
      if(!payload.enabled){toolbar.hidden=true;setMode('hzs');return;}
      if(!Array.isArray(payload.items))throw Error('invalid traffic data');
      info=payload;toolbar.hidden=false;
      if(first)setMode(requested);else draw();
    }catch{if(active&&!controller.signal.aborted&&mode!=='hzs'){info={state:'unavailable',items:[]};draw();}}
    finally{if(request===controller)request=null;}
  }
  toolbar.addEventListener('click',e=>{
    const button=e.target.closest('button[data-map-mode]');
    if(!button||!active)return;
    requested=button.dataset.mapMode;setMode(requested);
    if(mode!=='hzs')void fetchState();
  });
  kind.addEventListener('change',()=>{visibleLimit=40;draw();});
  more.addEventListener('click',()=>{visibleLimit+=40;renderRows();});
  window.FireWatchRoadMap={
    start(leaflet,onChange) {
      map=leaflet;apply=onChange;active=true;
      if(!initialized){layer=L.layerGroup();map.on('moveend zoomend',deferredDraw);initialized=true;}
      clearInterval(timer);timer=setInterval(()=>void fetchState(),60000);
      if(!toolbar.hidden)setMode(requested);
      void fetchState(true);
    },
    stop(){active=false;request?.abort();request=null;clearInterval(timer);clearTimeout(drawTimer);if(map?.hasLayer(layer))map.removeLayer(layer);},
    focusHzs(){requested='hzs';if(active)setMode('hzs');},
    mode(){return mode;},
    fit(){
      const items=selectedItems(),points=items.flatMap(it=>it.geometry?.points||[]);
      if(points.length)map.fitBounds(points,{padding:[32,32],maxZoom:12});
      else map.setView([49.8,15.3],7);
    }
  };
})();
