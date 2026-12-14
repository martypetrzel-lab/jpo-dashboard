import {test} from 'node:test';
import assert from 'node:assert/strict';
import {listFirewatchNotices} from '../firewatch-notices.js';
import {selectImportantTicker} from '../public/important-ticker.js';
import {makeHzsNews} from '../hzs-news.js';

test('dated editorial notice is independent of incident ingest and regional HZS filters',async()=>{
  const until=Date.parse('2026-12-11T23:00:00Z');
  assert.deepEqual(listFirewatchNotices(Date.parse('2026-12-11T11:43:00Z')),[]);
  const region={id:'original',region:'vysocina-kraj',url:'https://hzscr.gov.cz/vysocina-kraj/hasiči-zasahovali'.replace('hasiči','hasici')};
  const feed=makeHzsNews({query:async()=>({rows:[region]})},{now:()=>until+60_000});
  const all=await feed.list(null);
  assert.equal(all.length,3);
  assert.equal(all[0].sourceKind,'firewatch_notice');
  assert.equal(Date.parse(all[0].tickerUntil),until);
  assert.match(all[0].summary,/Příčinu zpoždění jednotlivých krajských přehledů nemáme potvrzenou/);
  assert.ok(all[0].sources.every(x=>new URL(x.url).protocol==='https:'));
  assert.equal((await feed.list('vysocina-kraj')).some(x=>x.sourceKind==='firewatch_notice'),false);
});

test('RescueNavigator is a distinct, expiring operational ticker notice',()=>{
  const now=Date.parse('2026-12-11T15:00:00Z');
  const find=time=>selectImportantTicker(listFirewatchNotices(time),[],time)
    .find(row=>row.key==='notice:rescuenavigator-odstavka-2026-12-11');
  assert.match(find(now).title,/preventivní odstávka.*nebyla napadena/);
  assert.match(find(now).href,/notice=rescuenavigator-odstavka-2026-12-11$/);
  assert.equal(find(Date.parse('2026-12-12T23:00:00Z')),undefined);
});

test('RescueNavigator login recovery appears only in its own ticker window',()=>{
  const start=Date.parse('2026-12-13T09:27:00Z');
  const end=Date.parse('2026-12-14T23:00:00Z');
  const ticker=time=>selectImportantTicker(listFirewatchNotices(time),[],time)
    .filter(row=>row.key.startsWith('notice:rescuenavigator'));
  assert.equal(ticker(start-1).length,0);
  assert.equal(ticker(start).length,1);
  assert.match(ticker(start)[0].title,/přihlašování opět funkční/);
  assert.match(ticker(start)[0].href,/notice=rescuenavigator-prihlaseni-2026-12-13$/);
  assert.equal(ticker(end).length,0);
});

test('Černošice notice leaves the ticker on editorial withdrawal but keeps the sourced story',()=>{
  const start=Date.parse('2026-12-14T13:26:00Z');
  const end=Date.parse('2026-12-14T18:03:53Z');
  const id='cernosice-co2-2026-12-14';
  const notice=listFirewatchNotices(start).find(x=>x.id===id);
  const ticker=time=>selectImportantTicker(listFirewatchNotices(time),[],time)
    .find(x=>x.key==='notice:'+id);
  assert.equal(ticker(start-1),undefined);
  assert.match(ticker(start).title,/52 lidí/);
  assert.equal(ticker(start).href,'/?view=dispatchStories&notice='+id);
  assert.ok(ticker(end-1));
  assert.equal(ticker(end),undefined);
  assert.ok(listFirewatchNotices(end).some(x=>x.id===id));
  assert.ok(notice.sources.some(x=>x.url.endsWith('/208954/')));
  assert.ok(notice.sources.some(x=>x.url.includes('ceskenoviny.cz')));
});
