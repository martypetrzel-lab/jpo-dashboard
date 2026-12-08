import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const js=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');

test('concise stats render only matching recorded metrics and offer the latest detail',()=>{
  const keys=['compactStatsCount','compactStatsLastTime','compactStatsCategory','compactStatsCategoryCount','compactStatsLastLink','compactStatsStatus'];
  const els=Object.fromEntries(keys.map(k=>[k,{dataset:{},removeAttribute(attr){if(attr==='datetime')delete this.dateTime;}}]));
  const ctx=vm.createContext({document:{getElementById:id=>els[id]},formatDate:t=>t});
  vm.runInContext(js.slice(js.indexOf('function renderCompactStats('),js.indexOf('function renderChart(byDay)')),ctx);
  ctx.renderCompactStats({recorded_count:10,last_event_at:'2026-12-08T08:30:01Z',last_event_title:'Požár – Kladno',last_event_id:'R:1',most_common_category:{type:'fire',label:'Požár',count:6}});
  assert.equal(els.compactStatsCount.textContent,'10');
  assert.match(els.compactStatsLastTime.dateTime,/08:30:01Z/);
  assert.equal(els.compactStatsCategoryCount.textContent,'6 z 10');
  assert.equal(els.compactStatsLastLink.dataset.eventId,'R:1');
  ctx.renderCompactStats({recorded_count:0});
  assert.equal(els.compactStatsCount.textContent,'0');
  assert.equal(els.compactStatsLastLink.hidden,true);
  assert.equal(els.compactStatsLastTime.dateTime,undefined);
  assert.match(els.compactStatsStatus.textContent,/nejsou zaznamenané/);
  ctx.renderCompactStats(null);
  assert.equal(els.compactStatsCount.textContent,'—');
});
