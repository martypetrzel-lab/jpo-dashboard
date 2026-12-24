/* Shared, DOM-free rules used by the dashboard and tested in Node. */
(function (scope) {
  function pardubickyOnScene(event) {
    return event?.source==='pardubicky' && !stateUnconfirmed(event) && !event.is_closed && !event.manual_status_override
      && /^sap\s+na\s+m[ií]st[eě]$/i.test(String(event.source_status || event.status_text || '').trim());
  }
  function cleanDistrict(value) {
    if (typeof value !== 'string') return '';
    const district=value.trim().replace(/^okres[ ]+/iu, '').replace(/[ ]+/g,' ');
    return district.length<=80 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .’'–-]*$/u.test(district) ? district : '';
  }
  function districtKey(value) {
    return cleanDistrict(value).normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('cs-CZ').replace(/[ –-]+/g,' ');
  }
  function coordinate(value) {
    if (value == null || String(value).trim() === '') return null;
    const number = Number(String(value).replace(',', '.'));
    return Number.isFinite(number) ? number : null;
  }
  function hasCoords(event) {
    const lat = coordinate(event?.lat), lon = coordinate(event?.lon);
    return event?.geo_reliable !== false && lat !== null && lon !== null && lat >= 48.5 && lat <= 51.1 && lon >= 12 && lon <= 18.9;
  }
  function mapLocationKind(event) {
    if(!hasCoords(event))return 'missing';
    if(event.geo_source==='cuzk_ruian_reference'&&['municipality','district'].includes(event.geo_precision))return 'approximate';
    const words=[event.title,event.subtype,event.event_type].filter(Boolean).join(' ').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
    if(/transport pacienta|prevoz pacienta|pomoc pacientovi|pokus o sebevrazd|sebevrazd/.test(words))return 'withheld';
    return event.geo_precision==='exact'||(event.geo_precision==='manual'&&event.geo_verified===true)?'exact':'approximate';
  }
  function groupMapEvents(items) {
    const groups=new Map();
    for(const event of normalizeEvents(items)) {if(!hasCoords(event))continue;const key=event.lat+'|'+event.lon;const group=groups.get(key)||[];group.push(event);groups.set(key,group);}
    return [...groups.values()];
  }
  function normalizeEvents(items) {
    const rows = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || item.id == null || !String(item.id).trim()) continue;
      rows.set(String(item.id), {...item, lat:coordinate(item.lat ?? item.latitude), lon:coordinate(item.lon ?? item.lng ?? item.longitude)});
    }
    return [...rows.values()];
  }
  function eventsForRegion(items, region) {
    return normalizeEvents(items).filter(row => {
      if (row.source === region) return true;
      if (row.source !== 'manual') return false;
      const label = String(row.event_region || row.region || '').toLocaleLowerCase('cs-CZ');
      const aliases = { stredocesky: ['středočeský kraj'], praha: ['praha', 'hlavní město praha'], pardubicky: ['pardubický kraj'] };
      return aliases[region]?.includes(label) ?? false;
    });
  }
  function stateUnconfirmed(event) {
    return !!event && !event.manual_status_override &&
      (event.activity_stale === true || event.reconciliation_error === 'esp_rss_missing' ||
       event.reconciliation_error === 'regional_snapshot_missing' ||
       event.normalized_status === 'unknown');
  }
  function isActive(event) {return !!event && !event.is_closed && !stateUnconfirmed(event);}
  function sortEvents(items, order = 'active') {
    const time = row => {const t = Date.parse(row.start_time_iso || row.pub_date || '');return Number.isFinite(t) ? t : 0;};
    return [...items].sort((a,b) => (order === 'active' ? Number(isActive(b))-Number(isActive(a)) : 0) || (order === 'oldest' ? time(a)-time(b) : time(b)-time(a)) || String(a.id).localeCompare(String(b.id)));
  }
  function registrationSeconds(event,now=Date.now()) {
    if(event?.duration_enabled===false || (event?.source && event.source!=='stredocesky'))return null;
    if(event?.closure_inferred || stateUnconfirmed(event))return null;
    if(Number(event?.observation_model_version)!==1 || event.duration_source==='manual' || event.manual_status_override || event.source_kind==='manual')return null;
    if(event.registration_was_open!==true || event.observation_reason==='reopened' || (!event.is_closed && event.closed_observed_at!=null))return null;
    const first=Date.parse(event.registered_at||'');
    const end=event.closed_observed_at?Date.parse(event.closed_observed_at):(event.is_closed?NaN:now);
    const seconds=Math.floor((end-first)/1000);
    return Number.isSafeInteger(seconds)&&seconds>=0?seconds:null;
  }
  function pardubickySeconds(event,now) {
    if(stateUnconfirmed(event) || event?.duration_enabled===false)return null;
    if(event.source_kind!=='esp' || event.esp_first_observed_open!==true || !event.esp_observed_at) return null;
    if(event.is_closed) return event.esp_duration_seconds==null ? null : Number(event.esp_duration_seconds);
    const first=Date.parse(event.esp_first_observed_at || '');
    return Number.isFinite(first) && first<=now ? Math.floor((now-first)/1000) : null;
  }
  function duration(event, now = Date.now()) {
    if(event?.activity_stale)return null;
    if(event?.source==='pardubicky'){const seconds=pardubickySeconds(event,now);return seconds==null?null:Math.floor(seconds/60);}
    if(event?.duration_enabled===false || (event?.source && event.source!=='stredocesky'))return null;
    if (!event || event.closure_inferred) return null;
    if(Number(event.observation_model_version)===1 && event.duration_source!=='manual' && !event.manual_status_override && event.source_kind!=='manual') {
      const seconds=registrationSeconds(event,now);
      return seconds==null?null:Math.floor(seconds/60);
    }

    if (event.esp_observed_at && event.duration_source !== 'manual') {
      if (event.esp_first_observed_open !== true) return null;
      const first=Date.parse(event.esp_first_observed_at || '');
      const seconds=event.is_closed ? (event.esp_duration_seconds==null?null:Number(event.esp_duration_seconds))
        : Number.isFinite(first)&&first<=now?Math.floor((now-first)/1000):null;
      return seconds!=null && Number.isFinite(seconds) && seconds>=0?Math.floor(seconds/60):null;
    }

    const trustedStart = event.start_time_trusted === true || (event.start_time_trusted !== false && event.start_time_source !== 'legacy_manual_unverified' && ['rss_description','explicit','manual','esp'].includes(event.start_time_source));
    if (!event.is_closed && trustedStart && event.duration_source !== 'manual') {
      const start=Date.parse(event.start_time_iso||''),minutes=Math.floor((now-start)/60000);
      return Number.isFinite(minutes)&&minutes>0&&minutes<=4320?minutes:null;
    }
    const estimated=event.duration_is_estimate===true || event.duration_is_estimate==='true';
    if(estimated){
      if(event.first_seen_was_open!==true && event.first_seen_was_open!=='true')return null;
      if(event.duration_source==='first_seen_open_estimate'&&!event.is_closed){const start=Date.parse(event.first_seen_at||'');if(!Number.isFinite(start)||start>=now)return null;const minutes=Math.floor((now-start)/60000);return minutes>0&&minutes<=4320?minutes:null;}
      if(event.duration_source==='first_seen_to_rss_end_estimate'&&event.is_closed){const start=Date.parse(event.first_seen_at||''),end=Date.parse(event.end_time_iso||'');if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return null;const minutes=Math.floor((end-start)/60000);return minutes>0&&minutes<=4320?minutes:null;}
      if(event.duration_source==='first_seen_to_closed_observed_estimate'&&event.is_closed){const start=Date.parse(event.first_seen_at||''),end=Date.parse(event.status_changed_at||'');if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return null;const minutes=Math.ceil((end-start)/60000);return minutes>0&&minutes<=4320?minutes:null;}
      return null;
    }
    if(event.start_time_trusted===false && !["esp_duration","explicit","manual"].includes(event.duration_source))return null;
    if(event.source_kind==='rss' && !['rss_description','explicit','manual','esp'].includes(event.start_time_source) && event.status_source!=='manual' && event.duration_source!=='manual')return null;
    if (event.is_closed) {
      if (!['rss_start_and_end','manual_start_rss_end','trusted_start_rss_end','rss_end_time','esp_duration','explicit','manual'].includes(event.duration_source)) return null;
      const n = Number(event.duration_min);
      return event.duration_min != null && Number.isFinite(n) && n > 0 && n <= 4320 ? n : null;
    }
    const start = Date.parse(event.start_time_iso || (event.source_kind==='rss' ? '' : event.pub_date) || '');
    if (!Number.isFinite(start) || start > now) return null;
    const minutes=Math.floor((now-start)/60000);return minutes>0 && minutes<=4320 ? minutes : null;
  }
  function durationInfo(event,now=Date.now()){
    if(event?.activity_stale)return {minutes:null,estimate:false,tooltip:'Poslední aktivní stav nebyl déle než 72 hodin ověřen. Ukončení ani délku nelze doložit.'};
    if(event?.source==='pardubicky') {
      const seconds=pardubickySeconds(event,now);
      return {minutes:seconds==null?null:Math.floor(seconds/60),estimate:seconds!=null,
        tooltip:seconds==null?'Chybí pozorování zásahu v aktivním stavu.':'Odhad od prvního potvrzeného aktivního stavu v detailu HZS. Nejde o oficiální délku zásahu.'};
    }
    if(stateUnconfirmed(event))return {minutes:null,estimate:false,tooltip:'Zásah už není ve zveřejněném RSS. Ukončení ani délka nejsou potvrzené.'};
    if(event?.duration_enabled===false || (event?.source && event.source!=='stredocesky'))return {minutes:null,estimate:false,tooltip:'Délku zásahu sledujeme pouze pro Středočeský kraj.'};
    if(event?.closure_inferred)return {minutes:null,estimate:false,tooltip:'Pravděpodobně ukončeno: starý záznam bez potvrzené aktivity. Skutečný čas ukončení a délku nelze doložit.'};
    let minutes=duration(event,now);
    const firstSeen=Date.parse(event?.first_seen_at||'');
    const firstMinute=minutes==null && event?.duration_source==='first_seen_open_estimate' && !event.is_closed
      && (event.first_seen_was_open===true||event.first_seen_was_open==='true')
      && Number.isFinite(firstSeen) && now>=firstSeen && now-firstSeen<60000;
    if(firstMinute)minutes=0;
    const estimate=(minutes!=null)&&(event?.duration_is_estimate===true||event?.duration_is_estimate==='true');
    if(Number(event?.observation_model_version)===1 && event.duration_source!=='manual' && !event.manual_status_override && event.source_kind!=='manual') {
      const interrupted=event.observation_reason==='reopened' || (!event.is_closed && event.closed_observed_at!=null);
      const tooltip=interrupted ? 'Zásah byl znovu otevřen. Celkovou délku nelze spolehlivě určit.'
        : minutes==null ? 'Délku nelze doložit: chybí první neukončená registrace nebo zaznamenané ukončení.'
        : 'Výpočet od první registrace do prvního zjištěného ukončení, u aktivní události do současnosti. Zdroj může mít zpoždění.';
      return {minutes,estimate:minutes!=null,tooltip};
    }
    return {minutes,estimate,tooltip:minutes==null?'Délku nelze určit – zdroj neposkytuje čas zahájení.':event?.esp_observed_at?'Doba od prvního zachycení ESP do detekce ukončení, případně do současnosti. Zpoždění RSS a výpadky mohou měření ovlivnit.':event?.duration_source==='first_seen_to_closed_observed_estimate'?'Orientační doba od prvního zachycení do okamžiku, kdy FireWatch poprvé zaznamenal stav ukončená. Skutečný začátek ani konec zdroj neposkytuje.':estimate?'Orientační doba od prvního zachycení události FireWatch. Skutečný začátek zásahu zdroj neposkytuje.':'Délka ze skutečného nebo ručně ověřeného začátku a konce zásahu.'};
  }
  function durationText(event,now=Date.now()){
    if(event?.source==='pardubicky'){
      const sec=pardubickySeconds(event,now);
      if(sec==null || !Number.isFinite(sec))return '—';
      return '≈ '+[Math.floor(sec/3600),String(Math.floor(sec/60)%60).padStart(2,'0'),String(sec%60).padStart(2,'0')].join(':');
    }
    const info=durationInfo(event,now);if(info.minutes==null)return '—';
    if(Number(event?.observation_model_version)===1 && event.duration_source!=='manual' && !event.manual_status_override && event.source_kind!=='manual') {
      const seconds=registrationSeconds(event,now);
      return '≈ '+String(Math.floor(seconds/3600)).padStart(2,'0')+':'+String(Math.floor(seconds/60)%60).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
    }

    if(event?.esp_observed_at && event.duration_source!=='manual') {
      const first=Date.parse(event.esp_first_observed_at || '');
      const seconds=event.is_closed?Number(event.esp_duration_seconds):Math.floor((now-first)/1000);
      return '≈ '+Math.floor(seconds/3600)+':'+String(Math.floor(seconds/60)%60).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
    }

    if(info.minutes===0&&info.estimate)return '≈ < 1 min';
    const h=Math.floor(info.minutes/60),m=Math.round(info.minutes%60),value=h>0?h+' h '+m+' min':m+' min';
    return (info.estimate?'≈ ':'')+value;
  }
  function safeLink(value) {
    try {const url = new URL(value);return ['http:','https:'].includes(url.protocol) ? url.href : '';} catch {return '';}
  }
  function reconnectDelay(attempt, closeCode) {
    if (attempt >= 6 || [1008,4001,4003].includes(closeCode)) return null;
    return Math.min(30000,1800 * 2 ** attempt);
  }
  function calendarDayOffset(day, offset) {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(offset)) return '';
    const utc = new Date(day + 'T12:00:00Z');
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== day) return '';
    utc.setUTCDate(utc.getUTCDate() + offset);
    const result = Number.isFinite(utc.getTime()) ? utc.toISOString().slice(0, 10) : '';
    return /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(result) ? result : '';
  }
  function pragueInput(value) {
    if(!value)return '';const date=new Date(value);if(!Number.isFinite(date.getTime()))return '';
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
    return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second;
  }
  function pragueIso(value) {
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value||''))return null;
    const normalized=value.length===16?value+':00':value;
    const wall=Date.parse(normalized+'Z');if(!Number.isFinite(wall))return null;
    for(const offset of [120,60]){const date=new Date(wall-offset*60000);if(pragueInput(date.toISOString())===normalized)return date.toISOString();}
    return null;
  }
  scope.FireWatchData = Object.freeze({cleanDistrict,districtKey,coordinate,hasCoords,mapLocationKind,groupMapEvents,normalizeEvents,eventsForRegion,stateUnconfirmed,isActive,pardubickyOnScene,sortEvents,registrationSeconds,duration,durationInfo,durationText,safeLink,reconnectDelay,calendarDayOffset,pragueInput,pragueIso});
})(globalThis);
