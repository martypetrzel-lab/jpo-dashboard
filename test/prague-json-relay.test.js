import test from 'node:test';
import assert from 'node:assert/strict';
import {parseEspRegionFeed,parsePrahaPublicJson} from '../esp-regions.js';

const sample={
  id:'e5198ff2c79a4b838bc876d7355726a9',groupType:'OSKS_ACTUALITY',
  publication:{date:'2026-12-07T13:08:20.7445299+01:00',private:false,publicationType:'PUBLIC_PUBLISHED'},
  relativeUrl:'udalost_7_12_2026',validSince:'2026-12-07T11:11:34.4167072+01:00',
  validUntil:'2026-12-07T13:07:00.0000000+01:00',
  title:'Porucha vodovodu v Praze 6 - ukončeno',description:'<p>Oprava hotová.</p><script>hidden</script>'
};
const raw=items=>JSON.stringify({events:items,totalCount:2930});
test('Praha municipal public JSON uses same Atom identity, a plain text summary, and source timestamps',()=>{
 const [e]=parseEspRegionFeed('praha',raw([sample]),new Date('2026-12-08T07:32:00Z'));
 assert.equal(e.id,'praha:urn:uuid:e5198ff2-c79a-4b83-8bc8-76d7355726a9');
 assert.equal(e.sourceUrl,'https://bezpecnost.praha.eu/udalosti/udalost_7_12_2026');
 assert.equal(e.pubDate,'2026-12-07T10:11:34.416Z');
 assert.equal(e.sourceUpdatedAt,'2026-12-07T12:08:20.744Z');
 assert.equal(e.description,'Oprava hotová.');
 assert.equal(e.isClosed,true);
 const [unknown]=parsePrahaPublicJson(raw([{...sample,title:'Oznámení města'}]));
 assert.equal(unknown.isClosed,false);
 assert.equal(unknown.statusSource,'source_estimated_unknown');
});
test('old, private, unofficial, invalid and unsafe Prague entries cannot become live ingestion',()=>{
 assert.deepEqual(parseEspRegionFeed('praha',raw([sample]),new Date('2026-12-09T08:00:00Z')),[]);
 const bad=[{...sample,publication:{...sample.publication,private:true}},
   {...sample,groupType:'OTHER'},{...sample,relativeUrl:'//outside.example/'},{...sample,id:'bad'}];
 assert.equal(parsePrahaPublicJson(raw(bad)),null);
 assert.equal(parsePrahaPublicJson('invalid'),null);
});
