const ms = value => value == null ? NaN : Date.parse(value);
const iso = value => Number.isFinite(ms(value)) ? new Date(value).toISOString() : null;
const closedLabel = value => /ukon[cč]|completed|closed/i.test(String(value || ''));
const syntheticClose = row => /stale|estimated_close|close_update/.test(String(row.duration_source || ''));

// Historical evidence only. Never substitute pub_date, source end_time_iso or
// migration time for a missing first observation / observed state transition.
export function historicalObservation(row, now = Date.now()) {
  if (row.duration_source === 'manual' || row.manual_status_override || row.source_kind==='manual') return {registeredAt:null,firstOpen:null,closedAt:null,seconds:null,observer:null,reason:'manual_preserved'};
  const starts=[];
  if (row.esp_first_observed_open===true && iso(row.esp_first_observed_at))
    starts.push({at:iso(row.esp_first_observed_at),observer:'esp'});
  if (row.first_seen_was_open===true && !closedLabel(row.first_seen_status) && iso(row.first_seen_at))
    starts.push({at:iso(row.first_seen_at),observer:'server'});
  starts.sort((a,b)=>ms(a.at)-ms(b.at));
  const first=starts.find(x=>ms(x.at)<=now);
  if (!first) {
    const initiallyClosed=row.esp_first_observed_open===false || (row.first_seen_was_open===false && closedLabel(row.first_seen_status));
    return {registeredAt:null,firstOpen:initiallyClosed?false:null,closedAt:null,seconds:null,observer:null,
      reason:initiallyClosed?'first_seen_closed':'missing_initial_state'};
  }
  const endings=[row.esp_closed_observed_at,row.first_closed_audit];
  if (row.is_closed===true && row.normalized_status==='completed' && !syntheticClose(row) && !row.manual_status_override)
    endings.push(row.status_changed_at);
  const closed= endings.map(iso).filter(x=>x && ms(x)>=ms(first.at) && ms(x)<=now).sort()[0] || null;
  return {registeredAt:first.at,firstOpen:true,closedAt:closed,
    seconds:closed?Math.floor((ms(closed)-ms(first.at))/1000):null,observer:first.observer,
    reason:closed?(row.is_closed?'measured':'reopened'):row.is_closed?'missing_closed_observation':'live'};
}

// A first closure is historical evidence, not the end of a reopened incident.
export function hasInterruptedObservation(row) {
  return row.observation_reason==='reopened' || (!row.is_closed && row.closed_observed_at!=null);
}

export function registrationSeconds(row, now = Date.now()) {
  if(row.source && row.source !== 'stredocesky')return null;
  if(row.closure_inferred || hasInterruptedObservation(row))return null;
  if (Number(row.observation_model_version)!==1 || row.registration_was_open!==true || !Number.isFinite(ms(row.registered_at))) return null;
  if (row.closed_observed_at) {
    const seconds=Math.floor((ms(row.closed_observed_at)-ms(row.registered_at))/1000);
    return Number.isSafeInteger(seconds)&&seconds>=0?seconds:null;
  }
  if (row.is_closed) return null;
  const seconds=Math.floor((now-ms(row.registered_at))/1000);
  return Number.isSafeInteger(seconds)&&seconds>=0?seconds:null;
}
