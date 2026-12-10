const {test}=require('node:test');
const assert=require('node:assert/strict');
const {routeAlert}=require('./route-alert.cjs');
const now=Date.parse('2026-12-10T20:20:00Z');
const sample={source:'stredocesky',id:'RSS_FEED_208606',is_jpo_event:true,is_closed:false,normalized_status:'active',first_seen_at:'2026-12-10T20:19:05Z',pub_date:'2026-12-10T20:17:15Z',district_text:'okres Praha-východ'};
test('known event goes to its exact region and district',()=>assert.deepEqual(routeAlert(sample, now),['fwcz_new_stredocesky','fwcz_new_stredocesky_praha_vychod']));
test('missing or conflicting district sends only to confirmed region',()=>{
  for(const d of ['', 'Děčín', 'Praha']) assert.deepEqual(routeAlert({...sample,district_text:d},now),['fwcz_new_stredocesky']);
});
for(const [name,override] of Object.entries({
  archive:{pub_date:'2026-12-09T20:20:00Z'},
  unknownTime:{pub_date:null},
  future:{pub_date:'2026-12-10T20:21:00Z'},
  closed:{is_closed:true},
  ambiguous:{normalized_status:'unknown'},
  stale:{source_record_unavailable:true},
  selectedMunicipal:{source:'praha'},
  closedOnlyFeed:{source:'plzensky'},
  trafficNews:{is_jpo_event:false},
  invalidId:{id:'https://test.example'},
})) test('skips '+name,()=>assert.deepEqual(routeAlert({...sample,...override},now),[]));
