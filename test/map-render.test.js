import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../public/event-utils.js';
const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const render=source.slice(source.indexOf('let latestSourceStatus'),source.indexOf('function safeInvalidateMap'));
function setup(exact=false){
 const layer={markers:[],eachLayer(fn){this.markers.forEach(fn);},clearLayers(){this.markers=[];}};
 const summary={textContent:''};
 const context={mapActive:true,markersLayer:layer,mapEventPoints:[],FireWatchData,document:{getElementById:id=>id==='mapDataSummary'?summary:id==='mapPositionFilter'&&exact?{value:'exact'}:null},
   getFiltersFromUi:()=>({source:'all'}), map:{fitBounds(){},setView(){}}, mapCoverageById:new Map(), sourceLabel:()=>"",L:{divIcon:options=>options,marker:(point,options)=>({point,options,opened:false,popup:{scrollTop:0},bindPopup(html){this.html=html;return this;},addTo(group){group.markers.push(this);return this;},isPopupOpen(){return this.opened;},getLatLng(){return {lat:point[0],lng:point[1]};},getPopup(){return {getElement:()=>({querySelector:()=>this.popup})};},openPopup(){this.opened=true;return this;}})},makeEventIcon:()=>({}),escapeHtml:value=>String(value ?? ''),statusLabelForEvent:ev=>ev.is_closed?'ukončená':'aktivní',formatDate:value=>String(value || ''),formatDuration:value=>String(value ?? '—'),liveDurationForEvent:()=>42,fitEventMap:()=>{}};
 vm.createContext(context);vm.runInContext(render,context);return {context,layer,summary};
}
const rows=[{id:'a',title:'First',city_text:'Beroun',lat:49.9638,lon:14.072,geo_reliable:true,geo_label:'Přibližná poloha – střed obce'},{id:'b',title:'Second',city_text:'Beroun',lat:49.9638,lon:14.072,geo_reliable:true,is_closed:true},{id:'unknown',lat:50.1073,lon:14.725,geo_reliable:false}];
test('actual map renderer groups legitimate points and never renders rejected district fallback',()=>{
 const {context,layer,summary}=setup();context.renderMap(rows);assert.equal(layer.markers.length,1);assert.match(layer.markers[0].html,/First/);assert.match(layer.markers[0].html,/Second/);assert.match(layer.markers[0].html,/střed obce/);assert.match(summary.textContent,/2 na mapě · 0 přesných · 2 přibližných · 1 bez zobrazené polohy/);
});
test('automatic map refresh preserves open group and its scroll position; filters close removed group',()=>{
 const {context,layer}=setup();context.renderMap(rows);layer.markers[0].openPopup();layer.markers[0].popup.scrollTop=123;
 context.renderMap(rows);assert.equal(layer.markers[0].opened,true);assert.equal(layer.markers[0].popup.scrollTop,123);
 context.renderMap([rows[2]]);assert.equal(layer.markers.length,0);
});

test('map popup labels source update separately and never substitutes pubDate for unknown start',()=>{
 const {context,layer}=setup();context.renderMap([{...rows[0],pub_date:'2026-09-17T14:30:00Z',source_updated_at:'2026-09-17T14:30:00Z',start_time_iso:null,time_label:'Poslední aktualizace zdroje'}]);
 assert.match(layer.markers[0].html,/Poslední aktualizace zdroje: 2026-09-17T14:30:00Z/);
 assert.ok(!layer.markers[0].html.includes('Začátek: 2026-09-17T14:30:00Z'));
});


test('regional coverage distinguishes empty data, partial sources and closed-only sources',()=>{
 const {context}=setup();
 context.mapCoverageById.set('plzensky',{label:'Plzeňský kraj',coverage:'closed',lastSuccessAt:null});
 context.mapCoverageById.set('praha',{label:'Praha',coverage:'selected',lastSuccessAt:1796716800000});
 assert.equal(context.regionAwaitingFirstEsp('plzensky'),true);
 assert.match(context.mapCoverageText('plzensky'),/jen ukončené zásahy.*první přenos z ESP/);
 assert.equal(context.regionAwaitingFirstEsp('praha'),false);
 assert.match(context.mapCoverageText('praha'),/ne úplný seznam výjezdů HZS.*Poslední přenos z ESP/);
});

test('HZS precision filter renders only documented non-sensitive coordinates',()=>{
 const {context,layer,summary}=setup(true);
 context.renderMap([
  {...rows[0],lat:49.97,geo_precision:'exact',title:'Doložený bod'},
  {...rows[1],geo_precision:'municipality',title:'Střed obce'},
  {...rows[2],lat:49.97,geo_reliable:true,geo_precision:'exact',title:'Transport pacienta'}
 ]);
 assert.equal(layer.markers.length,1);
 assert.match(layer.markers[0].html,/Doložený bod/);
 assert.doesNotMatch(layer.markers[0].html,/Transport pacienta|Střed obce/);
 assert.match(summary.textContent,/1 přesných/);
});
