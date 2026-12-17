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

test('RescueNavigator remains in the archive but is not in the ticker',()=>{
  for (const date of ['2026-12-11T15:00:00Z','2026-12-13T10:00:00Z','2026-12-17T13:10:00Z']){
    const now=Date.parse(date);
    const news=listFirewatchNotices(now);
    assert.ok(news.some(row=>row.id.startsWith('rescuenavigator')));
    assert.equal(selectImportantTicker(news,[],now).some(row=>row.key.startsWith('notice:rescuenavigator')),false);
  }
});

test('the short regional status links to dated details and expires automatically',()=>{
  const start=Date.parse('2026-12-17T13:08:00Z');
  const end=Date.parse('2026-12-18T07:00:00Z');
  const id='stav-krajskych-zdroju-2026-12-17';
  const get=now=>selectImportantTicker(listFirewatchNotices(now),[],now).find(x=>x.key==='notice:'+id);
  assert.equal(get(start-1),undefined);
  assert.match(get(start).title,/Středočeský: aktuální.*Praha: částečně.*Podrobnosti/);
  assert.ok(get(start).title.length<140);
  assert.doesNotMatch(get(start).title,/ESP|RescueNavigator/i);
  assert.equal(get(start).href,'/?view=dispatchStories&notice='+id);
  assert.ok(get(end-1));
  assert.equal(get(end),undefined);
  const article=listFirewatchNotices(end).find(x=>x.id===id);
  assert.match(article.summary,/preventivně odstaven.*kyberútokem/);
  assert.match(article.summary,/příčina není potvrzená/i);
  assert.doesNotMatch(article.summary,/\bESP\b|RescueNavigator/i);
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
