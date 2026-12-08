import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {app} from '../server.js';
import {collectEditorialLinks,draftFromArticle,linkForPublication,parseStoryMedia,findEditorialReferences,ensureEditorialSchema,makeDispatchEditorial} from '../dispatch-editorial.js';

const url='https://hzscr.gov.cz/stredocesky-kraj/pozar-haly-v-osove-test';
const city={city_text:'Osov',event_type:'fire',occurred_at:'2026-12-07T23:15:00Z'};
const article=(lead='Dne 8. prosince 2026 bylo přijato oznámení o požáru haly v obci Osov.',details='Požár se podařilo lokalizovat.')=>
  `<main><div><div><h1>Požár haly v Osově</h1></div><p>${lead}</p><section id="article-chapter-content"><p>${details}</p></section></div></main>`;
const index=`<main><h3><a href="${url}">Požár haly v Osově</a></h3><h3><a href="https://example.test/pozar-haly-v-osove-test">Požár haly v Osově</a></h3><h3><a href="/stredocesky-kraj/pozar-haly-v-kladne-test">Požár haly v Kladně</a></h3></main>`;

test('requires a central HZS article matching date, municipality and type; localization is not closure',()=>{
  assert.deepEqual(collectEditorialLinks(index,city),[url]);
  const draft=draftFromArticle(city,url,article());
  assert.equal(draft.title,'Požár · Osov');
  assert.match(draft.text,/lokalizaci/);
  assert.match(draft.text,/neznamená ukončení/);
  assert.doesNotMatch(draft.text,/likvidaci/);
  assert.equal(draftFromArticle(city,url,article('Dne 7. prosince 2026 došlo k požáru v obci Osov.')),null);
  assert.equal(draftFromArticle(city,url,article('Dne 8. prosince 2026 došlo k požáru v obci Kladno.')),null);
  assert.equal(draftFromArticle({...city,event_type:'traffic'},url,article()),null);
  assert.equal(draftFromArticle(city,'https://evil.test/article',article()),null);
});
test('source links must be original public HZS articles or accepted Facebook permalinks',()=>{
  for(const bad of [{},'javascript:alert(1)','https://hzscr.gov.cz.evil.test/stredocesky-kraj/fake-article','https://user@hzscr.gov.cz/stredocesky-kraj/fake-article','https://www.facebook.com/l.php?u=bad','http://hzscr.gov.cz/stredocesky-kraj/fake-article','https://127.0.0.1/admin']){
    assert.equal(linkForPublication(bad),null);
  }
  assert.equal(linkForPublication(url),url);
  assert.ok(linkForPublication('https://www.facebook.com/jsdh.example/posts/pfbidArticle'));
});
test('a photo candidate is only an original-source link until rights are confirmed',()=>{
  const image='https://hzscr.gov.cz/images/stredocesky-kraj/pozar-haly-osov?width=1920';
  const markup=article().replace('<section','<figure><img src="'+image+'"></figure><section');
  const draft=draftFromArticle(city,url,markup);
  assert.equal(draft.media.mode,'link');
  assert.match(draft.text,/8\. 12\. 2026.*Osov/);
  const safe=parseStoryMedia(draft.media);
  assert.deepEqual(safe,{mode:'link',source:url,credit:'HZS Středočeského kraje'});
  const request={...draft.media,mode:'photo'};
  assert.equal(parseStoryMedia(request),null);
  assert.equal(parseStoryMedia({...request,permission:true,source:'https://www.facebook.com/hzs/posts/abc'}),null);
  assert.equal(parseStoryMedia({...request,permission:true,image:'https://bad.test/images/stredocesky-kraj/pozar-haly-osov'}),null);
  assert.equal(parseStoryMedia({...request,permission:true,credit:''}),null);
  assert.deepEqual(parseStoryMedia({...request,permission:true}),{...safe,mode:'photo',image:image.replace('1920','1080')});
  assert.deepEqual(parseStoryMedia(undefined),{mode:'illustration'});
});
test('public endpoint only sees approved revisions; duplicates and non-pilot regions are blocked',async()=>{
  const db=new PGlite(), seen=[];
  try{
    await db.exec(`CREATE TABLE events (
      id text PRIMARY KEY, source text, city_text text, district_text text, event_type text,
      is_jpo_event bool, source_kind text, verified_alarm_level int, first_seen_at timestamptz,
      registered_at timestamptz, reported_at text, start_time_source text, start_time_iso text, status_text text);
      INSERT INTO events VALUES('central','stredocesky','Osov','Beroun','fire',true,'esp',3,'2026-12-07T23:15:00Z',null,null,null,null,'ACTIVE'),
      ('outside','praha','Osov','Beroun','fire',true,'esp',3,'2026-12-07T23:15:00Z',null,null,null,null,'ACTIVE');`);
    await ensureEditorialSchema(db);
    await ensureEditorialSchema(db);
    let responseArticle=article();
    const service=makeDispatchEditorial(db,{fetcher:async(req,opts)=>{
      seen.push(req);assert.equal(opts.redirect,'error');
      return new Response(req===url?responseArticle:index,{headers:{'content-type':'text/html'}});
    }});
    const before=(await db.query('SELECT * FROM events ORDER BY id')).rows;
    assert.equal(await service.research('outside'),null);
    const res=await service.research('central');
    assert.equal(res.found,true);assert.equal(seen.length,2);
    assert.deepEqual(await service.listPublic(),[]);
    const row=(await service.listAdmin('Osov'))[0];
    const request={...row.draft,reviewed:true,revision:row.revision};
    assert.equal(await service.publish('central',{...request,reviewed:false}),null);
    assert.equal(await service.publish('central',{...request,revision:'a'.repeat(64)}),null);
    assert.equal(await service.publish('outside',{...request,revision:null}),null);
    const media={mode:'link',source:url,credit:'HZS Středočeského kraje',image:'https://bad.test/tracking'};
    assert.equal(await service.publish('central',{...request,media:{...media,mode:'photo',permission:true}}),null);
    assert.ok(await service.publish('central',{...request,media}));
    assert.equal(await service.publish('central',request),null);
    let rows=await service.listPublic('central');
    assert.equal(rows[0].published.length,1);assert.equal(rows[0].draft,undefined);assert.equal(rows[0].published[0].media.credit,media.credit);assert.equal(rows[0].published[0].media.image,undefined);
    responseArticle=article(undefined,'Velitel zásahu ohlásil likvidaci požáru.');
    await service.research('central');
    assert.equal((await service.listPublic())[0].published.length,1);
    const update=(await service.listAdmin('Osov'))[0];
    assert.ok(await service.publish('central',{...update.draft,revision:update.revision,reviewed:true}));
    assert.equal((await service.listPublic())[0].published.length,2);
    await db.exec(`INSERT INTO events SELECT 'competing',source,city_text,district_text,event_type,is_jpo_event,source_kind,verified_alarm_level,first_seen_at,registered_at,reported_at,start_time_source,start_time_iso,status_text FROM events WHERE id='central'`);
    assert.deepEqual(await service.research('central'),{found:false,ambiguous:true,draft:null,revision:null,references:null});
    assert.equal((await service.listAdmin('central'))[0].draft,null);
    assert.equal((await service.listPublic())[0].published.length,2);
    assert.ok(await service.withdraw('central'));assert.deepEqual(await service.listPublic(),[]);
    assert.deepEqual((await db.query("SELECT * FROM events WHERE id<>'competing' ORDER BY id")).rows,before);
  }finally{await db.close();}
});
test('scheduler posts only a new verified unambiguous story to the web; a withdrawn story stays hidden',async()=>{
  const db=new PGlite(),sourceReads=[];
  const now=new Date();
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const [y,m,d]=day.split('-').map(Number);
  const months='ledna února března dubna května června července srpna září října listopadu prosince'.split(' ');
  try{
    await db.exec(`CREATE TABLE events (
      id text PRIMARY KEY, source text, city_text text, district_text text, event_type text,
      is_jpo_event bool, source_kind text, verified_alarm_level int, first_seen_at timestamptz,
      registered_at timestamptz, reported_at text, start_time_source text, start_time_iso text, status_text text);
      INSERT INTO events VALUES
        ('new','stredocesky','Osov','Beroun','fire',true,'esp',3,NOW(),null,null,null,null,'ACTIVE'),
        ('unverified','stredocesky','Nehvizdy','Praha-východ','fire',true,'esp',null,NOW(),null,null,null,null,'ACTIVE'),
        ('past','stredocesky','Neveklov','Benešov','fire',true,'esp',2,NOW()-INTERVAL '1 day',null,null,null,null,'ACTIVE');`);
    await ensureEditorialSchema(db);
    const dated=article('Dne '+d+'. '+months[m-1]+' '+y+' bylo přijato oznámení o požáru haly v obci Osov.', 'Ve 21:00 se hasičům podařilo požár lokalizovat.')
      .replace('<section','<figure><img src="/images/stredocesky-kraj/pozar-haly-osov"></figure><section');
    const fetcher=async(req)=>{
      sourceReads.push(req);
      return new Response(req===url?dated:index,{headers:{'content-type':'text/html'}});
    };
    const manualService=makeDispatchEditorial(db,{fetcher});
    await manualService.research('new');
    assert.deepEqual(await manualService.listPublic(),[]);
    // Recheck on scheduler, irrespective of the manual draft from before enabling it.
    await db.query("UPDATE dispatch_editorial SET checked_at=NOW()-INTERVAL '30 minutes'");
    const service=makeDispatchEditorial(db,{fetcher,extraSources:true,autoFrom:new Date(now.getTime()-60000).toISOString()});
    const result=await service.run();
    assert.equal(result.web_published,1);
    assert.equal((await db.query("SELECT 1 FROM dispatch_editorial WHERE event_id='unverified'")).rows.length,0);
    assert.equal(sourceReads.some(u=>u.includes('ikuryr')),false);
    assert.ok(await service.research('unverified'));
    assert.equal(sourceReads.some(u=>u.includes('ikuryr')),true);
    assert.deepEqual((await service.listPublic()).map(row=>row.event_id),['new']);
    const [post]=(await service.listPublic())[0].published;
    assert.equal(post.url,url);
    assert.match(post.text,/21:00/);
    assert.equal(post.media.mode,'link');
    assert.equal(post.media.image,undefined);
    assert.equal(sourceReads.some(u=>new URL(u).hostname.includes('facebook.com')),false);
    await db.query("UPDATE dispatch_editorial SET checked_at=NOW()-INTERVAL '30 minutes'");
    assert.equal((await service.run()).web_published,0);
    assert.equal((await service.listPublic())[0].published.length,1);
    assert.ok(await service.withdraw('new'));
    await db.query("UPDATE dispatch_editorial SET checked_at=NOW()-INTERVAL '30 minutes'");
    assert.equal((await service.run()).web_published,0);
    assert.deepEqual(await service.listPublic(),[]);
    assert.equal((await db.query("SELECT status_text FROM events WHERE id='new'")).rows[0].status_text,'ACTIVE');
  }finally{await db.close();}
});
test('extra news are bounded original links matching place, title and date; never imported as copy',()=>{
  const valid='https://www.irozhlas.cz/zpravy-domov/pozar-haly-v-osove_2612080836_test';
  const when='Tue, 08 Dec 2026 08:36:00 +0100';
  const item=(t,l,d=when)=>'<item><title>'+t+'</title><link>'+l+'</link><pubDate>'+d+'</pubDate></item>';
  const entries=item('Požár haly v Osově',valid)+item('Požár haly v Osově','https://bad.test/zpravy-domov/pozar-haly-v-osove')+
    item('Požár jiného dne v Osově',valid+'old','Mon, 07 Dec 2026 08:36:00 +0100')+item('Výstava v Osově',valid+'exhibit');
  assert.deepEqual(findEditorialReferences(city,'radio','<rss><channel>'+entries+'</channel></rss>'),
    [{title:'Požár haly v Osově',url:valid,source:'iROZHLAS',date:'2026-12-08'}]);
  const unit='<div class="news-list__content"><time datetime="2026-12-08"></time><h2 class="news-list__title"><a href="/cs/aktuality/pozar-haly-v-nehvizdech">Požár haly v Nehvizdech</a></h2></div>';
  assert.equal(findEditorialReferences({...city,city_text:'Nehvizdy'},'sdh',unit)[0].source,'SDH Nehvizdy');
  assert.deepEqual(findEditorialReferences(city,'sdh',unit),[]);
});
test('actual HTTP routes reject anonymous editorial reads and mutations, and new view is served',async()=>{
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  try{
    const page=await (await fetch(base+'/?view=dispatchStories')).text();
    assert.match(page,/id="dispatchStoriesCard"/);
    assert.match(page,/Zprávy ze zásahů/);
    assert.equal((await fetch(base+'/dispatch-stories.js')).status,200);
    assert.equal((await fetch(base+'/api/admin/dispatch-stories')).status,401);
    assert.equal((await fetch(base+'/api/admin/dispatch-stories/pkr')).status,401);
    for(const action of ['research','publish','remove-entry','withdraw']){
      assert.equal((await fetch(base+'/api/admin/dispatch-stories/central/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
    }
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('official written lowering is explicit and independent of the historical peak',()=>{
  const known={...city,verified_alarm_level:3};
  const stated='Poplachový stupeň byl postupně snížen na II. a následně před půl dvanáctou v noci na I.';
  const draft=draftFromArticle(known,url,article(undefined,stated+' Přes noc hasiči dohašovali lokální ohniska.'));
  assert.deepEqual(draft.alarm,{level:1,steps:[2,1]});
  assert.match(draft.text,/II\. stupeň.*I\. stupeň/);
  assert.doesNotMatch(draft.text,/likvidaci|ukončení/);
  for(const sentence of ['Poplachový stupeň bude snížen na II.','Poplachový stupeň nebyl snížen na I.',
    'Poplachový stupeň byl snížen na II. a případně později na I.',
    'Poplachový stupeň byl snížen na II. Poplachový stupeň byl později zvýšen na III.',
    'Poplachový stupeň byl snížen na III. a následně na I.',
    'Poplachový stupeň byl snížen na I. a následně na II.']){
    assert.equal(draftFromArticle(known,url,article(undefined,sentence)).alarm,undefined,sentence);
  }
  assert.equal(draftFromArticle({...known,verified_alarm_level:null},url,article(undefined,stated)).alarm,undefined);
});

test('FireWatch rechecks the published original and appends a confirmed downgrade only once',async()=>{
  const db=new PGlite(),sourceReads=[];
  const now=new Date();
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Prague',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const [y,m,d]=day.split('-').map(Number);
  const months='ledna února března dubna května června července srpna září října listopadu prosince'.split(' ');
  const lead='Dne '+d+'. '+months[m-1]+' '+y+' bylo přijato oznámení o požáru haly v obci Osov.';
  try{
    await db.exec(`CREATE TABLE events (
      id text PRIMARY KEY, source text, city_text text, district_text text, event_type text,
      is_jpo_event bool, source_kind text, verified_alarm_level int, first_seen_at timestamptz,
      registered_at timestamptz, reported_at text, start_time_source text, start_time_iso text, status_text text);
      INSERT INTO events VALUES ('tracked','stredocesky','Osov','Beroun','fire',true,'esp',3,NOW(),null,null,null,null,'ACTIVE');`);
    await ensureEditorialSchema(db);
    let responseArticle=article(lead,'Poplachový stupeň byl snížen na II.');
    const fetcher=async(req)=>{
      sourceReads.push(req);
      return new Response(req===url?responseArticle:'<main></main>',{headers:{'content-type':'text/html'}});
    };
    const manual=makeDispatchEditorial(db,{fetcher});
    assert.ok(await manual.publish('tracked',{title:'Zásah v Osově',text:'Původní potvrzená informace o požáru.',url,reviewed:true}));
    const args={fetcher,autoFrom:new Date(now.getTime()-60_000).toISOString()};
    const service=makeDispatchEditorial(db,args);
    const recheck=async()=>{
      await db.query("UPDATE dispatch_editorial SET checked_at=NOW()-INTERVAL '30 minutes'");
      return service.run();
    };
    assert.equal((await recheck()).alarm_updates,1);
    assert.equal((await service.latestPublishedAlarm('tracked')).level,2);
    assert.ok(sourceReads.includes(url));
    responseArticle=article(lead,'Poplachový stupeň byl postupně snížen na II. a následně před půl dvanáctou v noci na I.');
    assert.equal((await recheck()).alarm_updates,1);
    assert.equal((await service.latestPublishedAlarm('tracked')).level,1);
    assert.equal((await recheck()).alarm_updates,0);
    responseArticle=article(lead,'Poplachový stupeň byl snížen na II.');
    assert.equal((await recheck()).alarm_updates,0);
    assert.equal((await service.latestPublishedAlarm('tracked')).level,1);
    assert.equal((await service.listPublic('tracked'))[0].published.length,3);
    const unchanged=(await db.query('SELECT verified_alarm_level,status_text FROM events')).rows[0];
    assert.deepEqual(unchanged,{verified_alarm_level:3,status_text:'ACTIVE'});
    await service.withdraw('tracked');
    assert.equal((await recheck()).alarm_updates,0);
    assert.equal((await service.latestPublishedAlarm('tracked')).level,1);
  }finally{await db.close();}
});

test('removing a single publication preserves other entries and independent official grade evidence',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE events (
      id text PRIMARY KEY, source text, city_text text, district_text text, event_type text,
      is_jpo_event bool, source_kind text, verified_alarm_level int, first_seen_at timestamptz,
      registered_at timestamptz, reported_at text, start_time_source text, start_time_iso text, status_text text);
      INSERT INTO events VALUES ('tracked','stredocesky','Osov','Beroun','fire',true,'esp',3,NOW(),null,null,null,null,'ACTIVE');`);
    await ensureEditorialSchema(db);
    const start='2026-12-07T21:00:00+00:00',update='2026-12-08T10:12:00+00:00';
    const original={title:'První veřejná zpráva',text:'Informace o zásahu',url,at:start};
    const lowering={title:'Nové potvrzení stupně',text:'Poslední potvrzený stupeň byl I.',url,at:update,alarm_level:1};
    await db.query("INSERT INTO dispatch_editorial(event_id,published,published_at) VALUES('tracked',$1::jsonb,$2::timestamptz)",[JSON.stringify([original,lowering]),update]);
    const service=makeDispatchEditorial(db);
    assert.deepEqual((await service.listPublic('tracked'))[0].published,[original,lowering]);
    assert.deepEqual([...(await service.latestPublishedAlarms(['tracked','missing'])).keys()],['tracked']);
    assert.equal(await service.removeEntry('tracked','not-a-date'),null);
    assert.equal(await service.removeEntry('other',update),null);
    assert.ok(await service.removeEntry('tracked',update));
    assert.equal(await service.removeEntry('tracked',update),null);
    assert.deepEqual((await service.listPublic('tracked'))[0].published,[original]);
    assert.deepEqual((await service.listAdmin('tracked'))[0].published,[original]);
    assert.equal((await service.latestPublishedAlarm('tracked')).level,1);
    assert.ok(await service.removeEntry('tracked',start));
    assert.deepEqual(await service.listPublic('tracked'),[]);
    assert.deepEqual((await service.listAdmin('tracked'))[0].published,[]);
    const row=(await db.query("SELECT published,auto_blocked FROM dispatch_editorial WHERE event_id='tracked'")).rows[0];
    assert.ok(row.auto_blocked&&row.published.every(entry=>entry.hidden));
    assert.equal((await service.latestPublishedAlarm('tracked')).level,1);
    assert.deepEqual((await db.query('SELECT verified_alarm_level,status_text FROM events')).rows[0],{verified_alarm_level:3,status_text:'ACTIVE'});
  }finally{await db.close();}
});

test('public event overview exposes the official current alarm; only admin can remove a news entry',async()=>{
  const {createTestDatabase}=await import('../test-support/database.js');
  const {pool}=await import('../db.js');
  const database=await createTestDatabase(),server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const get=path=>fetch(base+path).then(r=>r.json());
  const post=(path,body,cookie='')=>fetch(base+path,{method:'POST',
    headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  const route='/api/admin/dispatch-stories/overview-alarm/remove-entry';
  try{
    await pool.query(`INSERT INTO events(id,title,link,city_text,pub_date,source,event_type,alarm_level,alarm_level_text,verified_alarm_level,status_source,status_text)
      VALUES('overview-alarm','Požár skladu','https://example.test/overview','Osov',$1,'stredocesky','fire',3,'III. stupeň poplachu',3,'explicit_open','probíhá zásah')`,[new Date().toISOString()]);
    const old='2026-12-07T21:00:00+00:00',at='2026-12-08T10:12:00+00:00';
    const original={title:'První veřejná zpráva',text:'Informace o zásahu',url,at:old};
    const lowering={title:'Nové potvrzení stupně',text:'Poslední potvrzený stupeň byl I.',url,at,alarm_level:1};
    await pool.query("INSERT INTO dispatch_editorial(event_id,published,published_at) VALUES('overview-alarm',$1::jsonb,$2::timestamptz)",[JSON.stringify([original,lowering]),at]);
    const verifyEvent=async()=>{
      const overview=await get('/api/events?day=all&source=stredocesky');
      const row=overview.items.find(e=>e.id==='overview-alarm');
      assert.equal(row.alarm_level,3);assert.equal(row.editorial_alarm.level,1);assert.equal(row.is_closed,false);
      const detail=await get('/api/events/overview-alarm/detail');
      assert.deepEqual(detail.event.editorial_alarm,row.editorial_alarm);
    };
    await verifyEvent();
    assert.equal((await post(route,{at})).status,401);
    const register=await post('/api/auth/register',{username:'editorial.test',password:'only-a-test-P0ssword!'});
    assert.equal(register.status,200);
    const cookie=register.headers.get('set-cookie').split(';')[0];
    assert.equal((await post(route,{at},cookie)).status,403);
    await pool.query("UPDATE users SET role='admin' WHERE username='editorial.test'");
    assert.equal((await post(route,{at},cookie)).status,200);
    assert.equal((await post(route,{at},cookie)).status,409);
    const story=await get('/api/dispatch-stories?event=overview-alarm');
    assert.deepEqual(story.items[0].published,[original]);
    await verifyEvent();
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await database.close();}
});
