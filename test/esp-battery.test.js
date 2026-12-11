import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { estimateEspBattery } from '../esp-battery.js';
import { createTestDatabase } from '../test-support/database.js';
import { pool, createUser, getEspBatterySamples, getEspDeviceStatus } from '../db.js';

const minute=60_000;
const recent=(n,now)=>Array.from({length:n},(_,i)=>({
  observed_at:new Date(now-(n-1-i)*5*minute),battery_mv:4020-8*i,battery_percent:83-i
}));

test('only a steady, recent loss produces a range down to the reserve',()=>{
  const now=Date.now(), samples=recent(20,now);
  const state=estimateEspBattery(samples,{online:true,now});
  assert.equal(state.state,'estimate');
  assert.ok(state.min_minutes<295 && state.max_minutes>295);
  assert.equal(state.min_minutes%15,0);
  assert.equal(estimateEspBattery(samples.slice(-12),{online:true,now}).state,'discharging');
  assert.equal(estimateEspBattery(samples,{online:false,now}).state,'stale');
  assert.equal(estimateEspBattery(samples,{online:true,now:now+11*minute}).state,'stale');
  assert.equal(estimateEspBattery(samples.map(r=>({...r,battery_mv:3960,battery_percent:72})),{online:true,now}).state,'not_discharging');
  assert.equal(estimateEspBattery(samples.map((r,i)=>({...r,battery_mv:3750+6*i,battery_percent:40+i})),{online:true,now}).state,'voltage_rising');
  assert.equal(estimateEspBattery([...samples.slice(0,-1),{...samples.at(-1),battery_mv:4120,battery_percent:92}],{online:true,now}).state,'learning');
  assert.equal(estimateEspBattery([...samples.slice(0,-1),{...samples.at(-1),battery_mv:4200,battery_percent:100}],{online:true,now}).state,'not_discharging');
  assert.equal(estimateEspBattery([{...samples.at(-1),battery_mv:3500,battery_percent:5}],{online:true,now}).state,'low');
  assert.equal(estimateEspBattery([{...samples.at(-1),battery_mv:2750}],{online:true,now}).state,'no_samples');
});

test('a modest persistent voltage drop is visible without an ETA',()=>{
  const now=Date.now();
  const options={online:true,now};
  const slow=recent(20,now).map((r,i)=>({...r,battery_mv:4140-2*i,battery_percent:97}));
  const state=estimateEspBattery(slow,options);
  assert.equal(state.state,'discharging');
  assert.ok(state.drop_mv>=20 && state.trend_minutes>0);
  assert.equal(state.min_minutes,undefined);
  assert.equal(estimateEspBattery(slow.map((r,i)=>({...r,battery_mv:4100+i%2*4})),options).state,'not_discharging');
  assert.equal(estimateEspBattery([...slow.slice(0,-1),{...slow.at(-1),battery_mv:4220}],options).state,'not_discharging');
  assert.equal(estimateEspBattery(slow.slice(-6),options).state,'not_discharging');
});

test('a charging trend pauses discharge ETA and requires fresh discharge samples afterwards',()=>{
  const now=Date.now(), options={now,online:true};
  const trace=(voltages)=>recent(voltages.length,now).map((r,i)=>({...r,
    battery_mv:voltages[i],battery_percent:Math.round((voltages[i]-3500)/8)
  }));
  const falling=Array.from({length:18},(_,i)=>4090-9*i);
  const rising=Array.from({length:7},(_,i)=>3937+8*i);
  const up=estimateEspBattery(trace([...falling,...rising]),options);
  assert.equal(up.state,'voltage_rising');
  assert.equal(up.rise_mv,40);
  assert.equal(up.min_minutes,undefined);
  const after=[...falling,...rising,3976,3967,3958];
  assert.notEqual(estimateEspBattery(trace(after),options).state,'estimate');
  assert.notEqual(estimateEspBattery(trace(after),options).state,'voltage_rising');
  const fresh=Array.from({length:16},(_,i)=>3977-9*i);
  assert.equal(estimateEspBattery(trace([...falling,...rising,...fresh]),options).state,'estimate');
  assert.equal(estimateEspBattery(trace([3800,3800,3800,3800,3800,3800,3900]),options).state,'learning');
});

