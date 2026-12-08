import test from 'node:test';
import assert from 'node:assert/strict';
import {annotateEventGeo,publicEventGeo,cacheKey,eventLocation} from '../geocoding.js';

const old={source:'pardubicky',city_text:'Svitavy',district_text:'Svitavy',place_text:'Zadní',
  lat:49.7808,lon:16.4778,geo_precision:'exact',geo_source:'nominatim'};
old.geo_context_key=cacheKey(eventLocation(old)).replace(/^v4\|/,'v3|');

test('legacy point remains usable for diagnostics only; map gets an independent municipal point',()=>{
  assert.equal(annotateEventGeo(old).geo_failure_reason,'legacy_address_match');
  const publicRow=publicEventGeo(old);
  assert.deepEqual([publicRow.lat,publicRow.lon],[49.75597,16.46834]);
  assert.equal(publicRow.geo_source,'cuzk_ruian_reference');
  assert.equal(publicRow.geo_precision,'municipality');
  assert.equal(publicRow.geo_reliable,true);
  assert.equal(publicRow.geo_context_key,null);
  assert.equal(old.lat,49.7808);
});
test('unknown, ambiguous or mismatched municipalities do not gain any points',()=>{
  for(const [city,district] of [['Nedohledané město',''],['Biskupice',''],['Svitavy','Chrudim']]){
    const row=publicEventGeo({...old,city_text:city,district_text:district});
    assert.equal(row.lat,null);
    assert.equal(row.geo_reliable,false);
  }
  assert.equal(publicEventGeo({...old,city_text:'Biskupice',district_text:'Chrudim'}).geo_reliable,true);
});
test('missing Pardubický GPS and recognized Prague district use official coarse references',()=>{
  const bosin=publicEventGeo({source:'pardubicky',city_text:'Bošín',district_text:'Ústí nad Orlicí'});
  assert.equal(bosin.geo_reliable,true);
  assert.equal(bosin.geo_precision,'municipality');
  const praha=publicEventGeo({source:'praha',city_text:'Praha 11'});
  assert.equal(praha.geo_reliable,true);
  assert.equal(praha.geo_precision,'district');
  assert.equal(publicEventGeo({source:'praha',city_text:'Praha 23'}).geo_reliable,false);
});
test('medical transport never publishes its old exact coordinates or address fields',()=>{
  const row=publicEventGeo({...old,city_text:'Chrudim',district_text:'Chrudim',
    subtype:'Transport pro převozovou službu',place_text:'Radoušova',street:'Radoušova',
    address_text:'Radoušova 1',geo_source:'manual',geo_verified:true});
  assert.deepEqual([row.lat,row.lon],[49.95114,15.79564]);
  assert.equal(row.geo_precision,'municipality');
  assert.equal(row.address_text,null);
  assert.equal(row.place_text,null);
  assert.equal(row.street,null);
});
test('new trusted exact and official geometry are not replaced with area points',()=>{
  const trusted=publicEventGeo({...old,geo_context_key:cacheKey(eventLocation(old))});
  const official=publicEventGeo({...old,geo_source:'regional_public_source'});
  assert.equal(trusted.geo_precision,'exact');
  assert.equal(official.geo_precision,'exact');
  assert.equal(official.lat,old.lat);
});
