'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {makeServer}=require('./server');
test('bot credential reads only Dracarys summaries, never notes, other clans, sessions or exports',async t=>{
  const token=randomBytes(32).toString('hex');
  const srv=makeServer({botReadToken:token}).listen(0,'127.0.0.1');
  t.after(()=>srv.close());
  await once(srv,'listening');
  const root='http://127.0.0.1:'+srv.address().port;
  const path='/api/bot/v1/snapshot',headers={Authorization:'AtlasRead '+token};
  const post=(path,obj,headers={})=>fetch(root+path,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(obj)});
  assert.equal((await fetch(root+path,{headers})).status,404);
  for(const name of ['Dracarys','Other']){
    const r=await post('/api/clan/register',{name,password:randomBytes(16).toString('hex')});
    assert.equal(r.status,201);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(root+path,{headers:{cookie}})).status,404);
    for(const kind of ['held','lost','failed','plan']){
      const m=await post('/api/events',{cityId:name==='Dracarys'?2001:2002,kind,day:'2020-06-05',note:'do not disclose'},{cookie});
      assert.equal(m.status,201);
    }
  }
  for(const endpoint of ['/api/map','/api/export',path+'?clan=Other'])
    assert.equal((await fetch(root+endpoint,{headers})).status,404);
  assert.equal((await post('/api/events',{cityId:2001,kind:'held',day:'2020-06-05'},headers)).status,404);
  assert.equal((await fetch(root+path,{headers:{Authorization:'AtlasRead '+'0'.repeat(64)}})).status,404);
  const r=await fetch(root+path,{headers});
  assert.equal(r.status,200);
  assert.equal(r.headers.get('cache-control'),'no-store');
  const d=await r.json();
  assert.ok(!JSON.stringify(d).includes('do not disclose'));
  assert.equal(d.cities.length,91);
  assert.equal(d.grid.ids.length,3969);
  assert.deepEqual(d.records,[{cityId:2001,last:'plan',day:'2020-06-05',ownership:'lost',
       ownershipDay:'2020-06-05',firstEvidence:'2020-06-05',failed:'2020-06-05'}]);
});
