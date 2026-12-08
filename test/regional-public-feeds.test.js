import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRegionalDispatchFeed as parse,regionalDispatchSources as sources} from '../regional-public-feeds.js';
const now=new Date('2026-12-08T08:00:00Z');
const event={id:423394061,casOhlaseni:'2026-12-08T08:32:43',casVzniku:null,stavId:420,typId:3500,podtypId:3501,
  kraj:{id:108,nazev:'Vysočina'},okres:{id:3304,nazev:'Pelhřimov'},obec:'Humpolec',gis1:683761,gis2:1112018};
const data=(...events)=>JSON.stringify(events);
test('verified sources and exact wall time; converts published coordinates',()=>{
 const [row]=parse('vysocina',data(event),now);
 assert.equal(row.reportedAt,'2026-12-08T07:32:43.000Z');
 assert.equal(row.sourceUrl,sources.vysocina.sourceUrl);
 assert.equal(row.externalId,'423394061');
 assert.equal(row.cityText,'Humpolec');
 assert.equal(row.status,'active');
 assert.ok(Math.abs(row.lat-49.54135)<.002);
 assert.ok(Math.abs(row.lon-15.35959)<.002);
 assert.equal(row.endTimeIso,undefined);
});
test('honors explicit UTC and closure, excludes interregional aid',()=>{
 const [row]=parse('jihomoravsky',data({...event,kraj:{id:116},casOhlaseni:'2026-12-08T06:51:27.000Z',stavId:510},event),now);
 assert.equal(row.reportedAt,'2026-12-08T06:51:27.000Z');
 assert.equal(row.status,'completed');
 assert.equal(row.endTimeIso,undefined);
});
test('skips stale, future and nonexistent spring clock times without guessing closure',()=>{
 assert.deepEqual(parse('vysocina',data({...event,casOhlaseni:'2026-12-01T10:00:00'}, {...event,casOhlaseni:'2026-12-09T10:00:00'}),now),[]);
 assert.deepEqual(parse('vysocina',data({...event,casOhlaseni:'2026-03-29T02:11:00'}),new Date('2026-03-29T04:00:00Z')),[]);
 const [summer]=parse('vysocina',data({...event,casOhlaseni:'2026-07-01T10:00:00',stavId:998}),new Date('2026-07-01T09:00:00Z'));
 assert.equal(summer.reportedAt,'2026-07-01T08:00:00.000Z');
 assert.equal(summer.status,'unknown');
});
test('distinguishes malformed payload, unsupported region and successful empty result',()=>{
 assert.equal(parse('vysocina','<html>',now),null);
 assert.equal(parse('vysocina',data({unrelated:1}),now),null);
 assert.equal(parse('nepodporovany','[]',now),null);
 assert.deepEqual(parse('vysocina','[]',now),[]);
});

test('closed-only Plzeň filters non-closure and converts string coordinates',()=>{
 const plzen={...event,kraj:{id:43},obec:'Plzeň',gis1:'820215',gis2:'1070009'};
 assert.equal(sources.plzensky.coverage,'closed');
 assert.deepEqual(parse('plzensky',data(plzen),now),[]);
 const [row]=parse('plzensky',data({...plzen,stavId:510}),now);
 assert.equal(row.status,'completed');
 assert.ok(Math.abs(row.lat-49.74767)<.002);
 assert.ok(Math.abs(row.lon-13.40821)<.002);
 const [noCoords]=parse('plzensky',data({...plzen,stavId:510,gis1:null}),now);
 assert.equal(noCoords.lat,undefined);
});
