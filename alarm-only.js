const labels = new Map([
  [2, "II. stupeň poplachu"],
  [3, "III. stupeň poplachu"],
  [4, "IV. / zvláštní stupeň poplachu"]
]);

export function parseAlarmOnly(body) {
  const level = body?.alarmLevel;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  if (!labels.has(level) || !reason || reason.length > 300) return null;
  return { level, label: labels.get(level), reason };
}

// Keep the verified classification separate from the event's mutable feed data.
const verifiedAlarmSchema = `
DO $migration$
BEGIN
  ALTER TABLE events ADD COLUMN IF NOT EXISTS verified_alarm_level SMALLINT;
  CREATE OR REPLACE FUNCTION preserve_verified_event_alarm() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF OLD.verified_alarm_level IS NOT NULL
       AND NEW.verified_alarm_level IS NOT DISTINCT FROM OLD.verified_alarm_level THEN
      NEW.alarm_level := OLD.alarm_level;
      NEW.alarm_level_text := OLD.alarm_level_text;
      NEW.is_major_event := OLD.is_major_event;
      NEW.major_reason := OLD.major_reason;
    END IF;
    RETURN NEW;
  END;
  $$;
  DROP TRIGGER IF EXISTS preserve_verified_event_alarm ON events;
  CREATE TRIGGER preserve_verified_event_alarm
    BEFORE UPDATE OF alarm_level, alarm_level_text, is_major_event, major_reason, verified_alarm_level
    ON events FOR EACH ROW EXECUTE FUNCTION preserve_verified_event_alarm();
END;
$migration$;`;

export async function ensureVerifiedAlarmSchema(db) {
  // A single migration statement keeps column, function and trigger atomic.
  await db.query(verifiedAlarmSchema);
}

export async function markVerifiedAlarm(db, id, { level, label, reason }, guard = null) {
  const result = await db.query(
    `UPDATE events
       SET verified_alarm_level = $2::smallint, alarm_level = $2::integer, alarm_level_text = $3,
           is_major_event = TRUE, major_reason = $4
     WHERE id = $1 AND COALESCE(alarm_level, 0) <= $2::integer
       AND COALESCE(verified_alarm_level, 0) < $2::smallint
       ${guard ? "AND source_updated_at = $5::text" : ""}
     RETURNING id, alarm_level, alarm_level_text, is_major_event, major_reason`,
    [id, level, label, reason, ...(guard ? [guard.sourceRevision] : [])]
  );
  return result.rows[0] ?? null;
}
