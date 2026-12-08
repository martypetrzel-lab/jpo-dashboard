import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const js=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('region comparison renders missing metrics safely and preserves the exact end date in map links',()=>{
  const keys=['regionCompareMode','regionComparisonKpis','regionComparisonTable','regionComparisonTypes','regionComparisonDisclaimer','regionComparisonPeriod','regionComparisonChartNote','regionComparisonCharts'];
  const elements=Object.fromEntries(keys.map(k=>[k,{value:'jpo'}]));
  const source=['praha','plzensky','vysocina'];
  const context={document:{querySelectorAll:()=>source.map(value=>({value})),getElementById:id=>elements[id]},
    escapeHtml:x=>String(x).replaceAll('&','&amp;'),formatDate:x=>x,URLSearchParams};
  vm.createContext(context);
  const a=js.indexOf('let regionComparisonBarChart'), b=js.indexOf('async function loadRegionComparison',a);
  vm.runInContext(js.slice(a,b),context);
  context.renderRegionComparison({
    period:{start:'2026-12-01',end:'2026-12-03',end_exclusive:'2026-12-04'},
    regions:[
      {source:'praha',name:'Praha',coverage:'selected',data_state:'recorded',jpo:{total:0,open:0}},
      {source:'plzensky',name:'Plzeňský kraj',coverage:'closed',data_state:'available',jpo:{total:2,closed:2,open:null}},
      {source:'vysocina',name:'Vysočina',coverage:'dispatches',data_state:'awaiting_esp',jpo:{total:null,open:null}},
    ]});
  assert.match(elements.regionComparisonTable.innerHTML,/Jen ukončené zásahy/);
  assert.match(elements.regionComparisonTable.innerHTML,/Jen vybrané veřejné události/);
  assert.match(elements.regionComparisonTable.innerHTML,/Čeká na první přenos z ESP/);
  assert.match(elements.regionComparisonTable.innerHTML,/source=plzensky&amp;day=custom&amp;from=2026-12-01&amp;to=2026-12-03/);
  assert.doesNotMatch(elements.regionComparisonTable.innerHTML,/null|NaN|undefined/);
  assert.equal(elements.regionComparisonCharts.hidden,true);
  assert.match(elements.regionComparisonPeriod.textContent,/až 2026-12-03/);
});

test('region charts include partial, selected, and closed-only counts without treating gaps as zero',()=>{
  const canvas=['regionComparisonBar','regionComparisonTrend'];
  const keys=['regionCompareMode','regionComparisonKpis','regionComparisonTable','regionComparisonTypes','regionComparisonDisclaimer','regionComparisonPeriod','regionComparisonChartNote','regionComparisonCharts',...canvas];
  const elements=Object.fromEntries(keys.map(k=>[k,{value:'jpo'}]));
  const source=['praha','plzensky','vysocina','stredocesky','ustecky','jihomoravsky'];
  const diagrams=[];
  const context={document:{querySelectorAll:()=>source.map(value=>({value})),getElementById:id=>elements[id]},
    escapeHtml:x=>String(x).replaceAll('&','&amp;'),formatDate:x=>x,URLSearchParams,
    Chart: class {constructor(_el,chart){diagrams.push(chart);} destroy() {}}
  };
  vm.createContext(context);
  const a=js.indexOf('let regionComparisonBarChart'), b=js.indexOf('async function loadRegionComparison',a);
  vm.runInContext(js.slice(a,b),context);
  const one={day:'2026-12-01',count:1},three={day:'2026-12-03',count:3};
  context.renderRegionComparison({
    period:{start:'2026-12-01',end:'2026-12-03'},
    regions:[
      {source:'praha',name:'Praha',coverage:'selected',data_state:'recorded',jpo:{total:1,days:[one]}},
      {source:'plzensky',name:'Plzeňský kraj',coverage:'closed',data_state:'available',jpo:{total:3,days:[three]}},
      {source:'vysocina',name:'Vysočina',coverage:'dispatches',data_state:'recorded',jpo:{total:4,days:[one,three]}},
      {source:'stredocesky',name:'Středočeský kraj',coverage:'dispatches',data_state:'available',jpo:{total:1,days:[one]}},
      {source:'ustecky',name:'Ústecký kraj',coverage:'dispatches',data_state:'awaiting_esp',jpo:{total:null,days:[]}},
      {source:'jihomoravsky',name:'Jihomoravský kraj',coverage:'dispatches',data_state:'recorded',jpo:{total:0,days:[]}},
    ]});
  assert.equal(elements.regionComparisonCharts.hidden,false);
  const plain=x=>JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(diagrams[0].data.labels),['Praha','Plzeňský kraj','Vysočina','Středočeský kraj']);
  assert.deepEqual(plain(diagrams[0].data.datasets[0].data),[1,3,4,1]);
  assert.deepEqual(plain(diagrams[1].data.labels),['2026-12-01','2026-12-02','2026-12-03']);
  const datasets=plain(diagrams[1].data.datasets);
  assert.deepEqual(datasets.map(x=>x.data),[[1,null,null],[null,null,3],[1,null,3],[1,0,0]]);
  assert.deepEqual(datasets.map(x=>x.borderDash),[[5,4],[5,4],[5,4],[]]);
  assert.ok(datasets.every(x=>x.spanGaps===false));
  assert.match(elements.regionComparisonKpis.innerHTML,/Bez údajů/);
  assert.match(elements.regionComparisonChartNote.textContent,/Mezera ve vývoji není nula/);
});
