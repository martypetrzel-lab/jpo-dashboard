import fs from 'node:fs';
import {historicalObservation} from './observation-model.js';
const schema=fs.readFileSync(new URL('./observation-schema.sql',import.meta.url),'utf8');
export async function ensureObservationSchema(queryable) {
  for(const statement of schema.split(/^-- @statement\s*$/m)) if(statement.trim()) await queryable.query(statement.trim());
}

const columns=`e.id,e.source,e.source_kind,e.is_closed,e.first_seen_at,e.first_seen_status,e.first_seen_was_open,
 e.status_changed_at,e.normalized_status,e.manual_status_override,e.duration_min,e.duration_source,e.duration_is_estimate,
 e.start_time_iso,e.end_time_iso,e.esp_observed_at,e.esp_first_observed_at,e.esp_first_observed_open,e.esp_closed_observed_at,e.esp_duration_seconds,
 e.registered_at,e.registration_was_open,e.closed_observed_at,e.duration_seconds,e.registered_by,e.observation_reason,e.observation_model_version,NOW() AS backfill_now,
 (SELECT MIN(a.checked_at) FROM event_reconciliation_audit a WHERE a.event_id=e.id AND a.new_normalized_status='completed'
   AND a.previous_normalized_status IS DISTINCT FROM 'completed') AS first_closed_audit`;

export async function backfillObservations(pool,{apply=false,batchSize=500}={}) {
  const summary={apply,scanned:0,updated:0,by_source:{},reasons:{},closed_measured:0,live:0,unknown:0,manual_preserved:0};
  let cursor='';
  if(apply) await pool.query('UPDATE observation_model_control SET enabled=TRUE WHERE id=TRUE');
  for(;;) {
    const client=await pool.connect();
    try {
      if(apply)await client.query('BEGIN');
      const rows=(await client.query(`SELECT ${columns} FROM events e
        WHERE e.observation_model_version=0 AND e.id>$1 ORDER BY e.id LIMIT $2 ${apply?'FOR UPDATE OF e':''}`,
      [cursor,Math.max(1,Math.min(1000,batchSize))])).rows;
      if(!rows.length){if(apply)await client.query('COMMIT');break;}
      const plans=rows.map(row=>{
        const plan=historicalObservation(row,Date.parse(row.backfill_now));
        summary.scanned++;summary.by_source[row.source]=(summary.by_source[row.source]||0)+1;
        summary.reasons[plan.reason]=(summary.reasons[plan.reason]||0)+1;
        if(plan.reason==='measured')summary.closed_measured++;
        else if(plan.reason==='live')summary.live++;
        else if(plan.reason==='manual_preserved')summary.manual_preserved++;
        else summary.unknown++;
        return {id:row.id,...plan,previous:row};
      });
      if(apply) {
        await client.query(`INSERT INTO observation_backfill_audit(event_id,previous_values,calculated_values,reason)
          SELECT p->>'id',p->'previous',p-(ARRAY['previous']::text[]),p->>'reason'
          FROM jsonb_array_elements($1::jsonb) p ON CONFLICT(event_id) DO NOTHING`,[JSON.stringify(plans)]);
        const result=await client.query(`UPDATE events e SET registered_at=p."registeredAt",registration_was_open=p."firstOpen",
          closed_observed_at=p."closedAt",duration_seconds=p.seconds,registered_by=p.observer,
          observation_reason=p.reason,observation_model_version=1
          FROM jsonb_to_recordset($1::jsonb) AS p(id text,"registeredAt" timestamptz,"firstOpen" boolean,"closedAt" timestamptz,seconds bigint,observer text,reason text)
          WHERE e.id=p.id AND e.observation_model_version=0`,[JSON.stringify(plans)]);
        summary.updated+=result.rowCount;
        await client.query('COMMIT');
      }
      cursor=rows.at(-1).id;
    } catch(error){if(apply)await client.query('ROLLBACK');throw error;}
    finally{client.release();}
  }
  if(apply && summary.scanned)await pool.query(`INSERT INTO observation_backfill_runs(id,summary)
    VALUES('registration-v1',$1::jsonb) ON CONFLICT(id) DO UPDATE SET summary=EXCLUDED.summary,finished_at=NOW()`,[JSON.stringify(summary)]);
  return summary;
}
