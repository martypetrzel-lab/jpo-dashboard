import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from '../test-support/database.js';
import {pool,countEventsFiltered,getFilteredEventSummary} from '../db.js';

test('filtered banner follows table filters and source occurrence times, not refresh or creation times',async()=>{
  const db=await createTestDatabase();
  try {
    await pool.query(`
      INSERT INTO events(id,title,link,source,district_text,event_type,is_jpo_event,is_closed,city_text,
        pub_date,reported_at,source_updated_at,created_at,start_time_iso,start_time_source)
      VALUES
      ('older','Starší s obnovou','https://example.test/1','stredocesky','Praha-východ','fire',true,true,'Mochov',
        '2026-09-21T12:00:00Z',NULL,'2026-09-23 09:00Z','2026-09-23 09:00Z',NULL,NULL),
      ('latest','Novější požár','https://example.test/2','stredocesky','Praha-východ','fire',true,true,'Nehvizdy',
        '2026-09-21T15:00:00Z','2026-09-21T15:10:00Z','2026-09-21 16:00Z','2026-09-21 15:10Z','2026-09-21T14:55:00Z','explicit'),
      ('nextday','Po půlnoci','https://example.test/3','stredocesky','Praha-východ','fire',true,true,'Nehvizdy',
        '2026-09-21T22:00:00Z',NULL,NULL,'2026-09-21 22:00Z',NULL,NULL),
      ('west','Jiný okres','https://example.test/4','stredocesky','Praha-západ','fire',true,true,'Černošice',
        '2026-09-21T20:00:00Z',NULL,NULL,'2026-09-21 20:00Z',NULL,NULL),
      ('different-type','Jiný typ','https://example.test/5','stredocesky','Praha-východ','traffic',true,true,'Mochov',
        '2026-09-21T20:00:00Z',NULL,NULL,'2026-09-21 20:00Z',NULL,NULL),
      ('other','Výpadek vody','https://example.test/6','praha',NULL,'utility_water',false,true,'Praha',
        '2026-09-21T20:30:00Z',NULL,NULL,'2026-09-21 20:30Z',NULL,NULL),
      ('no-time','Záznam bez času','https://example.test/7','praha',NULL,NULL,false,true,'Praha',
        NULL,NULL,'2026-09-23 09:00Z','2026-09-23 09:00Z',NULL,NULL),
      ('open-record','Probíhající','https://example.test/8','stredocesky','Praha-východ','fire',true,false,'Mochov',
        '2026-09-21T20:00:00Z',NULL,NULL,'2026-09-21 20:00Z',NULL,NULL)
    `);
    const filter={source:'stredocesky',district:'Praha–východ',types:['fire'],status:'closed',
      day:'custom',from:'2026-09-21',to:'2026-09-21'};
    const summary=await getFilteredEventSummary(filter);
    assert.equal(summary.recorded_count,await countEventsFiltered(filter));
    assert.equal(summary.recorded_count,2);
    assert.equal(summary.last_event_id,'latest');
    assert.equal(summary.last_event_title,'Novější požár');
    assert.equal(new Date(summary.last_event_at).toISOString(),'2026-09-21T14:55:00.000Z');
    assert.deepEqual(summary.most_common_category,{type:'fire',count:2});
    const praha=await getFilteredEventSummary({source:'praha',city:'Praha',types:['utility_water']});
    assert.equal(praha.recorded_count,1);
    assert.equal(praha.last_event_id,'other');
    assert.deepEqual(praha.most_common_category,{type:'utility_water',count:1});
    const prahaFull=await getFilteredEventSummary({source:'praha'});
    assert.equal(prahaFull.recorded_count,2);
    assert.equal(prahaFull.last_event_id,'other');
    assert.deepEqual(await getFilteredEventSummary({source:'vysocina'}),{
      recorded_count:0,last_event_id:null,last_event_title:null,last_event_at:null,most_common_category:null
    });
  } finally {await db.close();}
});
