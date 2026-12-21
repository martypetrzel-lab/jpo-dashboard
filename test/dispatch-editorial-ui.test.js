import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('editorial controls become visible for the confirmed admin role and hide again on logout',()=>{
  const read=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
  assert.match(read('index.html'),/<details class="reportAuthorControls" id="dispatchStoryAdmin" hidden>/);
  assert.match(read('index.html'),/dispatch-stories\.js\?v=news-months-1/);
  const admin={hidden:true,open:false,addEventListener(){}};
  const queue={child:'draft',replaceChildren(){this.child=null;}};
  const context={window:{},Intl,URLSearchParams,location:{search:""},document:{getElementById(id){
    if(id==='dispatchStoryAdmin')return admin;
    if(id==='dispatchStoryQueue')return queue;
    if(id.startsWith('hzs'))return null;
    return {addEventListener(){}};
  }}};
  runInNewContext(read('dispatch-stories.js'),context);
  context.window.FireWatchStories.auth(false);
  assert.equal(admin.hidden,true);
  context.window.FireWatchStories.auth(true);
  assert.equal(admin.hidden,false);
  admin.open=true;
  queue.child='draft';
  context.window.FireWatchStories.auth(false);
  assert.equal(admin.hidden,true);
  assert.equal(admin.open,false);
  assert.equal(queue.child,null);
  assert.match(read('app.js'),/window\.FireWatchStories\?\.auth\(isAdmin\)/);
});

test('official follow-up labels last confirmed and historical alarm levels separately',()=>{
  const read=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
  assert.match(read('app.js'),/Nejvyšší vyhlášený stupeň/);
  assert.match(read('app.js'),/Poslední potvrzený stupeň podle HZS/);
  assert.match(read('dispatch-stories.js'),/Poslední potvrzený HZS/);
  assert.match(read('dispatch-stories.js'),/Odstranit příspěvek/);
  assert.match(read('dispatch-stories.js'),/window\.confirm/);
});

test('news archive groups by Prague month, opens the latest and keeps edited stories compact',()=>{
  const read=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8');
  assert.match(read('dispatch-stories.js'),/monthKey=new Intl.DateTimeFormat\('sv-SE',\{year:'numeric',month:'2-digit',timeZone:'Europe\/Prague'/);
  assert.match(read('dispatch-stories.js'),/initiallyOpen&&key===months.keys\(\).next\(\).value/);
  assert.match(read('dispatch-stories.js'),/appendMonths\(hzsList,entries,hzsMonths\)/);
  assert.match(read('dispatch-stories.js'),/appendMonths\(list,entries,editorialMonths\)/);
  assert.match(read('dispatch-stories.js'),/noticeSection.open=true;noticeAnchorUsed=true/);
  assert.match(read('interface.css'),/@media\(max-width:680px\).*grid-template-columns:minmax\(0,1fr\)/);
});
