'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {makeServer}=require('./server');
const {mkdtempSync,rmSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const createKey='test creation only, never production';
const ownerCode='test owner secret, never production';
async function boot(o={}){
 const server=makeServer({createKey,...o}).listen(0,'127.0.0.1');
 await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port;
 const close=()=>new Promise(r=>server.close(r));
 function client(){
  let cookie='';
  return {
   get cookie(){return cookie;}, set cookie(v){cookie=v;},
   async request(p,method='GET',data,headers={}){
    if(cookie)headers.Cookie=cookie;
    if(data!==undefined)headers['Content-Type']='application/json';
    return fetch(url+p,{method,headers,body:data===undefined?undefined:JSON.stringify(data)});
   },
   async json(p,method='GET',data,expected=200,headers={}){
    const res=await this.request(p,method,data,headers);
    const value=await res.json();
    assert.equal(res.status,expected,JSON.stringify(value));
    const set=res.headers.get('set-cookie');
    if(set)cookie=set.split(';')[0];
    return {value,set,headers:res.headers};
   }
  };
 }
 return {url,client,close};
}
test('static shared entry point, protected sessions across devices, password rotation and expiry headers',async()=>{
 const folder=mkdtempSync(join(tmpdir(),'atlas-shared-')),file=join(folder,'test.sqlite');
 let site=await boot({dbPath:file});
 try{
  const owner=site.client(),member=site.client(),other=site.client(),guest=site.client();
  const index=await guest.request('/');
  assert.equal(index.status,200);assert.match(await index.text(),/<html[^>]+data-shared(?=\W)/);
  assert.match(index.headers.get('content-security-policy'),/img-src 'self'/);
  for(const entry of ['app.js','local-vault.js','atlas-skin.css','geography.json','emberwing-bot-dragon.jpg'])assert.equal((await guest.request('/'+entry+'?v=cache')).status,200);
  for(const entry of ['/server.js','/atlas.test.js','/private/atlas.sqlite'])assert.equal((await guest.request(entry)).status,404);
  assert.equal((await guest.json('/api/clan/restore','POST',{})).value.restored,false);
  assert.deepEqual((await guest.json('/api/clan/check','POST',{name:'A'})).value,{registered:false,requireCode:true});
  await guest.json('/api/clan/register','POST',{name:'A',password:'abc123'},403);
  const a=await owner.json('/api/clan/register','POST',{name:'A',password:'abc123',key:createKey,ownerCode,remember:true},201);
  assert.equal(a.value.remembered,true);assert.match(a.set,/Max-Age=2592000; HttpOnly; SameSite=Strict/);
  const b=await member.json('/api/clan/login','POST',{name:'a',password:'abc123'});
  assert.equal(b.value.remembered,false);assert.doesNotMatch(b.set,/Max-Age/);assert.match(b.set,/HttpOnly/);
  assert.deepEqual((await owner.json('/api/clan/restore','POST',{})).value,{ok:true,restored:true});
  await other.json('/api/clan/register','POST',{name:'B',password:'abc124',key:createKey},201);
  const map=(await owner.json('/api/map')).value;
  assert.equal(map.role,'edit');assert.equal(map.canRotatePassword,true);
  assert.equal(map.grid.ids.length,3969);assert.equal(map.grid.n,63);
  assert.equal((await other.json('/api/map')).value.canRotatePassword,false);
  const e={cityId:map.cities[0].id,kind:'held',day:'2026-01-01',note:'A capture'};
  const first=(await member.json('/api/events','POST',e,201)).value.events[0];
  assert.equal((await owner.json('/api/map')).value.events.length,1);
  assert.equal((await other.json('/api/map')).value.events.length,0);
  await other.json('/api/events/'+first.id,'PUT',e,404);
  await member.json('/api/events/'+first.id,'PUT',{...e,note:'latest',expectedUpdated:first.updated});
  await owner.json('/api/events/'+first.id,'PUT',{...e,note:'old',expectedUpdated:first.updated},409);
  assert.equal((await owner.json('/api/map')).value.events[0].note,'latest');
  await member.json('/api/clan/password','POST',{current:'abc123',next:'abc125'},403);
  await guest.json('/api/clan/login','POST',{name:'A',password:'abc123'},403,{Origin:'https://other.invalid'});
  const old=owner.cookie, rotated=await owner.json('/api/clan/password','POST',{current:'abc123',next:'abc125',ownerCode});
  assert.match(rotated.set,/Max-Age=2592000/);assert.notEqual(owner.cookie,old);
  assert.equal((await member.json('/api/clan/restore','POST',{})).value.restored,false);
  await member.json('/api/clan/login','POST',{name:'a',password:'abc123'},401);
  assert.equal((await other.json('/api/clan/restore','POST',{})).value.restored,true);
  assert.equal((await owner.json('/api/clan/restore','POST',{})).value.restored,true);
  let liveCookie=owner.cookie;assert.ok(!readFileSync(file).includes(ownerCode));
  await site.close();site=await boot({dbPath:file});
  const restart=site.client();restart.cookie=liveCookie;
  assert.equal((await restart.json('/api/map')).value.events.length,1);
  await restart.json('/api/clan/logout','POST',{});
  restart.cookie=liveCookie;assert.equal((await restart.json('/api/clan/restore','POST',{})).value.restored,false);
 }finally{await site.close();rmSync(folder,{recursive:true,force:true});}
});
test('open registration does not grant guest access or let anyone recreate an existing clan',async()=>{
 const site=await boot({createKey:''});
 try{
  const guest=site.client(),owner=site.client();
  assert.deepEqual((await guest.json('/api/clan/check','POST',{name:'Open atlas'})).value,{registered:false,requireCode:false});
  await guest.json('/api/map','GET',undefined,404);
  await owner.json('/api/clan/register','POST',{name:'Open atlas',password:'abc123',ownerCode:'own42'},400);
  await owner.json('/api/clan/register','POST',{name:'Open atlas',password:'abc123',ownerCode:'abc123'},400);
  await owner.json('/api/clan/register','POST',{name:'Open atlas',password:'abc123',ownerCode:'own427'},201);
  assert.deepEqual((await guest.json('/api/clan/check','POST',{name:'OPEN ATLAS'})).value,{registered:true,requireCode:false});
  await guest.json('/api/clan/register','POST',{name:'open atlas',password:'other999'},409);
  await guest.json('/api/clan/login','POST',{name:'open atlas',password:'other999'},401);
  await guest.json('/api/clan/login','POST',{name:'open atlas',password:'abc123'});
  assert.equal((await guest.json('/api/map')).value.role,'edit');
  await guest.json('/api/clan/password','POST',{current:'abc123',next:'new789',ownerCode:'other6'},403);
  await owner.json('/api/clan/password','POST',{current:'abc123',next:'new789',ownerCode:'own427'});
  await guest.json('/api/clan/login','POST',{name:'open atlas',password:'abc123'},401);
  await guest.json('/api/clan/login','POST',{name:'open atlas',password:'new789'});
 }finally{await site.close();}
});
test('archive import is isolated, append-only, atomic, and repeatable without duplicates',async()=>{
 const site=await boot();
 try{
  const editor=site.client(),guest=site.client();
  await editor.json('/api/clan/register','POST',{name:'Журнал Тест',password:'123456',key:createKey},201);
  const map=(await editor.json('/api/map')).value;
  const item={cityId:map.cities[0].id,kind:'held',day:'2026-01-01',note:'Первый'};
  const second={...item,kind:'lost',note:'Второй'};
  const current=(await editor.json('/api/events','POST',item,201)).value.events[0];
  const payload={clan:' журнал   тест ',events:[item,second,second]};
  await guest.json('/api/import','POST',payload,404);
  await editor.json('/api/import','POST',{...payload,clan:'Чужой'},409);
  await editor.json('/api/import','POST',{...payload,events:[second,null]},400);
  assert.deepEqual((await editor.json('/api/map')).value.events,[current]);
  const first=(await editor.json('/api/import','POST',payload)).value;
  assert.equal(first.added,1);assert.equal(first.skipped,2);
  assert.deepEqual(first.events.map(e=>e.note),['Второй','Первый']);
  assert.deepEqual(first.events.at(-1),current);
  const again=(await editor.json('/api/import','POST',payload)).value;
  assert.deepEqual(again,{events:first.events,added:0,skipped:3});
  await editor.json('/api/events/'+current.id,'DELETE',undefined,404);
 }finally{await site.close();}
});
test('server-enforced expiry and Secure host-only cookie',async()=>{
 const site=await boot({secureCookies:true,publicOrigin:'https://atlas.example',sessionSeconds:0,rememberSeconds:0});
 try{
  const c=site.client();
  const r=await c.json('/api/clan/register','POST',{name:'Session',password:'abcdef',key:createKey},201,{Origin:'https://atlas.example'});
  assert.match(r.set,/^__Host-atlas_session=.*; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  assert.equal((await c.json('/api/clan/restore','POST',{})).value.restored,false);
 }finally{await site.close();}
});


test('thirty clan members can sign in without exhausting the failed-password quota',async()=>{
 const site=await boot();
 try{
  const owner=site.client();
  await owner.json('/api/clan/register','POST',{name:'Thirty',password:'thirty-clan-pass9',key:createKey},201);
  for(let i=0;i<30;i++){
    const member=site.client();
    const res=await member.json('/api/clan/login','POST',{name:'Thirty',password:'thirty-clan-pass9'});
    assert.equal(res.value.ok,true);
    assert.equal((await member.json('/api/map')).value.role,'edit');
  }
  for(let i=0;i<8;i++)await site.client().json('/api/clan/login','POST',{name:'Thirty',password:'wrong-pass9'},401);
  await site.client().json('/api/clan/login','POST',{name:'Thirty',password:'wrong-pass9'},429);
 }finally{await site.close();}
});
