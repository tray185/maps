const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {makeServer}=require('./server');
const {mkdtempSync,rmSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');const {join}=require('node:path');
test('multi-clan capture, loss, re-capture, correction, export and link revocation',async()=>{
 const folder=mkdtempSync(join(tmpdir(),'atlas-check-')),file=join(folder,'test.sqlite');
 let server,url;
 async function boot(){server=makeServer({dbPath:file,legacyCreate:true,createKey:'test-only-creation-key'}).listen(0,'127.0.0.1');await once(server,'listening');url='http://127.0.0.1:'+server.address().port;}
 async function stop(){await new Promise(r=>server.close(r));server=null;}
 await boot();
 async function api(path,token,method='GET',body){let headers={};if(token)headers.Authorization='Bearer '+token;if(body)headers['Content-Type']='application/json';return fetch(url+path,{method,headers,body:body?JSON.stringify(body):undefined});}
 async function json(path,token,method='GET',body,code=200){const res=await api(path,token,method,body);assert.equal(res.status,code,await res.clone().text());return res.json();}
 try{
  assert.equal((await api('/api/maps',null,'POST',{name:'Clan A'})).status,403);
  const a=await json('/api/maps',null,'POST',{name:'Clan A',key:'test-only-creation-key'},201),b=await json('/api/maps',null,'POST',{name:'Clan B',key:'test-only-creation-key'},201);
  const tokens=Object.values(a).concat(Object.values(b));assert.equal(new Set(tokens).size,6);assert.ok(tokens.every(t=>/^[A-Za-z0-9_-]{43}$/.test(t)));
  const x=await json('/api/map',a.read);assert.equal(x.role,'read');assert.equal(x.name,'Clan A');assert.deepEqual(x.events,[]);assert.ok(x.cities.length>80);assert.ok(x.cities.every(c=>!('owner'in c)));
  assert.equal((await api('/api/map')).status,404);assert.equal((await api('/api/map','q'.repeat(43))).status,404);
  const record={cityId:x.cities[0].id,kind:'held',day:'2026-01-01',note:'clan A only'};
  assert.equal((await api('/api/events',a.read,'POST',record)).status,403);
  const held=await json('/api/events',a.edit,'POST',record,201);const id=held.events[0].id;
  await json('/api/events',a.edit,'POST',{...record,kind:'lost',day:'2026-01-02'},201);
  await json('/api/events',a.edit,'POST',{...record,day:'2026-01-03'},201);
  assert.equal((await api('/api/events/'+id,b.edit,'PUT',record)).status,404);
  assert.equal((await api('/api/events/'+id,a.read,'PUT',record)).status,403);
  await json('/api/events/'+id,a.owner,'PUT',{...record,note:'corrected'});
  assert.deepEqual((await json('/api/map',a.read)).events.map(e=>e.kind),['held','lost','held']);
  assert.deepEqual((await json('/api/map',b.read)).events,[]);
  assert.equal((await api('/api/export')).status,404);
  assert.match(await (await api('/api/export',a.read)).text(),/corrected/);
  assert.doesNotMatch(await (await api('/api/export',b.read)).text(),/clan A only|corrected/);
  assert.equal((await api('/api/share',a.edit,'POST',{scope:'read',mode:'revoke'})).status,403);
  const rotated=await json('/api/share',a.owner,'POST',{scope:'read',mode:'renew'});
  assert.equal((await api('/api/map',a.read)).status,404);
  await json('/api/map',rotated.token);
  await json('/api/share',a.owner,'POST',{scope:'edit',mode:'revoke'});
  assert.equal((await api('/api/events',a.edit,'POST',record)).status,404);
  const html=await api('/');assert.equal(html.headers.get('referrer-policy'),'no-referrer');assert.doesNotMatch(await html.text(),/clan A only|Dracarys/);
  assert.equal((await api('/private/atlas.sqlite')).status,404);
  await stop();await boot();
  assert.equal((await json('/api/map',rotated.token)).events.length,3);
  assert.ok(!readFileSync(file).includes(a.owner));
 }finally{if(server)await stop();rmSync(folder,{force:true,recursive:true});}
});
