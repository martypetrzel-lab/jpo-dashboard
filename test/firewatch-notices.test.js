import {test} from 'node:test';
import assert from 'node:assert/strict';
import {listFirewatchNotices} from '../firewatch-notices.js';
import {makeHzsNews} from '../hzs-news.js';

test('dated editorial notice is independent of incident ingest and regional HZS filters',async()=>{
  const until=Date.parse('2026-12-11T23:00:00Z');
  assert.deepEqual(listFirewatchNotices(Date.parse('2026-12-11T11:43:00Z')),[]);
  const region={id:'original',region:'vysocina-kraj',url:'https://hzscr.gov.cz/vysocina-kraj/hasiči-zasahovali'.replace('hasiči','hasici')};
  const feed=makeHzsNews({query:async()=>({rows:[region]})},{now:()=>until+60_000});
  const all=await feed.list(null);
  assert.equal(all.length,2);
  assert.equal(all[0].sourceKind,'firewatch_notice');
  assert.equal(Date.parse(all[0].tickerUntil),until);
  assert.match(all[0].summary,/Příčinu zpoždění jednotlivých krajských přehledů nemáme potvrzenou/);
  assert.ok(all[0].sources.every(x=>new URL(x.url).protocol==='https:'));
  assert.equal((await feed.list('vysocina-kraj')).some(x=>x.sourceKind==='firewatch_notice'),false);
});
