import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const app=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const css=fs.readFileSync(new URL('../public/responsive.css',import.meta.url),'utf8');
const range=(start,end)=>app.slice(app.indexOf(start),app.indexOf(end,app.indexOf(start)+1));
function setup() {
 let initialized=0, tileLoads=0, removed=0, eagerStations=0, show=0, stopped=0;
 const els={
  map:{},mapCard:{hidden:true},mapDataSummary:{},hzsStationsToggle:{checked:true},
  commandOverviewCard:{hidden:false},eventsTableCard:{hidden:false},
 };
 const track=new Set();
 const leaflet={
  setView(){return this;},
  hasLayer(l){return track.has(l);},
  removeLayer(l){track.delete(l);if(l.kind==='tiles') removed++;},
  on(){},
  invalidateSize(){},
 };
 const makeLayer=()=>({addTo(map){track.add(this);return this;},addLayer(child){child.addTo(leaflet);}});
 const L={
  map(){initialized++; return leaflet;},
  tileLayer(url){assert.match(url,/tile\.openstreetmap\.org/);return {kind:'tiles',addTo(){tileLoads++;track.add(this);}};},
  layerGroup:makeLayer,
  control:{layers:()=>({addTo(){return this;},addOverlay(){}})},
 };
 const context=vm.createContext({
  window:{L,scrollTo(){}},matchMedia:()=>({matches:false}),L,document:{
   body:{dataset:{}},getElementById:id=>els[id],querySelectorAll:()=>[],querySelector:()=>null,
  },mapCoverageById:new Map([['praha',{label:'Praha'}],['vysocina',{label:'Vysočina'}]]),
  eventSourceLayers:{},mapActive:false,mapViewportGeneration:0,mapTiles:null,map:null,markersLayer:null,mapRegionLayerControl:null,
  mapBackWorkspace:'overview',mapPickCancelAction:null,mapPickReturnWorkspace:null,
  latestMapEventsQuery:'day=today',latestItemsSnapshot:[{id:'sample'}],hzsLayer:null,routesLayer:null,vehiclesLayer:null,
  lastGoodLoadAt:1, renderMap(items){assert.equal(items[0].id,'sample');show++;},renderHzsStations(){},renderMapIncidents(){},
  loadMapStationsIfNeeded(){eagerStations++;},stopAllSims(){stopped++;},
  safeInvalidateMap(){},escapeHtml:v=>v,updateWorkspaceContext(){},updateMapWorkbenchControls(){},setLandingVisible(){},syncUrlWithFilters(){},
  WORKSPACE_VIEWS:{overview:{sections:['commandOverviewCard','eventsTableCard']},map:{sections:['mapCard']},events:{sections:['eventsTableCard']}},
  WORKSPACE_SECTION_IDS:['commandOverviewCard','eventsTableCard','mapCard'],currentWorkspaceView:'overview',
 });
 // Tests use the actual packaged map and navigation functions with Leaflet network/layer stubs.
 const main=range('function initMap','// HZS STANICE');
 vm.runInContext(main.replace(/function loadMapStationsIfNeeded\(\) \{[\s\S]*?\n\}/,'')+'\n'+range('function setWorkspaceView','function syncUrlWithFilters'),context);
 return {context,els,counts:()=>[initialized,tileLoads,removed,eagerStations,show,stopped]};
}
test('entering overview and event lists creates no map, tile requests, station lookups or marker render',()=>{
 const {context,els,counts}=setup();
 context.setWorkspaceView('overview');context.setWorkspaceView('events');
 assert.equal(els.mapCard.hidden,true);
 assert.deepEqual(counts(),[0,0,0,0,0,0]);
 assert.doesNotMatch(app,/^initMap\(\);/m,'the startup path must not initialize Leaflet');
});
test('map opens on its workspace, uses cached events, suspends tiles and restores without reinitializing',()=>{
 const {context,els,counts}=setup();
 context.setWorkspaceView('events');
 context.setWorkspaceView('map');
 assert.equal(context.mapBackWorkspace,'events');
 assert.equal(els.mapCard.hidden,false);
 assert.equal(els.eventsTableCard.hidden,true);
 assert.deepEqual(counts(),[1,1,0,1,1,0]);
 assert.ok(context.eventSourceLayers.vysocina,'dynamic region layer exists on first map open');
 context.setWorkspaceView('events');
 assert.deepEqual(counts(),[1,1,1,1,1,1]);
 context.setWorkspaceView('map');
 assert.deepEqual(counts(),[1,2,1,2,2,1]);
});
test('admin picks open the map on demand and can restore the prior workspace',()=>{
 const {context,counts}=setup();
 assert.equal(context.showMapForAdminPick(()=>{}),true);
 assert.equal(context.currentWorkspaceView,'map');assert.equal(context.mapPickReturnWorkspace,'overview');
 context.restoreWorkspaceAfterMapPick();
 assert.equal(context.currentWorkspaceView,'overview');
 assert.deepEqual(counts(),[1,1,1,1,1,1]);
});
test('viewport workspace keeps map controls and mobile tabs public without a menu drawer',()=>{
 assert.doesNotMatch(html,/id="mobileSidebarToggle"/);
 assert.match(html,/id="mapCard"[^>]+hidden/);
 for(const id of ['mapBackBtn','mapDayLive','mapDayPicker','mapRegionFilter','mapTypeFilter','mapLocateBtn'])
   assert.match(html,new RegExp(`id="${id}"`));
 assert.match(css,/\.fwPrimaryNav\s*\{[^}]*display:grid/);
 for(const label of ["Výjezdy","Mapa","Statistiky","Porovnání krajů"]) assert.ok(html.slice(html.indexOf('class="fwPrimaryNav"'),html.indexOf('class="fwSecondaryMobileNav"')).includes('>'+label+'</button>'));
 assert.match(css,/calc\(100dvh - /);
 const subsystem=range('function wireMapWorkbench','function fitEventMap');
 assert.doesNotMatch(subsystem,/requestFullscreen\(/);
 assert.match(subsystem,/getElementById\("mapLocateBtn"\)[^\n]*addEventListener\("click"/);
 assert.equal((app.match(/getCurrentPosition\(/g)||[]).length,1);
});
