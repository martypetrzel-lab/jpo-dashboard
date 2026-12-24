import {isStaleEspActivity,projectStaleEspActivity} from './stale-activity.js';
import {hasInterruptedObservation,registrationSeconds} from './observation-model.js';
// RSS and RSS2JSON pubDate represent a source timestamp, never an implicit Prague wall time.
export function normalizeFeedTimestamp(value) {
  const raw=String(value || '').trim();if(!raw)return null;
  const bare=raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
  const input=bare ? bare[1]+'T'+bare[2]+':'+(bare[3] || '00')+'Z' : raw;
  const date=new Date(input);if(!Number.isFinite(date.getTime()))return null;
  if(bare && date.toISOString().slice(0,10)!==bare[1])return null;
  return date.toISOString();
}
export function hasTrustedStart(event={}) {
  if(!event.start_time_iso || event.start_time_source==='legacy_manual_unverified')return false;
  return ['rss_description','explicit','manual','esp'].includes(event.start_time_source) || event.source_kind==='manual' || event.status_source==='manual' || event.duration_source==='manual' || event.source_kind!=='rss';
}
export const MAX_EVENT_DURATION_MINUTES=4320;
const EXACT_DURATION_SOURCES=new Set(['rss_start_and_end','manual_start_rss_end','trusted_start_rss_end','rss_end_time','esp_duration','explicit','manual']);
const ESTIMATED_DURATION_SOURCES=new Set(['first_seen_open_estimate','first_seen_to_rss_end_estimate','first_seen_to_closed_observed_estimate']);
function positiveMinutes(from,to) {
  const start=Date.parse(from || ''),end=Date.parse(to || '');
  if(!Number.isFinite(start)||!Number.isFinite(end))return null;
  const value=Math.floor((end-start)/60000);
  return value>0&&value<=MAX_EVENT_DURATION_MINUTES?value:null;
}
function observedMinutes(from,to) {
  const start=Date.parse(from || ''),end=Date.parse(to || '');
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return null;
  const value=Math.ceil((end-start)/60000);
  return value>0&&value<=MAX_EVENT_DURATION_MINUTES?value:null;
}
export function espObservedSeconds(event={},now=Date.now()) {
  if(event.activity_stale || isStaleEspActivity(event,now))return null;
  if(event.source && event.source !== 'stredocesky' && !(event.source==='pardubicky' && event.source_kind==='esp'))return null;
  if (!event.esp_observed_at || event.duration_source==='manual' || event.esp_first_observed_open!==true) return null;
  if (event.is_closed) {
    const seconds=Number(event.esp_duration_seconds);
    return event.esp_duration_seconds!=null && Number.isSafeInteger(seconds) && seconds>=0 ? seconds : null;
  }
  const first=Date.parse(event.esp_first_observed_at || '');
  return Number.isFinite(first) && first<=now ? Math.floor((now-first)/1000) : null;
}
export function durationForEvent(event={},now=Date.now()) {
  if(event.activity_stale || isStaleEspActivity(event,now))return null;
  if(event.source==='pardubicky') { const seconds=espObservedSeconds(event,now);return seconds==null?null:Math.floor(seconds/60); }
  if(event.source && event.source !== 'stredocesky')return null;
  if(event.closure_inferred || event.reconciliation_error==='esp_rss_missing')return null;
  if(Number(event.observation_model_version)===1 && event.duration_source!=='manual' && !event.manual_status_override && event.source_kind!=='manual') {
    const seconds=registrationSeconds(event,now);
    return seconds==null?null:Math.floor(seconds/60);
  }

  if(event.esp_observed_at && event.duration_source!=='manual') {
    const seconds=espObservedSeconds(event,now);
    return seconds==null?null:Math.floor(seconds/60);
  }

  // A verified start takes precedence over old first-seen estimate metadata.
  if (!event.is_closed && hasTrustedStart(event) && event.duration_source !== 'manual') {
    return positiveMinutes(event.start_time_iso, new Date(now).toISOString());
  }
  const source=observedDurationSource(event);
  const estimated=event.duration_is_estimate===true || event.duration_is_estimate==='true' || source!==event.duration_source;
  if(estimated && ESTIMATED_DURATION_SOURCES.has(source)) {
    if(event.first_seen_was_open!==true && event.first_seen_was_open!=='true')return null;
    if(source==='first_seen_open_estimate' && !event.is_closed)return positiveMinutes(event.first_seen_at,new Date(now).toISOString());
    if(source==='first_seen_to_rss_end_estimate' && event.is_closed)return positiveMinutes(event.first_seen_at,event.end_time_iso);
    if(source==='first_seen_to_closed_observed_estimate' && event.is_closed)return observedMinutes(event.first_seen_at,event.status_changed_at);
    return null;
  }
  if(!EXACT_DURATION_SOURCES.has(source))return null;
  if(event.source_kind==='rss' && !hasTrustedStart(event) && !['esp_duration','explicit','manual'].includes(source))return null;
  const value=Number(event.duration_min);
  return event.duration_min!=null&&Number.isFinite(value)&&value>0&&value<=MAX_EVENT_DURATION_MINUTES?value:null;
}
function observedDurationSource(event={}) {
  if(event.duration_source && !(event.is_closed && event.duration_source==='first_seen_open_estimate'))return event.duration_source;
  if(event.first_seen_was_open!==true)return null;
  if(!event.is_closed)return hasTrustedStart(event)?null:'first_seen_open_estimate';
  if(['rss_description','source_reconciliation','explicit','manual','esp'].includes(event.end_time_source)
    && positiveMinutes(event.first_seen_at,event.end_time_iso)!=null)return 'first_seen_to_rss_end_estimate';
  if(event.normalized_status==='completed' && observedMinutes(event.first_seen_at,event.status_changed_at)!=null)
    return 'first_seen_to_closed_observed_estimate';
  return null;
}
export function annotateEventTime(event={},now=Date.now()) {
  if(event.activity_stale || isStaleEspActivity(event,now))return {...projectStaleEspActivity(event,now),duration_enabled:false,duration_seconds:null,duration_min:null,duration_source:null,duration_is_estimate:false,start_time_trusted:hasTrustedStart(event),time_label:"Poslední aktualizace zdroje"};
  if(event.source==='pardubicky' && event.source_kind==='esp') {
    const seconds=espObservedSeconds(event,now);
    return {...event,duration_enabled:true,duration_seconds:seconds,duration_min:seconds==null?null:Math.floor(seconds/60),
      duration_source:seconds==null?null:'esp_observed_estimate',duration_is_estimate:seconds!=null,
      start_time_trusted:hasTrustedStart(event),time_label:'Poslední aktualizace zdroje'};
  }
  if(event.source && event.source !== 'stredocesky') return {...event,duration_enabled:false,duration_seconds:null,duration_min:null,esp_duration_seconds:null,duration_source:null,duration_is_estimate:false,start_time_trusted:hasTrustedStart(event),time_label:'Poslední aktualizace zdroje'};
  if(event.closure_inferred || event.reconciliation_error==='esp_rss_missing') return {...event,duration_seconds:null,duration_min:null,duration_source:null,duration_is_estimate:false,
    start_time_trusted:hasTrustedStart(event),time_label:'Poslední aktualizace zdroje'};
  if(Number(event.observation_model_version)===1 && event.duration_source!=='manual' && !event.manual_status_override && event.source_kind!=='manual') {
    const seconds=registrationSeconds(event,now);
    const interrupted=hasInterruptedObservation(event);
    return {...event,closed_observed_at:interrupted?null:event.closed_observed_at,
      observation_reason:interrupted?'reopened':event.observation_reason,
      duration_seconds:seconds,duration_min:seconds==null?null:Math.floor(seconds/60),
      duration_source:seconds==null?null:'registered_to_closed_observation',duration_is_estimate:seconds!=null,
      start_time_trusted:hasTrustedStart(event),time_label:'Poslední aktualizace zdroje'};
  }

  if(event.esp_observed_at && event.duration_source!=='manual') {
    const seconds=espObservedSeconds(event,now);
    return {...event,duration_seconds:seconds,duration_min:seconds==null?null:Math.floor(seconds/60),
      duration_source:seconds==null?null:'esp_observed_estimate',duration_is_estimate:seconds!=null,
      start_time_trusted:hasTrustedStart(event),time_label:'Poslední aktualizace zdroje'};
  }

  const trusted=hasTrustedStart(event);
  const source=event.source_kind==='rss' || event.source_updated_at;
  const normalized={...event,source_updated_at:event.source_updated_at || (source ? event.pub_date : null),start_time_iso:trusted ? event.start_time_iso : null,start_time_trusted:trusted,time_label:source ? 'Poslední aktualizace zdroje' : 'Čas události'};
  const resolvedSource=observedDurationSource(normalized);
  normalized.duration_source=resolvedSource;
  normalized.duration_is_estimate=resolvedSource!==event.duration_source ? !!resolvedSource : !!event.duration_is_estimate;
  const duration=durationForEvent(normalized,now);
  const liveTrusted = !event.is_closed && trusted && event.duration_source !== 'manual';
  // Keep live estimate metadata even during its first minute so the browser
  // can advance its clock without needing another successful source import.
  const liveEstimate = !event.is_closed && resolvedSource === 'first_seen_open_estimate' && event.first_seen_was_open === true && !liveTrusted;
  return {...normalized,duration_min:duration,duration_source:liveTrusted?'trusted_start_live':duration!=null||liveEstimate?resolvedSource:null,duration_is_estimate:liveTrusted?false:(duration!=null||liveEstimate)&&!!normalized.duration_is_estimate};
}
export function diagnoseTimes(event={},incoming=null) {
  const original=event.pub_date;const raw=String(original || '');
  const format=/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(raw)?'without_zone':/Z$/i.test(raw)?'iso_utc':/[+-]\d{4}|GMT|UTC/i.test(raw)?'explicit_zone':'unknown';
  const proposed=incoming ? normalizeFeedTimestamp(incoming.pubDate || incoming.pub_date) : format==='explicit_zone' ? normalizeFeedTimestamp(original) : null;
  return {id:event.id,original,format,assumed_zone:incoming ? 'UTC (fresh RSS/RSS2JSON)' : format==='explicit_zone'?'explicit':'ambiguous',proposed,reason:incoming?'authoritative fresh source; original preserved before update':format==='explicit_zone'?'unambiguous normalization':'no source evidence; skip',protected_start:hasTrustedStart(event),preserved_original_values:event.time_original_values || null,time_model_version:event.time_model_version || 0,dry_run:true};
}
