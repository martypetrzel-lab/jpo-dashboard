import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import crypto from 'node:crypto';
import {createTestDatabase} from '../test-support/database.js';
import {pool} from '../db.js';

process.env.API_KEY=crypto.randomUUID();
const {app}=await import('../server.js');
test('isolated admin panel routes: authorization, account lifecycle, shift, diagnosis and draft incident',async()=>{
  const db=await createTestDatabase();
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  let session='';
  const send=async(path,method='GET',body)=>{
    const resp=await fetch('http://127.0.0.1:'+server.address().port+path,{
      method,headers:{'Content-Type':'application/json',Cookie:session},body:body===undefined?undefined:JSON.stringify(body)
    });
    return {status:resp.status,body:await resp.json(),cookie:resp.headers.get('set-cookie')?.split(';')[0]};
  };
  try {
    assert.equal((await send('/api/admin/users')).status,401);
    const credentials={username:'admin.panel.test',password:crypto.randomUUID()};
    const register=await send('/api/auth/register','POST',credentials);
    assert.equal(register.status,200);
    session=register.cookie;
    assert.equal((await send('/api/admin/users')).status,403);
    await pool.query("UPDATE users SET role='admin' WHERE username=$1",[credentials.username]);
    assert.equal((await send('/api/admin/users')).status,200);
    const created=await send('/api/admin/users','POST',{username:'isolated.viewer',password:crypto.randomUUID(),role:'public',is_enabled:true});
    assert.equal(created.status,200);
    const changed=await send('/api/admin/users/'+created.body.user.id,'PATCH',{role:'ops',is_enabled:false});
    assert.equal(changed.status,200);
    const users=await send('/api/admin/users');
    assert.equal(users.body.users.find(u=>u.username==='isolated.viewer').is_enabled,false);
    assert.equal((await send('/api/admin/settings','PUT',{default_shift_mode:'HZSP'})).status,200);
    assert.equal((await send('/api/admin/settings')).body.default_shift_mode,'HZSP');
    assert.equal((await send('/api/admin/ingest-diagnostics')).status,200);
    assert.equal((await send('/api/admin/esp-status')).status,200);
    assert.equal((await send('/api/admin/events-missing-coords')).status,200);
    assert.equal((await send('/api/admin/ops-requests')).status,200);
    assert.equal((await send('/api/admin/visits/stats')).status,200);
    assert.equal((await send('/api/admin/events/manual-create','POST',{})).status,400);
    const event=await send('/api/admin/events/manual-create','POST',{title:'Zkušební výjezd',cityText:'Osov',eventType:'fire',statusMode:'open',alarmLevel:3});
    assert.equal(event.status,200,JSON.stringify(event.body));
    assert.equal((await send('/api/admin/events/'+event.body.id+'/manual')).status,200);
    const list=await send('/api/events');
    assert.ok(list.body.items.some(row=>row.title==='Zkušební výjezd' && row.alarm_level===3));
  } finally{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await db.close();
  }
});