test('a fresh discharge can be estimated after an older plateau',()=>{
  const now=Date.now(), options={now,online:true};
  const trace=vs=>recent(vs.length,now).map((r,i)=>({...r,
    battery_mv:vs[i],battery_percent:Math.round(25+(vs[i]-3700)/8)
  }));
  const earlier=Array(35).fill(3820);
  const fall=Array.from({length:13},(_,i)=>3820-i*10);
  const steady=estimateEspBattery(trace([...earlier,...fall]),options);
  assert.equal(steady.state,'estimate');
  assert.ok(steady.min_minutes>0 && steady.max_minutes>steady.min_minutes);
  assert.notEqual(estimateEspBattery(trace([...earlier,...fall,...Array(9).fill(3700)]),options).state,'estimate');
  assert.notEqual(estimateEspBattery(trace([...earlier,...fall,3720]),options).state,'estimate');
  const short=estimateEspBattery(trace([...earlier,...fall.slice(0,8)]),options);
  assert.equal(short.state,'discharging');
  const afterGap=trace([...earlier,...fall]);
  for(let i=0;i<afterGap.length-7;i++) afterGap[i].observed_at=new Date(afterGap[i].observed_at.getTime()-20*minute);
  assert.notEqual(estimateEspBattery(afterGap,options).state,'estimate');
});

test('ESP ingest samples in bounded slots and only administrators get the forecast',async t=>{
  process.env.ESP_API_KEY=crypto.randomUUID();
  const db=await createTestDatabase();
  const {app}=await import('../server.js');
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const post=(path,payload,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
  const send=(battery,deviceId)=>post('/api/ingest/esp/heartbeat',{lastRssAt:new Date().toISOString(),deviceId,...battery},{'X-ESP-Key':process.env.ESP_API_KEY});
  assert.equal((await send({batteryMv:3900})).status,200);
  assert.equal((await getEspDeviceStatus()).battery_percent,null);
  assert.deepEqual(await getEspBatterySamples(),[]);
  assert.equal((await send({batteryMv:3900,batteryPercent:70},'other-device')).status,200);
  assert.deepEqual(await getEspBatterySamples(),[]);
  // Simulate prior valid measurements but take the last sample through the actual endpoint.
  const epoch=Math.floor(Date.now()/(5*minute));
  for (const [i,r] of recent(20, (epoch*5-5)*minute).entries()) {
    await pool.query('INSERT INTO esp_battery_samples(slot,observed_at,battery_mv,battery_percent) VALUES($1,$2,$3,$4)',
      [(epoch-20+i)%288,r.observed_at.toISOString(),r.battery_mv,r.battery_percent]);
  }
  assert.equal((await send({batteryMv:3860,batteryPercent:63})).status,200);
  const count=(await getEspBatterySamples()).length;
  assert.equal(count,21);
  assert.equal((await send({batteryMv:3860,batteryPercent:63})).status,200);
  if (Math.floor(Date.now()/(5*minute))===epoch) assert.equal((await getEspBatterySamples()).length,count);
  assert.equal((await fetch(base+'/api/admin/esp-status')).status,401);
  for(const role of ['public','admin']){
    const password=crypto.randomUUID(), username='battery-'+role;
    await createUser({username,passwordHash:await bcrypt.hash(password,4),role});
    const login=await post('/api/auth/login',{username,password});
    assert.equal(login.status,200);
    const response=await fetch(base+'/api/admin/esp-status',{headers:{cookie:login.headers.get('set-cookie').split(';')[0]}});
    assert.equal(response.status,role==='admin'?200:403);
    if(role==='admin'){
      assert.match(response.headers.get('cache-control'),/no-store/);
      const body=await response.json();
      assert.equal(body.battery_runtime.state,'estimate');
      assert.ok(body.battery_runtime.max_minutes>body.battery_runtime.min_minutes);
    }
  }
});

test('admin card renders a range, learning or stale state without a fake zero',()=>{
  const app=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const context=vm.createContext({});
  vm.runInContext(app.slice(app.indexOf('function batteryRuntimeLabel'),app.indexOf('function renderEspDeviceStatus')),context);
  assert.equal(context.batteryRuntimeLabel({state:'estimate',min_minutes:180,max_minutes:270}),'Odhad do rezervy 5 %: 3 h až 4 h 30 min');
  assert.match(context.batteryRuntimeLabel({state:'learning'}),/sbírám/);
  assert.match(context.batteryRuntimeLabel({state:'stale'}),/chybí/);
  assert.match(context.batteryRuntimeLabel({state:'discharging',drop_mv:24,trend_minutes:60}),/24 mV za 1 h/);
  assert.match(context.batteryRuntimeLabel({state:'voltage_rising',rise_mv:40,trend_minutes:25}),/40 mV za 25 min.*Pravděpodobně se nabíjí/);
  assert.match(context.batteryRuntimeLabel({state:'estimate',min_minutes:null,max_minutes:null}),/čekám/);
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.match(html,/id="adminModal"[\s\S]*id="espBatteryRuntime"/);
});
