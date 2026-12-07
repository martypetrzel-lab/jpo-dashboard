import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { markVerifiedAlarm, parseAlarmOnly, ensureVerifiedAlarmSchema } from "../alarm-only.js";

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
    await ensureVerifiedAlarmSchema(db);
    await ensureVerifiedAlarmSchema(db); // Installing twice is safe.
    const all = async () => (await db.query("SELECT * FROM events ORDER BY id")).rows;
    const before = await all();
    const patch = parseAlarmOnly({alarmLevel:3, reason:"Oficiální krajský přehled"});
    const written = await markVerifiedAlarm(db, "incident", patch);
    const changed = {alarm_level:3, alarm_level_text:"III. stupeň poplachu",
      is_major_event:true, major_reason:patch.reason};
    assert.deepEqual(written, {id:"incident", ...changed});
    assert.deepEqual(await all(), [{...before[0], ...changed, verified_alarm_level:3}, before[1]]);
    assert.equal(await markVerifiedAlarm(db, "incident", patch), null);
    assert.equal(await markVerifiedAlarm(db, "incident", parseAlarmOnly({alarmLevel:2, reason:"old"})), null);
    assert.equal(await markVerifiedAlarm(db, "missing", patch), null);
    assert.deepEqual(await all(), [{...before[0], ...changed, verified_alarm_level:3}, before[1]]);

    // Reproduce an ESP upsert whose missing alarm is normalized to zero.
    await db.exec(`
      INSERT INTO events (id,alarm_level,alarm_level_text,is_major_event,major_reason,is_closed,status_source,esp_observed_at)
      VALUES ('incident',0,null,false,null,true,'esp','later')
      ON CONFLICT(id) DO UPDATE SET
        alarm_level=COALESCE(EXCLUDED.alarm_level,events.alarm_level),
        alarm_level_text=COALESCE(EXCLUDED.alarm_level_text,events.alarm_level_text),
        is_major_event=EXCLUDED.is_major_event, major_reason=EXCLUDED.major_reason,
        is_closed=EXCLUDED.is_closed, status_source=EXCLUDED.status_source,
        esp_observed_at=EXCLUDED.esp_observed_at;`);
    // Reconciliation and administration backfill must not clear the badge either.
    await db.exec(`UPDATE events SET alarm_level=1,alarm_level_text='I.',is_major_event=false,
      major_reason=null,status_source='recheck' WHERE id='incident'`);
    assert.deepEqual((await all())[0], {...before[0], ...changed, verified_alarm_level:3,
      is_closed:true,status_source:"recheck",esp_observed_at:"later"});

    // Unverified events keep accepting ordinary updates; an already detected
    // level can be verified without first changing it, and can rise explicitly.
    await db.exec(`UPDATE events SET alarm_level=2 WHERE id='other'`);
    assert.equal((await all())[1].verified_alarm_level, null);
    assert.ok(await markVerifiedAlarm(db, "other", parseAlarmOnly({alarmLevel:2, reason:"kraj"})));
    assert.ok(await markVerifiedAlarm(db, "incident", parseAlarmOnly({alarmLevel:4, reason:"nové potvrzení"})));
    assert.equal((await all())[0].verified_alarm_level, 4);
  } finally {
    await db.close();
  }
});
