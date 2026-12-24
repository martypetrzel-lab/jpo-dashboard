// Read-only presentation policy for ESP observations. Never mutate the last
// confirmed source state or create a synthetic closure/end time. A fresh
// observation automatically restores the original active state.
export const STALE_ESP_HOURS = 72;
export const staleEspSql = `(is_closed IS FALSE AND source_kind IS NOT DISTINCT FROM 'esp'
  AND manual_status_override IS NULL AND status_source IS DISTINCT FROM 'manual'
  AND COALESCE(esp_observed_at,first_seen_at,created_at) < NOW()-INTERVAL '${STALE_ESP_HOURS} hours')`;
export function isStaleEspActivity(row={},now=Date.now()) {
  if(row.is_closed !== false || row.source_kind!=='esp' || row.manual_status_override || row.status_source==='manual')return false;
  const reference=new Date(row.esp_observed_at ?? row.first_seen_at ?? row.created_at ?? NaN).getTime();
  return Number.isFinite(reference) && reference < now-STALE_ESP_HOURS*3600000;
}
export function projectStaleEspActivity(row,now=Date.now()) {
  if(!row || !isStaleEspActivity(row,now))return row;
  return {...row,activity_stale:true,normalized_status:'unknown',status_source:'stale_unconfirmed',
    status_text:'Stav neověřen – zdroj bez aktualizace',is_carryover_active:false,carryover_days:0,
    duration_enabled:false,duration_seconds:null,duration_min:null,duration_source:null,duration_is_estimate:false};
}

const time = value => value == null ? NaN : Date.parse(value);
const latest = values => Math.max(...values.map(time).filter(Number.isFinite));
export function staleActivityDecision(row,{now=Date.now(),hours=72}={}) {
  if(row.source_kind==='esp')return null; // ESP staleness is now projected at read time, never an inferred closure.
  if(row.is_closed || row.closure_inferred || row.manual_status_override || row.source_kind==='manual' || row.status_source==='manual')return null;
  const cutoff=now-Math.max(24,Number(hours)||72)*3600000;
  // Device clocks take precedence over HTTP receipt time. Delayed delivery of
  // an old snapshot is not a fresh confirmation, while a recent ESP record is.
  const esp=time(row.esp_observed_at);
  if(Number.isFinite(esp) && esp>=cutoff)return null;
  const unknown=['unknown','source_estimated_unknown'].includes(row.status_source)
    || /neup[rř]esn|neupřesn|stav neup/i.test(String(row.source_status || row.status_text || ''));
  const content=latest([row.source_updated_at,row.pub_date]);
  const strong=/prob[ií]h|aktiv|SaP na m[ií]st/i.test(String(row.source_status || row.status_text || ''));
  const confirmed=!row.reconciliation_error && row.normalized_status==='active' && strong ? row.last_source_check_at : null;
  const reference=Number.isFinite(esp)?esp:unknown?content:latest([row.last_seen_at,confirmed,row.created_at]);
  if(!Number.isFinite(reference) || reference>=cutoff)return null;
  return {referenceAt:new Date(reference).toISOString(),hours:Math.max(24,Number(hours)||72),
    reason:unknown?'Starý záznam bez potvrzeného aktivního stavu.':'Déle než 72 hodin nebyla potvrzena aktuální aktivita.'};
}

export async function inferStaleActivities(pool,{hours=72}={}) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const rows=(await client.query('SELECT e.*,NOW() AS policy_now FROM events e WHERE is_closed=FALSE FOR UPDATE')).rows;
    const inferred=[];
    for(const row of rows) {
      const decision=staleActivityDecision(row,{now:Date.parse(row.policy_now),hours});
      if(!decision)continue;
      await client.query(`INSERT INTO stale_activity_audit(event_id,previous_values,reason)
        VALUES($1,$2::jsonb,$3)`,[row.id,JSON.stringify(row),JSON.stringify(decision)]);
      await client.query(`UPDATE events SET is_closed=TRUE,closure_inferred=TRUE,closure_inferred_at=NOW(),closure_inference_reason=$2,
        status_source='inferred_stale_closed',status_text='pravděpodobně ukončeno',normalized_status='archived_unconfirmed'
        WHERE id=$1`,[row.id,decision.reason]);
      inferred.push({id:row.id,source:row.source,referenceAt:decision.referenceAt});
    }
    await client.query('COMMIT');
    return {hours,checked:rows.length,inferred};
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
}
