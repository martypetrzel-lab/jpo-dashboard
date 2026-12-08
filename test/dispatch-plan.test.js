import test from 'node:test';
import assert from 'node:assert/strict';
import {selectDispatchPlan} from '../dispatch-plan.js';

const reported={event_type:'fire',source:'jihomoravsky',city_text:'Strážnice',district_text:'Hodonín',
  first_seen_at:'2026-12-08T07:15:00Z',responding_units:[]};

test('plans supplement public details without suggesting confirmed responding units',()=>{
  const base=selectDispatchPlan(reported);
  assert.equal(base.kind,'baseline_only');
  assert.equal(base.grade,'I.');
  assert.deepEqual(base.units,['Strážnice','HS Veselí nad Moravou','Petrov (HO)','Vnorovy']);
  assert.ok(base.source.url.endsWith('#page=88'));
  const verified=selectDispatchPlan({...reported,verified_alarm_level:2});
  assert.equal(verified.kind,'verified_alarm_grade');
  assert.equal(verified.grade,'II.');
  assert.ok(verified.units.includes('Veselí nad Moravou'));
  assert.equal(selectDispatchPlan({...reported,responding_units:['JPO uvedená HZS']}),null);
  assert.equal(selectDispatchPlan({...reported,event_type:'traffic'}),null);
  assert.equal(selectDispatchPlan({...reported,event_type:'rescue'}),null);
  assert.equal(selectDispatchPlan({...reported,first_seen_at:'2024-12-08T07:15:00Z'}).kind,'reference');
  assert.equal(selectDispatchPlan({...reported,verified_alarm_level:4}).kind,'reference');
});
test('district and named part must match; regional Nařízení is a reference, never invented assignments',()=>{
  const event={...reported,source:'ustecky',city_text:'Rumburk',district_text:'Děčín',verified_alarm_level:3};
  assert.equal(selectDispatchPlan(event).kind,'reference');
  assert.equal(selectDispatchPlan({...event,city_part:'Rumburk 2'}).kind,'reference');
  const matched=selectDispatchPlan({...event,city_part:'Rumburk 1'});
  assert.equal(matched.kind,'verified_alarm_grade');
  assert.ok(matched.units.includes('Chřibská'));
  assert.equal(selectDispatchPlan({...reported,district_text:'Blansko'}).kind,'reference');
  assert.equal(selectDispatchPlan({...reported,source:'pardubicky'}).kind,'reference');
});

test('Pardubický public first degree is matched by municipality and district, never used for a recorded higher grade',()=>{
  const event={...reported,source:'pardubicky',city_text:'Holice',district_text:'Pardubice'};
  const plan=selectDispatchPlan(event);
  assert.equal(plan.kind,'baseline_only');
  assert.deepEqual(plan.units,['HS Holice','Holice','Ostřetín','Dolní Roveň']);
  assert.match(plan.source.url,/pardubice\.eu\/.+#page=7$/);
  assert.equal(selectDispatchPlan({...event,district_text:'Chrudim'}).kind,'reference');
  assert.equal(selectDispatchPlan({...event,alarm_level:2}).kind,'reference');
  assert.equal(selectDispatchPlan({...event,subtype:'požár na dálnici',place_text:'D35'}).kind,'reference');
  assert.equal(selectDispatchPlan({...event,alarm_level:3,editorial_alarm:{level:1}}).kind,'verified_alarm_grade');
  const city={...event,city_text:'Pardubice',city_part:'Bílé Předměstí'};
  assert.deepEqual(selectDispatchPlan(city).units,['CHS Pardubice','Sezemice','Staré Hradiště']);
  assert.equal(selectDispatchPlan({...city,responding_units:['HZS uvedená jednotka']}),null);
});

test('Vysočina uses a uniform municipal assignment or a verified matching part; ambiguous places remain references',()=>{
  const event={...reported,source:'vysocina',city_text:'Babice',district_text:'Třebíč'};
  assert.equal(selectDispatchPlan(event).kind,'reference');
  const assignment=selectDispatchPlan({...event,city_part:'Bolíkovice'});
  assert.equal(assignment.kind,'baseline_only');
  assert.deepEqual(assignment.units,['Stanice Moravské Budějovice','Čáslavice','Lesonice','Babice']);
  assert.match(assignment.source.url,/#page=22$/);
  assert.equal(selectDispatchPlan({...event,city_part:'Babice',alarm_level:3}).kind,'reference');
  assert.equal(selectDispatchPlan({...event,city_part:'Neznámá část'}).kind,'reference');
  assert.equal(selectDispatchPlan({...event,city_text:'Arnolec',district_text:'Jihlava'}).units[0],'stanice Polná');
  assert.equal(selectDispatchPlan({...event,city_part:'Babice',reported_at:'2019-12-01T10:00:00Z'}).kind,'reference');
});

test('official municipal annexes support targeted Středočeský details without presenting them as responding units',()=>{
  const base={...reported,source:'stredocesky',city_text:'Osov',district_text:'Beroun',alarm_level:3};
  assert.equal(selectDispatchPlan(base).kind,'reference');
  const osov=selectDispatchPlan({...base,editorial_alarm:{level:1}});
  assert.equal(osov.grade,'I.');
  assert.deepEqual(osov.units,['HS Hořovice','HS Dobříš','JSDH Osov','JSDH Hostomice']);
  assert.ok(osov.source.url.endsWith('#page=4'));
  const nehvizdy=selectDispatchPlan({...base,city_text:'Nehvizdy',district_text:'Praha-východ',alarm_level:4});
  assert.equal(nehvizdy.grade,'zvláštní');
  assert.ok(nehvizdy.source.url.endsWith('/10302'));
  assert.ok(nehvizdy.units.includes('HS Milovice'));
});
