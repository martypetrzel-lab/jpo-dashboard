import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {once} from 'node:events';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {createTestDatabase} from '../test-support/database.js';
import {createUser,pool} from '../db.js';
import {hzsRegions,hzsNewsCandidates,hzsNewsFromArticle,makeHzsNews} from '../hzs-news.js';

const reg='liberecky-kraj',base='https://hzscr.gov.cz';
const path='/liberecky-kraj/pozar-prumyslove-haly-v-testu',source=base+path;
const title='Požár průmyslové haly';
const lead='Pět jednotek hasičů zasahovalo u požáru v průmyslovém objektu v obci Testov.';
const list=(href=path,headline=title,summary=lead)=>`<main><h1>Zpravodajství</h1><article><h3><a href="${href}">${headline}</a></h3><p>${summary}</p></article></main>`;
const date=()=>new Date(Date.now()-60_000).toISOString();
const article=({headline=title,summary=lead,body='Požár byl lokalizován. Nejmenovaný pracovník bydlel v ulici Tajná 53.',published=date()}={})=>
  `<html><head><meta property="article:published_time" content="${published}"></head><main><div><header><h1>${headline}</h1></header><p>${summary}</p><div id="article-chapter-content"><p>${body}</p></div></div></main></html>`;

test('regional reader accepts only official articles, not drills, editorials or unbounded details',()=>{
  assert.equal(hzsRegions.size,14);
  assert.match(hzsRegions.get('zlinsky-kraj').url,/zpravodajstvi-2$/);
  assert.deepEqual(hzsNewsCandidates(reg,list()),[source]);
  assert.deepEqual(hzsNewsCandidates(reg,list('https://hzscr.gov.cz.evil.example'+path)),[]);
  assert.deepEqual(hzsNewsCandidates(reg,list('/stredocesky-kraj/pozar-nespravny-kraj')),[]);
  assert.deepEqual(hzsNewsCandidates(reg,list(path,'Cvičení: požár haly')),[]);
  assert.deepEqual(hzsNewsCandidates(reg,list(path,'Rady, jak předejít požáru')),[]);
  const news=hzsNewsFromArticle(reg,source,article());
  assert.equal(news.title,'Požár v průmyslovém objektu · Testov');
  assert.match(news.summary,/HZS potvrdil lokalizaci/);
  assert.match(news.summary,/účast 5 jednotek/);
  assert.doesNotMatch(JSON.stringify(news),/Tajná|pracovník|\b53\b/);
  assert.equal(hzsNewsFromArticle(reg,source,article({body:'Zásah byl reakcí na střelbu.'})),null);
  assert.equal(hzsNewsFromArticle(reg,source,article({published:'2025-01-03T08:00:00Z'})),null);
  assert.equal(hzsNewsFromArticle(reg,source,article({published:''})),null);
  assert.equal(hzsNewsFromArticle(reg,source,article({headline:'Taktické cvičení: požár haly'})),null);
});

test('worker reaches all 14 regional lists, stays independent of runs, dedupes and honors admin hide',async t=>{
  const database=await createTestDatabase();
  const {app}=await import('../server.js');
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await database.close();});
  const reads=new Set();let clock=Date.now();
  const fake=async(url,opt)=>{
    assert.equal(opt.redirect,'error');
    const region=[...hzsRegions.values()].find(s=>s.url===url);
    if(region){reads.add(region.id);return new Response(region.id===reg?list():'<main><h1>Zpravodajství</h1></main>',{headers:{'content-type':'text/html'}});}
    assert.equal(url,source);
    return new Response(article(),{headers:{'content-type':'text/html'}});
  };
  const make=()=>makeHzsNews(pool,{fetcher:fake,now:()=>clock});
  const w=make();
  let total=0;
  for(let i=0;i<4;i++){const result=await w.run();total+=result.changed;clock+=10*60_000;}
  assert.equal(total,1);
  assert.equal(reads.size,14);
  assert.equal((await make().run()).changed,0,'restart does not duplicate original article');
  const url='http://127.0.0.1:'+server.address().port;
  const items=async()=>await (await fetch(url+'/api/hzs-news?region='+reg)).json();
  const pub=await items();
  assert.equal(pub.items.length,1);
  assert.equal(pub.regions.length,14);
  assert.equal(pub.items[0].url,source);
  assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM events')).rows[0].n),0);
  assert.equal((await fetch(url+'/api/hzs-news?region=wrong')).status,400);
  const post=(route,body,cookie)=>fetch(url+route,{method:'POST',
    headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
  const hide='/api/admin/hzs-news/'+pub.items[0].id+'/hide';
  assert.equal((await post(hide,{confirmed:true})).status,401);
  for(const role of ['public','admin']){
    const password=crypto.randomUUID(),username='hzs-fixture-'+role;
    await createUser({username,passwordHash:await bcrypt.hash(password,4),role});
    const login=await post('/api/auth/login',{username,password});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    if(role==='admin')assert.equal((await post(hide,{},cookie)).status,400);
    assert.equal((await post(hide,{confirmed:true},cookie)).status,role==='admin'?200:403);
  }
  assert.equal((await items()).items.length,0);
  assert.equal((await make().run()).changed,0,'hidden article cannot return on the next scan');
  assert.equal((await items()).items.length,0);
});

test('separate official news view keeps the existing dispatch cards',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(html,/id="hzsRegionalNews"[\s\S]*id="dispatchStoriesList"/);
  assert.match(html,/id="hzsNewsRegion"/);
});
