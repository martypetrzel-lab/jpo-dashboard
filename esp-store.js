import { pool, upsertEvent } from './db.js';

// One transaction per observation: acknowledge only committed data. The insert
// takes the unique-ID lock even when two retries race to create the same event.
export async function upsertEspEvent(event, observation) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(`INSERT INTO events
      (id,title,link,source,external_id,region,source_kind,first_seen_status,first_seen_was_open)
      VALUES($1,$2,$3,'stredocesky',$1,'Středočeský kraj','esp',$4,$5)
      ON CONFLICT(id) DO NOTHING RETURNING id`,
    [event.id,event.title,event.link,observation.statusText,observation.firstObservedOpen]);
    const prev = (await client.query('SELECT * FROM events WHERE id=$1 FOR UPDATE',[event.id])).rows[0];
    if (prev.source !== 'stredocesky') throw new Error('esp_region_identity_conflict');
    if (prev.manual_status_override || (prev.esp_observed_at && Date.parse(prev.esp_observed_at) >= Date.parse(observation.observedAt))) {
      await client.query('COMMIT');
      return {unchanged:true,inserted:false};
    }
    // Preserve the first observation from the device across delayed retries and
    // even a later accidental reset of the device's local filesystem.
    const first = prev.esp_first_observed_at || observation.firstObservedAt;
    const firstOpen = prev.esp_first_observed_open ?? observation.firstObservedOpen;
    // Stateless relay retries must not move the original closure time forward.
    const closed = observation.isClosed
      ? (prev.esp_closed_observed_at || observation.closedObservedAt)
      : null;
    const seconds = firstOpen && closed && Date.parse(closed) >= Date.parse(first)
      ? Math.floor((Date.parse(closed)-Date.parse(first))/1000) : null;
    await upsertEvent({...event,durationMin:null,durationSource:null,durationIsEstimate:false}, client);
    await client.query(`UPDATE events SET
      esp_first_observed_at=$2,esp_first_observed_open=$3,esp_observed_at=$4,
      esp_closed_observed_at=$5,esp_duration_seconds=$6::bigint,
      duration_min=CASE WHEN duration_source='manual' THEN duration_min ELSE FLOOR($6::numeric/60)::integer END,
      duration_source=CASE WHEN duration_source='manual' THEN duration_source
        WHEN $3::boolean AND ($5::timestamptz IS NOT NULL OR $9::boolean=FALSE) THEN 'esp_observed_estimate' ELSE NULL END,
      duration_is_estimate=CASE WHEN duration_source='manual' THEN FALSE ELSE $3::boolean END,
      is_closed=$9,end_time_iso=CASE WHEN $9::boolean THEN end_time_iso ELSE NULL END,
      end_time_source=CASE WHEN $9::boolean THEN end_time_source ELSE NULL END,
      source_status=$7,normalized_status=CASE WHEN $9::boolean THEN 'completed' ELSE 'active' END,
      status_changed_at=CASE WHEN $9::boolean IS DISTINCT FROM $8::boolean THEN $4::timestamptz ELSE COALESCE(status_changed_at,$4::timestamptz) END,
      last_seen_in_feed_at=$4,last_source_check_at=$4,reconciliation_error=NULL,source_record_unavailable=FALSE
      WHERE id=$1`,
    [event.id,first,firstOpen,observation.observedAt,closed,seconds,observation.statusText,prev.is_closed,observation.isClosed]);
    await client.query('COMMIT');
    return {unchanged:false,inserted:inserted.rows.length>0};
  } catch (error) {
    await client.query('ROLLBACK'); throw error;
  } finally { client.release(); }
}

// A missing feed entry is not closure. Keep raw source status, alarm,
// verified annotations, coordinates and all observation/end timestamps intact.
export async function markCentralEspSnapshotAbsence(ids,builtAt) {
  if (new Set(ids).size !== 100 || !Number.isFinite(Date.parse(builtAt))) return 0;
  const r = await pool.query(`UPDATE events SET
      normalized_status='unknown', source_record_unavailable=TRUE,
      reconciliation_error='esp_rss_missing'
    WHERE source='stredocesky' AND source_kind='esp' AND is_closed IS FALSE
      AND manual_status_override IS NULL AND status_source IS DISTINCT FROM 'manual'
      AND reconciliation_error IS DISTINCT FROM 'esp_rss_missing'
      AND esp_observed_at < $2::timestamptz - INTERVAL '15 minutes'
      AND NOT (id=ANY($1::text[])) RETURNING id`,[ids,builtAt]);
  return r.rows.length;
}
