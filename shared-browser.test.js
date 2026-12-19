
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.ATLAS_PLAYWRIGHT||'playwright');
const {makeServer}=require('./server');
const {createServer}=require('node:http');
const {once}=require('node:events');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
test('shared browser: migrate local archive once and let both browsers edit',async()=>{
 const fileTypes={'/':'text/html','/app.js':'text/javascript','/atlas-skin.css':'text/css','/local-vault.js':'text/javascript','/geography.json':'application/json','/emberwing-bot-dragon.jpg':'image/jpeg'};
 const local=createServer((req,res)=>{
   const p=new URL(req.url,'http://localhost').pathname;
   if(!fileTypes[p])return res.writeHead(404).end();
   res.writeHead(200,{'Content-Type':fileTypes[p]}).end(readFileSync(join(__dirname,'docs',p==='/'?'index.html':p.slice(1))));
 }).listen(0,'127.0.0.1');
 const host=makeServer({createKey:'local-test-only-registration-key'}).listen(0,'127.0.0.1');
 await Promise.all([once(local,'listening'),once(host,'listening')]);
 const localUrl='http://127.0.0.1:'+local.address().port+'/',sharedUrl='http://127.0.0.1:'+host.address().port+'/';
 const browser=await chromium.launch(process.env.ATLAS_CHROMIUM?{executablePath:process.env.ATLAS_CHROMIUM}:{});
 const name='Shared Browser Test',old='Old Local Pass7',fresh='Town Gate New8';
 async function choose(page,url){
    await page.goto(url);await page.locator('#name').fill(name);await page.locator('#proceed').click();
 }
 async function record(page,note){
   await page.locator('#q').fill('2004');await page.locator('#eventNote').fill(note);
   await page.getByRole('button',{name:'Добавить в журнал'}).click();await page.locator('.history').getByText(note,{exact:true}).waitFor();
 }
 try{
   const a=await browser.newPage({acceptDownloads:true});
   const errors=[];a.on('pageerror',e=>errors.push(e.message));
   await choose(a,localUrl);await a.locator('#password').fill(old);await a.locator('#confirmPass').fill(old);await a.locator('#proceed').click();await a.locator('#board').waitFor();
   await record(a,'Old local campaign record');
   const d=a.waitForEvent('download');await a.getByRole('button',{name:'Скачать зашифрованную копию'}).click();
   const bytes=readFileSync(await (await d).path());
   await choose(a,sharedUrl);await a.locator('#password').fill(fresh);await a.locator('#confirmPass').fill(fresh);
   await a.locator('#key').fill('local-test-only-registration-key');await a.locator('#ownerSetup').fill('local-owner-test-phrase-17');
   await a.locator('#rememberLogin').check();await a.locator('#proceed').click();await a.locator('#board').waitFor();
   let importedRequest;
   a.on('request',r=>{if(r.url().endsWith('/api/import'))importedRequest=r.postDataJSON();});
   a.on('dialog',dlg=>dlg.accept());
   async function importArchive(){
     await a.getByRole('button',{name:'Импортировать архив'}).click();
     await a.locator('#sharedArchive').setInputFiles({name:'old.ewatlas',mimeType:'application/json',buffer:bytes});
     await a.locator('#sharedArchivePass').fill(old);await a.getByRole('button',{name:'Проверить и добавить'}).click();
     await a.locator('#sharedImportForm').waitFor({state:'hidden'});
   }
   await importArchive();
   assert.deepEqual(Object.keys(importedRequest).sort(),['clan','events']);
   assert.doesNotMatch(JSON.stringify(importedRequest),/Old Local Pass7/);
   await a.locator('#msg').getByText('Добавлено записей: 1. Уже было в журнале: 0.').waitFor();
   await importArchive();await a.locator('#msg').getByText('Добавлено записей: 0. Уже было в журнале: 1.').waitFor();
   const b=await browser.newPage();b.on('pageerror',e=>errors.push(e.message));
   await choose(b,sharedUrl);await b.locator('#password').fill(fresh);await b.locator('#proceed').click();await b.locator('#board').waitFor();
   await b.locator('#q').fill('2004');await b.locator('.history').getByText('Old local campaign record',{exact:true}).waitFor();
   await record(b,'Second member created this');
   await a.reload();await a.locator('#board').waitFor();
   await a.locator('#q').fill('2004');await a.locator('.history').getByText('Second member created this',{exact:true}).waitFor();
   await a.getByRole('button',{name:'Править'}).first().click();
   await a.locator('#eventNote').fill('First browser edited second member record');
   await a.getByRole('button',{name:'Сохранить правку'}).click();
   await a.locator('.history').getByText('First browser edited second member record',{exact:true}).waitFor();
   await b.getByRole('button',{name:'Обновить журнал'}).click();
   await b.locator('.history').getByText('First browser edited second member record',{exact:true}).waitFor();
   assert.deepEqual(errors,[]);
 }finally{
   await browser.close();await Promise.all([new Promise(r=>local.close(r)),new Promise(r=>host.close(r))]);
 }
});
