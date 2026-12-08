import test from "node:test";
import assert from "node:assert/strict";
import { buildRegionComparison } from "../server.js";

const row = (source, patch={}) => ({
  source, region: source === "praha" ? "Hlavní město Praha" : source === "pardubicky" ? "Pardubický kraj" : "Středočeský kraj",
  event_region: source === "praha" ? "Hlavní město Praha" : source === "pardubicky" ? "Pardubický kraj" : "Středočeský kraj",
  pub_date: "2026-09-21T10:00:00Z", event_type: "fire", is_jpo_event: true,
  is_closed: false, status_source: "explicit_open", city_text: "Test", lat: null, lon: null,
  ...patch
});

test("regional comparison keeps JPO incidents separate from Prague utilities", () => {
  const rows = [
    row("stredocesky"),
    row("praha", {event_type:"utility_water", is_jpo_event:false}),
    row("praha", {event_type:"traffic", is_jpo_event:true}),
    row("pardubicky", {is_closed:true,status_source:"explicit_closed",district_text:"Ústí nad Orlicí"})
  ];
  const result = buildRegionComparison(rows, [], {start:"2026-09-21",end:"2026-09-22T00:00:00Z",sourceStatus:{}});
  assert.equal(result.period.end,"2026-09-21");
  assert.equal(result.period.end_exclusive,"2026-09-22T00:00:00Z");
  const praha = result.regions.find(r=>r.source==="praha");
  assert.equal(praha.all.total,2);
  assert.equal(praha.all.other,1);
  assert.equal(praha.jpo.total,1);
  assert.equal(praha.station_data_available,false);
});

test("regional comparison reports unknown state and avoids fake station zeroes", () => {
  const result=buildRegionComparison([row("pardubicky",{status_source:"unknown"})],[],{start:"2026-09-21",end:"2026-09-22T00:00:00Z",sourceStatus:{pardubicky:"2026-09-21T11:00:00Z"}});
  const region=result.regions.find(r=>r.source==="pardubicky");
  assert.equal(region.all.unknown,1);
  assert.equal(region.station_data_available,false);
  assert.equal("station_count" in region,false);
  assert.equal(region.last_successful_import,"2026-09-21T11:00:00.000Z");
});

test('all seven connected sources, including not-yet-heard ESP sources, have honest coverage',()=>{
 const result=buildRegionComparison([row('plzensky',{is_closed:true,normalized_status:'completed'})],[],{
   start:'2026-09-21',end:'2026-09-22T00:00:00Z',now:new Date('2026-09-22T11:10:00Z'),
   sourceStatus:{plzensky:{first:'2026-09-21T03:00:00Z',last:'2026-09-22T11:00:00Z',currentDays:1}}});
 assert.equal(result.regions.length,7);
 const get=source=>result.regions.find(r=>r.source===source);
 assert.equal(get('plzensky').coverage,'closed');
 assert.equal(get('plzensky').source_freshness,'fresh');
 assert.equal(get('plzensky').all.total,1);
 assert.equal(get('plzensky').all.open,null);
 assert.equal(get('plzensky').all.closed,1);
 assert.equal(get('praha').coverage,'selected');
 assert.equal(get('vysocina').data_state,'awaiting_esp');
 assert.equal(get('vysocina').all.total,null);
 assert.equal(get('vysocina').all.change_percent,null);
 assert.equal(get('vysocina').has_period_data,false);
});

test('zero means observed zero, partial no-record periods remain unavailable',()=>{
 const options={start:'2026-09-20',end:'2026-09-22T00:00:00Z',now:new Date('2026-09-22T12:15:00Z'),
   sourceStatus:{vysocina:{last:'2026-09-21T11:00:00Z',currentDays:2,previousDays:2},
     jihomoravsky:{last:'2026-09-21T11:00:00Z',currentDays:1,previousDays:2}}};
 const [full,partial]=['vysocina','jihomoravsky'].map(source=>
  buildRegionComparison([],[row(source)],options).regions.find(r=>r.source===source));
 assert.equal(full.all.total,0);
 assert.equal(full.all.change_percent,-100);
 assert.equal(full.source_freshness,'stale');
 assert.equal(full.comparison_available,true);
 assert.equal(partial.all.total,null);
 assert.equal(partial.all.change_percent,null);
 assert.equal(partial.data_state,'no_period_data');
});

test('a current day suppresses trends and records retain report time, not update time',()=>{
 const event=row('ustecky',{source_updated_at:'2026-09-23T09:00:00Z',normalized_status:'unknown'});
 const result=buildRegionComparison([event],[event],{
   start:'2026-09-21',end:'2026-09-22T00:00:00Z',now:new Date('2026-09-21T11:00:00Z'),
   sourceStatus:{ustecky:{last:'2026-09-21T11:00:00Z',currentDays:1,previousDays:1}}});
 const region=result.regions.find(r=>r.source==='ustecky');
 assert.deepEqual(region.all.days,[{day:'2026-09-21',count:1}]);
 assert.equal(region.all.unknown,1);
 assert.equal(region.all.change_percent,null);
 assert.equal(region.comparison_available,false);
});
