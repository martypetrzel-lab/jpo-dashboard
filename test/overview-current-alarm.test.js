import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../public/event-utils.js';

const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const range=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)+1));
function harness() {
 const nodes={
  eventsTbody:{children:[],appendChild(row){this.children.push(row);}},
  eventsMobileList:{},eventsTableCountInfo:{},majorEventsSummary:{},majorEventsList:{},
  fwMajor:{dataset:{},label:{},querySelector(){return this.label;}},
  mapIncidentsList:{querySelectorAll:()=>[]},mapIncidentsCount:{},mapMoreIncidents:{}
 };
 const context={
  document:{getElementById:id=>nodes[id],querySelectorAll:()=>[],createElement:()=>({dataset:{},classList:{add(){}}})},
  FireWatchData,escapeHtml:v=>String(v??'').replaceAll('<','&lt;').replaceAll('>','&gt;'),
  typeMeta:()=>({emoji:'🔥',label:'Požár'}),formatDate:()=>'',durationHtml:()=>'',statusEmoji:()=>'',isCurrentUserAdmin:()=>false,
  regionAwaitingFirstEsp:()=>false,mapCoverageById:new Map(),activeDistrictFilter:'',
  latestEventsSource:'',getEventsTableLimit:()=>100,syncAdminVisibility:()=>{},
  mapIncidentsPageSize:16,mapEventsById:new Map(),getFiltersFromUi:()=>({source:'stredocesky'})
 };
 vm.createContext(context);
 vm.runInContext(range('function isImportantCarryoverEvent','let latestSourceStatus')+
  range('function updateMapFocusedIncidentRow','function wireMapWorkbench'),context);
 return {context,nodes};
}
const osov={id:'osov',title:'Požár skladu v Osově',city_text:'Osov',source:'stredocesky',
 event_type:'fire',status_source:'explicit_open',alarm_level:3,alarm_level_text:'III. stupeň poplachu',is_major_event:true,
 editorial_alarm:{level:1,label:'I. stupeň',url:'https://example.test/press',published_at:'2026-12-08'}};

test('Přehled/Výjezdy show the confirmed lower grade on desktop and mobile, but leave status and major classification intact',()=>{
 const {context,nodes}=harness();
 context.renderTable([osov]);
 for(const html of [nodes.eventsTbody.children[0].innerHTML,nodes.eventsMobileList.innerHTML]){
  assert.match(html,/alarm-low[^>]*>[^<]*I\. stupeň · nejvýše III\./);
  assert.match(html,/Poslední potvrzený stupeň podle HZS/);
  assert.match(html,/probíhá zásah/);
 }
 assert.equal(osov.alarm_level,3);
 assert.equal(osov.is_major_event,true);
});
test('live banner links to a current major incident and clears the target on closure',()=>{
 const {context,nodes}=harness();
 context.renderMajorEvents([{...osov,title:'Osov <test>'}]);
 assert.equal(nodes.fwMajor.hidden,false);
 assert.equal(nodes.fwMajor.dataset.eventId,osov.id);
 assert.equal(nodes.fwMajor.label.textContent,'Osov <test> · I. stupeň');
 context.renderMajorEvents([{...osov,is_closed:true}]);
 assert.equal(nodes.fwMajor.hidden,true);
 assert.equal(nodes.fwMajor.dataset.eventId,'');
 assert.equal(nodes.fwMajor.label.textContent,'');
});
test('mobile incident cards render duration only for Central Bohemia',()=>{
 const {context}=harness();
 context.durationHtml=()=>'<time>00:05:28</time>';
 assert.match(context.eventMobileCardHtml(osov),/<time>/);
 for(const source of ['praha','pardubicky','vysocina']){
  assert.doesNotMatch(context.eventMobileCardHtml({...osov,source}),/<time>/);
 }
});
test('historical significant-event card and counts retain explicitly labeled recorded peak',()=>{
 const {context,nodes}=harness();
 context.renderMajorEvents([osov]);
 assert.match(nodes.majorEventsSummary.innerHTML,/Nejvyšší: III\.<\/span><b>1/);
 assert.match(nodes.majorEventsList.innerHTML,/alarm-major[^>]*>[^<]*Nejvyšší: III\. stupeň poplachu/);
 assert.doesNotMatch(nodes.majorEventsList.innerHTML,/nejvýše/);
});
test('map list uses the same displayed current alarm; invalid or missing editor evidence does not override peak',()=>{
 const {context,nodes}=harness();
 context.renderMapIncidents([osov]);
 assert.match(nodes.mapIncidentsList.innerHTML,/I\. stupeň · nejvýše III\./);
 assert.match(context.alarmLevelBadge({...osov,editorial_alarm:{level:7,label:'chybné'}}),/III\. stupeň poplachu/);
 assert.match(context.alarmLevelBadge({...osov,editorial_alarm:null}),/III\. stupeň poplachu/);
 assert.match(context.alarmLevelBadge({...osov,editorial_alarm:{level:1,label:'<test>'}}),/&lt;test&gt;/);
});

test('unknown alarm displays I. as an explicit display default on desktop, mobile, map and detail, without changing peak',()=>{
 const {context,nodes}=harness();
 const missing={...osov,alarm_level:0,alarm_level_text:null,editorial_alarm:null,is_major_event:false};
 context.renderTable([missing]);
 context.renderMapIncidents([missing]);
 for(const html of [nodes.eventsTbody.children[0].innerHTML,nodes.eventsMobileList.innerHTML,nodes.mapIncidentsList.innerHTML]){
  assert.match(html,/alarm-low[^>]*>I\. stupeň \(výchozí\)/);
  assert.match(html,/zdroj stupeň poplachu neuvádí/);
 }
 assert.equal(context.missingAlarmDisplayText(missing),'I. stupeň (výchozí)');
 assert.match(source,/eventDetailLine\([^\r\n]* : missingAlarmDisplayText\(ev\)\)/);
 assert.equal(context.alarmLevelBadge(missing,'peak'),'');
 assert.equal(context.alarmNumber(missing),0);
 assert.equal(missing.alarm_level,0);
 for(const [level,label] of [[1,'I. stupeň'],[2,'II. stupeň'],[3,'III. stupeň'],[4,'Zvláštní stupeň']]){
  const confirmed=context.alarmLevelBadge({...missing,alarm_level:level});
  assert.ok(confirmed.includes(label));
  assert.doesNotMatch(confirmed,/výchozí/);
 }
 assert.match(context.alarmLevelBadge({...missing,editorial_alarm:{level:2}}),/II\. stupeň/);
 assert.match(context.alarmLevelBadge({...missing,alarm_level:9}),/I\. stupeň \(výchozí\)/);
 assert.match(context.alarmLevelBadge({...missing,is_jpo_event:false}),/Nevztahuje se/);
});
