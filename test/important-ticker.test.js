import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {selectImportantTicker,startImportantTicker} from '../public/important-ticker.js';

const now=Date.parse('2026-12-11T12:00:00Z'), past=(minutes)=>new Date(now-minutes*60000).toISOString();
const notice={id:'verified_notice',sourceKind:'firewatch_notice',title:'Informace o dostupnosti',source_published_at:past(15),tickerUntil:past(-20)};
const active={id:'RSS_FEED_100',source:'stredocesky',is_jpo_event:true,is_closed:false,normalized_status:'active',status_source:'explicit_open',alarm_level:2,event_type:'fire',city_text:'Město',esp_observed_at:past(1),reported_at:past(30)};

test('ticker prioritizes current verified notices and shows a privacy-minimized active alarm',()=>{
  const results=selectImportantTicker([notice,notice],[{...active,title:'Přesná adresa',street:'Soukromá'}],now);
  assert.equal(results.length,2);
  assert.equal(results[0].href,'/?view=dispatchStories&notice=verified_notice');
  assert.match(results[1].href,/view=events&day=all&status=open&source=stredocesky/);
  assert.equal(results[1].title,'Požár · Město');
  assert.equal(results[1].label,'II. stupeň');
  assert.doesNotMatch(JSON.stringify(results),/Soukromá|Přesná adresa/);
});

test('excludes expired notices, external news, unconfirmed, stale and downgraded events',()=>{
  const news=[{...notice,tickerUntil:past(1)},{...notice,sourceKind:'scrape'},{...notice,source_published_at:past(-1)},{...notice,id:'javascript:x'}];
  const events=[{...active,is_closed:true},{...active,normalized_status:'unknown'},{...active,status_source:'source_estimated_open'},{...active,esp_observed_at:past(61)},
    {...active,editorial_alarm:{level:1}},{...active,source:'praha'},{...active,closure_inferred:true},{...active,manual_status_override:'active'},
    {...active,source_record_unavailable:true},{...active,is_jpo_event:false},{...active,reported_at:past(1441)},{...active,alarm_level:0}];
  assert.deepEqual(selectImportantTicker(news,events,now),[]);
});

test('ticker renders links once, pauses by button, and hides when sources go empty',async()=>{
  const make=(tag='')=>({
    tag,dataset:{},hidden:true,children:[],handlers:{},style:{setProperty(){}},
    setAttribute(k,v){this[k]=v;},addEventListener(k,v){this.handlers[k]=v;},querySelector(){return this.span??={};},
    append(...x){this.children.push(...x);},replaceChildren(...x){this.children=x;}
  });
  const ids=['importantTicker','importantTickerItems','importantTickerCopies','importantTickerPause'];
  const nodes=Object.fromEntries(ids.map(k=>[k,make()]));
  const doc={hidden:false,getElementById:k=>nodes[k],createElement:make,addEventListener(){}};
  const calls=[];
  let withNotice=true, refresh;
  const real=Date.now();
  const live={...notice,source_published_at:new Date(real-1000).toISOString(),tickerUntil:new Date(real+60000).toISOString(),title:'<b>Provoz</b>'};
  const win={setTimeout,clearTimeout,setInterval:fn=>{refresh=fn;},sessionStorage:{getItem:()=>null,setItem(){}},
    async fetch(path,options){
      calls.push({path,options});return {ok:true,json:async()=>({ok:true,items:withNotice&&path==='/api/hzs-news'?[live]:[]})};
    }};
  startImportantTicker(doc,win);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes.importantTicker.hidden,false);
  assert.equal(nodes.importantTickerItems.children[0].children[0].tag,'a');
  assert.equal(nodes.importantTickerItems.children[0].children[0].children[1].textContent,'<b>Provoz</b>');
  assert.equal(nodes.importantTickerCopies.children[0].children[0].tag,'span');
  assert.ok(calls.every(({options})=>options.credentials==='omit'));
  nodes.importantTickerPause.handlers.click();
  assert.equal(nodes.importantTickerPause['aria-pressed'],'true');
  assert.equal(nodes.importantTicker.dataset.paused,'true');
  assert.match(nodes.importantTickerPause['aria-label'],/^Spustit/);
  nodes.importantTickerPause.handlers.click();
  assert.equal(nodes.importantTicker.dataset.paused,'false');
  assert.match(nodes.importantTickerPause['aria-label'],/^Pozastavit/);
  withNotice=false;
  await refresh();
  assert.equal(nodes.importantTicker.hidden,true);
});

test('top ticker assets are included and reduced motion disables scrolling animation',()=>{
  const index=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../public/important-ticker.css',import.meta.url),'utf8');
  assert.match(index,/importantTicker[\s\S]*<header class="topbar">/);
  assert.match(index,/importantTickerCopies[^>]+aria-hidden="true"/);
  assert.match(css,/prefers-reduced-motion:reduce[\s\S]*animation:none/);
  assert.match(css,/translateX\(-50%\)/);
});

test('manual operational notice appears first without a false detail link and expires',()=>{
  const manual={text:'Výpadek části zdrojů',until:past(-20)};
  const [first,second,third]=selectImportantTicker([notice],[active],now,manual);
  assert.equal(first.title,manual.text);
  assert.equal(first.href,undefined);
  assert.equal(second.key,'notice:verified_notice');
  assert.match(third.key,/^event:/);
  assert.equal(selectImportantTicker([],[],now,{...manual,until:past(0)}).length,0);
});
