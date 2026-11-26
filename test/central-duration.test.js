import test from 'node:test';
import assert from 'node:assert/strict';
import {annotateEventTime,durationForEvent} from '../time-model.js';
import '../public/event-utils.js';
test('only Central Bohemia has duration, including manual and running records',()=>{
 const now=Date.parse('2026-11-26T12:00:00Z');
 const row={observation_model_version:1,registration_was_open:true,registered_at:'2026-11-26T11:00:00Z',is_closed:false};
 assert.equal(durationForEvent({...row,source:'stredocesky'},now),60);
 assert.equal(FireWatchData.durationText({...row,source:'stredocesky'},now),'≈ 01:00:00');
 for(const source of ['praha','pardubicky'])for(const extra of [{},{is_closed:true,closed_observed_at:'2026-11-26T11:30:00Z'},{duration_source:'manual',duration_min:30,source_kind:'manual'}]){
  const event={...row,...extra,source};
  assert.equal(durationForEvent(event,now),null);
  assert.equal(annotateEventTime(event,now).duration_seconds,null);
  assert.equal(annotateEventTime(event,now).duration_min,null);
  assert.equal(FireWatchData.durationText(event,now),'—');
  assert.equal(FireWatchData.duration(event,now),null);
 }
});
