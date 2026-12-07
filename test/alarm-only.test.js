import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { markVerifiedAlarm, parseAlarmOnly } from "../alarm-only.js";

test("requires a supported alarm level and non-empty editorial source", () => {
  for (const alarmLevel of [0, 1, 2.5, 5, "3", null]) {
    assert.equal(parseAlarmOnly({alarmLevel, reason:"kraj"}), null);
  }
  assert.equal(parseAlarmOnly({alarmLevel:3, reason:"  "}), null);
  assert.equal(parseAlarmOnly({alarmLevel:3, reason:"a".repeat(301)}), null);
  assert.equal(parseAlarmOnly({alarmLevel:3, reason:" kraj "}).reason, "kraj");
});

test("raising the alarm changes only one record and four editorial fields", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE events (id text PRIMARY KEY, alarm_level int, alarm_level_text text,
        is_major_event boolean, major_reason text, is_closed boolean, status_source text,
        manual_status_override text, esp_observed_at text, duration_min int, lat numeric);
      INSERT INTO events VALUES ('incident',0,null,false,null,false,'esp',null,'time',12,49),
        ('other',2,'II',true,'source',true,'esp',null,'time',15,50);`);
    const all = async () => (await db.query("SELECT * FROM events ORDER BY id")).rows;
    const before = await all();
    const patch = parseAlarmOnly({alarmLevel:3, reason:"Oficiální krajský přehled"});
    const written = await markVerifiedAlarm(db, "incident", patch);
    const changed = {alarm_level:3, alarm_level_text:"III. stupeň poplachu",
      is_major_event:true, major_reason:patch.reason};
    assert.deepEqual(written, {id:"incident", ...changed});
    assert.deepEqual(await all(), [{...before[0], ...changed}, before[1]]);
    assert.equal(await markVerifiedAlarm(db, "incident", patch), null);
    assert.equal(await markVerifiedAlarm(db, "incident", parseAlarmOnly({alarmLevel:2, reason:"old"})), null);
    assert.equal(await markVerifiedAlarm(db, "missing", patch), null);
    assert.deepEqual(await all(), [{...before[0], ...changed}, before[1]]);
  } finally {
    await db.close();
  }
});
