
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.ATLAS_PLAYWRIGHT||'playwright');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFile,mkdtemp,rm}=require('node:fs/promises');
const {join,dirname,resolve}=require('node:path');
const {tmpdir}=require('node:os');
const launch=process.env.ATLAS_CHROMIUM?{executablePath:process.env.ATLAS_CHROMIUM}:{};
const clan='Fixture Clan', password='Fixture secret 一', next='Changed fixture secret 二';
const rememberIDB='emberwing.atlas.remember.v1', pointer='emberwing.atlas.v1:remember/device-token';
const localApi=async(page,endpoint,payload={})=>page.evaluate(async({endpoint,payload})=>
   (await atlasVault.request(endpoint,'POST',payload)).json(),{endpoint,payload});
async function serve(){
 const script=await readFile(join(__dirname,'docs','local-vault.js'));
 const files={
  '/':['text/html','<!doctype html><meta charset="utf-8"><script src="/local-vault.js"></script>'],
  '/local-vault.js':['application/javascript',script],
  '/geography.json':['application/json',JSON.stringify({cities:[{id:2004}]})],
 };
 const server=createServer((req,res)=>{
   const file=files[req.url];
   if(!file){res.writeHead(404).end();return;}
   res.writeHead(200,{'Content-Type':file[0]+'; charset=utf-8','Cache-Control':'no-store'}).end(file[1]);
 }).listen(0,'127.0.0.1');
 await once(server,'listening');
 return {home:'http://127.0.0.1:'+server.address().port+'/',close:()=>new Promise(r=>server.close(r))};
}
async function inspectDevice(page){
 return page.evaluate(async({rememberIDB,pointer})=>{
   const token=localStorage.getItem(pointer);
   const record=await new Promise((ok,fail)=>{
     const open=indexedDB.open(rememberIDB,1);
     open.onerror=()=>fail(open.error);
     open.onsuccess=()=>{
       const db=open.result;
       const tx=db.transaction('device'),r=tx.objectStore('device').get('current');
       r.onerror=()=>fail(r.error);
       tx.oncomplete=()=>{db.close();ok(r.result);};
     };
   });
   let keyExportable=true;
   try{await crypto.subtle.exportKey('raw',record.key);}catch{keyExportable=false;}
   return {token,fields:Object.keys(record).sort(),sameToken:record.token===token,keyExportable,
           extractable:record.key.extractable, allLocalStorage:Object.values(localStorage).join('')};
 },{rememberIDB,pointer});
}
test('trusted browser restores after reload and persistent Chromium restart; another browser is isolated',async()=>{
 const server=await serve();
 const temp=resolve(tmpdir()),profile=await mkdtemp(join(temp,'atlas-remember-'));
 let context,other;
 try{
   context=await chromium.launchPersistentContext(profile,launch);
   let page=context.pages()[0]||await context.newPage();
   await page.goto(server.home);
   assert.deepEqual(await localApi(page,'/api/clan/restore'),{ok:true,restored:false});
   assert.deepEqual(await localApi(page,'/api/clan/register',{name:clan,password}),{ok:true,remembered:false});
   assert.equal(await page.evaluate(async name=>(await indexedDB.databases()).some(db=>db.name===name),rememberIDB),false);
   await page.reload();
   assert.equal((await localApi(page,'/api/clan/restore')).restored,false);
   assert.equal((await localApi(page,'/api/clan/login',{name:clan,password,remember:true})).remembered,true);
   const device=await inspectDevice(page);
   assert.equal(device.sameToken,true);
   assert.equal(device.extractable,false);
   assert.equal(device.keyExportable,false);
   assert.deepEqual(device.fields,['clan','key','salt','token']);
   assert.ok(!device.allLocalStorage.includes(password));
   await page.reload();
   assert.equal((await localApi(page,'/api/clan/restore')).restored,true);
   assert.equal((await localApi(page,'/api/map')).name,clan);
   await context.close();context=null;
   context=await chromium.launchPersistentContext(profile,launch);
   page=context.pages()[0]||await context.newPage();await page.goto(server.home);
   assert.equal((await localApi(page,'/api/clan/restore')).restored,true);
   assert.equal((await localApi(page,'/api/map')).name,clan);
   other=await chromium.launch(launch);
   const stranger=await other.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
   await stranger.goto(server.home);
   assert.equal((await localApi(stranger,'/api/clan/restore')).restored,false);
   assert.equal((await localApi(stranger,'/api/clan/check',{name:clan})).registered,false);
   await localApi(page,'/api/clan/logout');
   await page.reload();
   assert.equal((await localApi(page,'/api/clan/restore')).restored,false);
   assert.equal(await page.evaluate(p=>localStorage.getItem(p),pointer),null);
   assert.equal((await localApi(page,'/api/clan/login',{name:clan,password,remember:true})).remembered,true);
   await page.evaluate(async({rememberIDB,pointer})=>{
     const open=()=>new Promise((resolve,reject)=>{
       const r=indexedDB.open(rememberIDB,1);
       r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
     });
     const db=await open();
     const fromStore=(mode,fn)=>new Promise((resolve,reject)=>{
       const tx=db.transaction('device',mode);
       const req=fn(tx.objectStore('device'));tx.oncomplete=()=>resolve(req.result);tx.onerror=()=>reject(tx.error);
     });
     // Simulate storage restoring an older remembered record after rotation.
     const stale=await fromStore('readonly',s=>s.get('current'));
     await atlasVault.request('/api/clan/password','POST',{current:'Fixture secret 一',next:'Changed fixture secret 二'});
     await fromStore('readwrite',s=>s.put(stale,'current'));
     localStorage.setItem(pointer,stale.token);db.close();
   },{rememberIDB,pointer});
   await page.reload();
   assert.equal((await localApi(page,'/api/clan/restore')).restored,false);
   await assert.rejects(localApi(page,'/api/clan/login',{name:clan,password}));
   assert.equal((await localApi(page,'/api/clan/login',{name:clan,password:next,remember:true})).remembered,true);
 }finally{
   if(other)await other.close();
   if(context)await context.close();
   await server.close();
   if(dirname(resolve(profile))===temp&&resolve(profile).startsWith(join(temp,'atlas-remember-')))await rm(profile,{recursive:true,force:true});
 }
});
test('blocked IndexedDB does not break normal login or promise persistence',async()=>{
 const server=await serve(),browser=await chromium.launch(launch);
 try{
   const page=await browser.newPage();
   await page.addInitScript(()=>Object.defineProperty(window,'indexedDB',{get(){throw Error('Storage disabled');}}));
   await page.goto(server.home);
   assert.deepEqual(await localApi(page,'/api/clan/register',{name:clan,password,remember:true}),{ok:true,remembered:false});
   assert.equal((await localApi(page,'/api/map')).name,clan);
   await page.reload();
   assert.equal((await localApi(page,'/api/clan/restore')).restored,false);
   assert.equal((await localApi(page,'/api/clan/login',{name:clan,password})).ok,true);
   assert.equal((await localApi(page,'/api/clan/logout')).ok,true);
 }finally{await browser.close();await server.close();}
});
