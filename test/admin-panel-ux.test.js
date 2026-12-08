import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parse} from 'node-html-parser';

const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../public/responsive.css',import.meta.url),'utf8');
const app=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const panel=parse(html).querySelector('#adminModal');

test('four direct section buttons reference one corresponding panel and preserve existing actions',()=>{
  const keys=['operations','incidents','users','maintenance'];
  assert.deepEqual(panel.querySelectorAll('[data-admin-view]').map(b=>b.getAttribute('data-admin-view')),keys);
  for(const key of keys){
    const button=panel.querySelector('[data-admin-view='+key+']');
    const section=panel.querySelector('#'+button.getAttribute('aria-controls'));
    assert.equal(section.getAttribute('data-admin-panel'),key);
    assert.equal(button.getAttribute('aria-pressed'),String(key==='operations'));
    assert.equal(section.hasAttribute('hidden'),key!=='operations');
  }
  for(const [key,ids] of Object.entries({
    operations:['espDeviceStatus','espBatteryVoltage','espBatteryRuntime','espBatteryMeasured','adminSaveSettings','testRssConnectionBtn','adminEventSearchBtn','visits7'],
    incidents:['adminManualQuickLoadBtn','manualCreatePickMapBtn','manualCreateSubmitBtn'],
    users:['usersTbody','newEnabled','createUserBtn','opsReqTbody'],
    maintenance:['adminMajorBackfillBtn','adminRecomputeDurationsBtn','reconciliationStartBtn','applyGeoRepairBtn','clearCoordsBtn']
  })) for(const id of ids)
    assert.equal(panel.querySelectorAll('#'+id).length,1,id+' remains available in '+key);
  assert.match(panel.querySelector('#newEnabled').parentNode.textContent,/Aktivní účet/);
  assert.doesNotMatch(panel.querySelector('#adminSection-maintenance .adminCardTitle').innerHTML,/<section/);
  assert.match(css,/@container \(max-width: 410px\)/);
});

test('section switch updates accessibility state, scrolls to top, and keeps unfinished forms',()=>{
  const buttons=['operations','incidents'].map(adminView=>({dataset:{adminView},setAttribute(key,value){this[key]=value;}}));
  const field={value:'Rozepsaný výjezd'};
  const sections=[{dataset:{adminPanel:'operations'}},{dataset:{adminPanel:'incidents'},field}];
  const body={scrollTop:654};
  const context={document:{getElementById:()=>({
    querySelectorAll:query=>query==='[data-admin-view]' ? buttons : sections,
    querySelector:()=>body
  })}};
  vm.createContext(context);
  vm.runInContext(app.slice(app.indexOf('function selectAdminPanelSection'),app.indexOf('function openModal')),context);
  assert.equal(context.selectAdminPanelSection('incidents'),buttons[1]);
  assert.equal(buttons[0]['aria-pressed'],'false');
  assert.equal(buttons[1]['aria-pressed'],'true');
  assert.equal(sections[0].hidden,true);
  assert.equal(sections[1].hidden,false);
  assert.equal(body.scrollTop,0);
  assert.equal(context.selectAdminPanelSection('unknown'),null);
  context.selectAdminPanelSection('operations');
  context.selectAdminPanelSection('incidents');
  assert.equal(field.value,'Rozepsaný výjezd');
});

test('canceling a bulk database change leaves its endpoint untouched; dry-run needs no confirmation',async()=>{
  const names=['runMajorEventsBackfill','recheckEventStatusesAdmin','recomputeObservedDurationsAdmin',
    'clearBogusDurationsAdmin','autoGeocodeMissingCoords','createReconciliationAdminJob'];
  const calls=[];
  let dryRun=false;
  const context={
    currentUser:{role:'admin'},window:{confirm:text=>{calls.push(['confirm',text]);return false;}},
    document:{getElementById:id=>id==='reconciliationDryRun'?{checked:dryRun}:null},
    fetch:async(path,config)=>{calls.push(['fetch',path,config]);return {ok:true,json:async()=>({ok:true,job:{id:1}})};},
    loadReconciliationAdmin:async()=>{}
  };
  vm.createContext(context);
  for(const name of names){
    const from=app.indexOf('async function '+name);
    const end=app.indexOf('\n}',from)+2;
    vm.runInContext(app.slice(from,end),context);
    await context[name]();
  }
  assert.equal(calls.filter(([kind])=>kind==='confirm').length,6);
  assert.equal(calls.filter(([kind])=>kind==='fetch').length,0);
  dryRun=true;
  await context.createReconciliationAdminJob();
  assert.equal(JSON.parse(calls.at(-1)[2].body).dry_run,true);
});
