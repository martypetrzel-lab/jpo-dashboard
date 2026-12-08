import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase} from '../test-support/database.js';
import {pool,getEventsFiltered,countEventsFiltered,getStatsFiltered} from '../db.js';

test('district filters use an explicit stored district or an explicit Central Bohemian source line',async()=>{
  const db=await createTestDatabase();
  try {
    await pool.query(`INSERT INTO events(id,title,link,source,district_text,description_raw)
      VALUES ('a','Požár','https://example.test/a','stredocesky',NULL,'stav: nová<br>Říčany<br>okres Praha Východ'),
      ('b','Záchrana','https://example.test/b','stredocesky','Praha-východ',NULL),
      ('c','Požár Praha východ','https://example.test/c','stredocesky',NULL,'Praha východ'),
      ('d','Požár','https://example.test/d','stredocesky','Praha-západ','stav: nová<br>okres Praha Východ'),
      ('e','Nehoda','https://example.test/e','praha',NULL,'stav: nová<br>okres Praha Východ')`);
    const filter={district:'OKRES Praha–vychod'};
    assert.deepEqual((await getEventsFiltered(filter)).map(x=>x.id).sort(),['a','b']);
    assert.equal(await countEventsFiltered(filter),2);
    const stats=await getStatsFiltered(filter);
    assert.equal(stats.byDay.reduce((sum,row)=>sum+row.count,0),2);
  } finally {await db.close();}
});
