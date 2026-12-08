const time = value => value == null ? NaN : Date.parse(value);
const latest = values => Math.max(...values.map(time).filter(Number.isFinite));
export function staleActivityDecision(row,{now=Date.now(),hours=72}={}) {
  if(row.source_kind==='esp' && ['stredocesky','pardubicky','praha'].includes(row.source))return null;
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
