import crypto from 'node:crypto';
import { pool, upsertEvent } from './db.js';

const labels = {active:'probíhá zásah',completed:'ukončeno',unknown:'stav nepotvrzen'};
function eventType(raw) {
  const title=String(raw).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  if (/plan[yé] poplach/.test(title)) return 'false_alarm';
  if (/pozar/.test(title)) return 'fire';
  if (/nehoda/.test(title)) return 'traffic';
  if (/zachrana/.test(title)) return 'rescue';
  if (/unik/.test(title)) return 'hazmat';
  if (/technicka/.test(title)) return 'tech';
  return 'other';
}

export async function saveRegionalDispatchSnapshot(region, label, rows) {
  const db=await pool.connect();
  let inserted=0, updated=0, unchanged=0, unconfirmed=0;
  try {
    await db.query('BEGIN');
    // Keep retries and overlapping ESP snapshots from racing for the same source.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['regional-dispatch:'+region]);
    const seen=[];
    for(const row of rows) {
      const id=region+':'+row.externalId;
      seen.push(id);
      const old=(await db.query('SELECT is_closed, manual_status_override, normalized_status, content_hash, source_updated_at, reconciliation_error, source_kind FROM events WHERE id=$1 FOR UPDATE',[id])).rows[0];
      const changedAt=row.sourceUpdatedAt||null;
      // A late replay must not reopen an explicitly completed incident.
      if(old && ((changedAt && old.source_updated_at && Date.parse(changedAt)<Date.parse(old.source_updated_at)) ||
        (old.is_closed && row.status!=='completed' && (!changedAt || !old.source_updated_at || Date.parse(changedAt)<=Date.parse(old.source_updated_at))))) {
        unchanged++; continue;
      }
      const hash=crypto.createHash('sha256').update(JSON.stringify(row)).digest('hex');
      if(old?.manual_status_override) {
        await db.query('UPDATE events SET last_seen_at=NOW() WHERE id=$1',[id]);
        unchanged++;continue;
      }
      if (old?.content_hash === hash && old.reconciliation_error!=='regional_snapshot_missing') {
        await db.query('UPDATE events SET last_seen_at=NOW() WHERE id=$1',[id]);
        unchanged++; continue;
      }
      const statusText=row.statusText||labels[row.status]||labels.unknown;
      await upsertEvent({
        id, externalId:String(row.externalId), title:row.title, link:row.sourceUrl,sourceUrl:row.sourceUrl,
        source:region,region:label,eventRegion:label,sourceKind:'esp',sourceNote:'regional_public_dispatch',contentHash:hash,
        pubDate:row.reportedAt,sourceUpdatedAt:changedAt,cityText:row.cityText,
        eventType:eventType(row.title),isJpoEvent:true,statusText,isClosed:row.status==='completed',
        statusSource:row.status==='completed'?'explicit_closed':row.status==='active'?'explicit_open':'source_estimated_unknown',
        firstSeenWasOpen:false,firstSeenStatus:statusText,
        startTimeIso:row.endTimeIso?row.reportedAt:null,startTimeSource:row.endTimeIso?'explicit':null,
        endTimeIso:row.endTimeIso||null,endTimeSource:row.endTimeIso?'explicit':null,
      },db);
      const coord=Number.isFinite(row.lat)&&Number.isFinite(row.lon)&&row.lat>=48.5&&row.lat<=51.1&&row.lon>=12&&row.lon<=18.9;
      await db.query(`UPDATE events SET
        reported_at=$2::text, pub_date=CASE WHEN $10 THEN $2::text ELSE pub_date END,
        normalized_status=COALESCE(manual_status_override,$3), source_status=$4,
        subtype=$5, district_text=$6, responding_units=COALESCE($7::jsonb,responding_units),
        reconciliation_error=NULL, last_source_check_at=NOW(),
        lat=CASE WHEN (geo_source='plzen_public_map' OR (geo_source IS NULL AND (lat IS NULL OR lon IS NULL))) AND $8::double precision IS NOT NULL THEN $8 ELSE lat END,
        lon=CASE WHEN (geo_source='plzen_public_map' OR (geo_source IS NULL AND (lat IS NULL OR lon IS NULL))) AND $9::double precision IS NOT NULL THEN $9 ELSE lon END,
        geo_source=CASE WHEN (geo_source='plzen_public_map' OR (geo_source IS NULL AND (lat IS NULL OR lon IS NULL))) AND $8::double precision IS NOT NULL THEN 'regional_public_source' ELSE geo_source END,
        geo_precision=CASE WHEN (geo_source='plzen_public_map' OR (geo_source IS NULL AND (lat IS NULL OR lon IS NULL))) AND $8::double precision IS NOT NULL THEN 'exact' ELSE geo_precision END
        WHERE id=$1`,[id,row.reportedAt,row.status,statusText,row.subtype||null,row.district||null,
          Array.isArray(row.respondingUnits)?JSON.stringify(row.respondingUnits):null,coord?row.lat:null,coord?row.lon:null,old?.source_kind==='plzen_public_map']);
      if(old)updated++;else inserted++;
    }
    // Losing an item from a valid rolling window does not prove closure.
    // Wait long enough to absorb a missed cycle and never alter operator overrides.
    unconfirmed=(await db.query(`UPDATE events SET normalized_status='unknown',reconciliation_error='regional_snapshot_missing'
      WHERE source=$1 AND source_kind='esp' AND NOT is_closed AND normalized_status='active'
      AND manual_status_override IS NULL AND last_seen_at < NOW()-INTERVAL '20 minutes'
      AND NOT (id=ANY($2::text[]))`,[region,seen])).rowCount;
    await db.query('COMMIT');
    return {inserted,updated,unchanged,unconfirmed};
  } catch(error) {
    await db.query('ROLLBACK');throw error;
  } finally {db.release();}
}
