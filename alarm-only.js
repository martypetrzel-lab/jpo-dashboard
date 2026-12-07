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

export async function markVerifiedAlarm(db, id, { level, label, reason }) {
  const result = await db.query(
    `UPDATE events
       SET alarm_level = $2, alarm_level_text = $3,
           is_major_event = TRUE, major_reason = $4
     WHERE id = $1 AND (COALESCE(alarm_level, 0) < $2
                       OR (alarm_level = $2 AND is_major_event IS DISTINCT FROM TRUE))
     RETURNING id, alarm_level, alarm_level_text, is_major_event, major_reason`,
    [id, level, label, reason]
  );
  return result.rows[0] ?? null;
}
