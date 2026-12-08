import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../public/event-utils.js';

const app=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const range=(start,end)=>app.slice(app.indexOf(start),app.indexOf(end,app.indexOf(start)+1));
function makeElement(value='') {
 const handlers={};
 return {value,hidden:true,attributes:{},on:handlers,addEventListener(key,fn){handlers[key]=fn},setAttribute(key,v){this.attributes[key]=v},focus(){}};
}
function setup(initial) {
 const ids={
  myAreaToggle:makeElement(),myAreaEdit:makeElement(),myAreaForm:makeElement(),myAreaDistrict:makeElement(),myAreaError:makeElement(),
  daySelect:makeElement('today'),typeSelect:makeElement(''),cityInput:makeElement(''),statusSelect:makeElement('all'),sourceSelect:makeElement('praha')
 };
 let saved=initial, called=0;
 const getters=range('function buildEventsQuery','function eventLocalDateKey')+range('function getFiltersFromUi','function isImportantCarryoverEvent');
 const nearby=range('function collectMyAreaDistricts','function wireProfessionalLayout');
 const context=vm.createContext({document:{getElementById:id=>ids[id]}, FireWatchData, URLSearchParams, activeDistrictFilter:'',savedMyAreaDistrict:'',
  MY_AREA_DISTRICT_KEY:'k',inFlight:false,eventRegionReloadPending:false,localStorage:{getItem(){return saved},setItem(_,v){saved=v}},
  renderHzsStations(){},updateMapWorkbenchControls(){},renderActiveFilterChips(){},syncUrlWithFilters(){},loadAll(){called++},
  getEventsTableLimit:()=>25,getEventsApiLimit:()=>2000});
 vm.runInContext(getters+'\n'+nearby,context);context.wireMyAreaFilter();
 return {ids,context,saved:()=>saved,loaded:()=>called};
}
test('saved district toggle activates one exact API query and then turns off without forgetting it',()=>{
 const {ids,context,saved,loaded}=setup('Praha-východ');
 const query=fn=>new URLSearchParams(fn(context.getFiltersFromUi())).get('district');
 ids.myAreaToggle.on.click();
 assert.equal(ids.myAreaToggle.attributes['aria-pressed'],'true');
 assert.equal(ids.sourceSelect.value,'all','avoid a conflicting region when activating the preset');
 for(const fn of [context.buildEventsQuery,context.buildStatsQuery,context.buildExportQuery]) assert.equal(query(fn),'Praha-východ');
 ids.myAreaToggle.on.click();assert.equal(ids.myAreaToggle.attributes['aria-pressed'],'false');
 assert.equal(query(context.buildEventsQuery),null);assert.equal(saved(),'Praha-východ');assert.equal(loaded(),2);
});
test('editing district uses browser storage and existing filter refresh; invalid values are not stored',()=>{
 const {ids,context,saved,loaded}=setup();
 ids.myAreaToggle.on.click();assert.equal(ids.myAreaForm.hidden,false);
 ids.myAreaDistrict.value='<b>';
 ids.myAreaForm.on.submit({preventDefault(){}});
 assert.equal(saved(),undefined);assert.equal(loaded(),0);
 ids.myAreaDistrict.value='okres Plzeň-jih';
 ids.myAreaForm.on.submit({preventDefault(){}});
 assert.equal(saved(),'Plzeň-jih');
 assert.equal(ids.myAreaForm.hidden,true);
 assert.equal(context.getFiltersFromUi().district,'Plzeň-jih');
 assert.equal(loaded(),1);
});
test('clustering uses a pinned plugin with fallback and preserves aggregate counts',()=>{
 const layerStub={regular:true};
 let options;
 const context=vm.createContext({matchMedia:()=>({matches:true}),L:{layerGroup:()=>layerStub,divIcon:spec=>spec}});
 vm.runInContext(range('function makeEventMapLayer','function initMap'),context);
 assert.equal(context.makeEventMapLayer(),layerStub);
 context.L.markerClusterGroup=opts=>{options=opts;return 'cluster';};
 assert.equal(context.makeEventMapLayer(),'cluster');assert.equal(options.animate,false);
 const icon=options.iconCreateFunction({getAllChildMarkers:()=>[
  {options:{firewatchIncidentCount:2}},
  {options:{firewatchIncidentCount:3,firewatchContainsActive:true}}
 ]});
 assert.match(icon.className,/is-active/);assert.match(icon.html,/5 událostí/);
 const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.match(html,/leaflet\.markercluster@1\.5\.3\/dist\/leaflet\.markercluster\.js" integrity="sha384-/);
});

test('all-region district presets infer the visible event tab from returned events, not from an invented region',()=>{
 const values={sourceSelect:makeElement('all')};
 const context=vm.createContext({document:{getElementById:id=>values[id]},FireWatchData,activeDistrictFilter:'Plzeň-jih',
  mapCoverageById:new Map([['stredocesky',{}],['plzensky',{}]])});
 vm.runInContext(range('const DEFAULT_EVENT_LIST_REGION','function updateEventRegionPickers'),context);
 assert.equal(context.eventRegionView([]).region,'stredocesky');
 const rows=[{id:'p',source:'plzensky'}];
 assert.equal(context.eventRegionView(rows).region,'plzensky');
 assert.equal(context.eventRegionView(rows).rows[0].id,'p');
 values.sourceSelect.value='stredocesky';
 assert.equal(context.eventRegionView(rows).region,'stredocesky','explicit source still wins');
});
