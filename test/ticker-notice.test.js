import test from 'node:test';
import assert from 'node:assert/strict';
import {parseTickerNotice,readTickerNotice} from '../ticker-notice.js';
const now=Date.parse('2026-12-21T08:30:00Z');

test('saving normalizes text, bounds duration, and automatically expires',()=>{
  const body={enabled:true,text:'  Zdroje   s omezením.\n  ',hours:24};
  const row=parseTickerNotice(body,now);
  assert.deepEqual(row,{text:'Zdroje s omezením.',until:'2026-12-22T08:30:00.000Z'});
  const stored=JSON.stringify(row);
  assert.equal(readTickerNotice(stored,now).active,true);
  assert.equal(readTickerNotice(stored,now+86400000).active,false);
  for(const invalid of [{...body,hours:'24'},{...body,hours:100},{...body,text:'z'.repeat(181)},{...body,text:'  '},{}])
    assert.equal(parseTickerNotice(invalid,now),null);
});

test('withdrawing suppresses the initial notice and invalid stored data stays hidden',()=>{
  assert.equal(readTickerNotice(null,now).active,true);
  assert.equal(readTickerNotice(null,now+86400000).active,false);
  assert.equal(readTickerNotice(JSON.stringify(parseTickerNotice({enabled:false},now)),now).active,false);
  assert.equal(readTickerNotice('broken',now).active,false);
});
