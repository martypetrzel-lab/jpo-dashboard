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
