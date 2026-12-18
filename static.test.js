const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.ATLAS_PLAYWRIGHT||'playwright');
const {createServer}=require('node:http'), {once}=require('node:events');
const {readFileSync}=require('node:fs'), {join}=require('node:path');
test('static atlas: edit, reopen, isolate, reject wrong password, import encrypted backup without API',async()=>{
 const files={'/maps/':['index.html','text/html'],'/maps/app.js':['app.js','application/javascript'],'/maps/local-vault.js':['local-vault.js','application/javascript'],'/maps/atlas-skin.css':['atlas-skin.css','text/css'],'/maps/geography.json':['geography.json','application/json']};
 const requests=[];
 const server=createServer((req,res)=>{
   requests.push(req.url);const f=files[req.url.split("?")[0]];
   if(!f){res.writeHead(404).end();return;}
   res.writeHead(200,{'Content-Type':f[1]+'; charset=utf-8'}).end(readFileSync(join(__dirname,'docs',f[0])));
 }).listen(0,'127.0.0.1');
 await once(server,'listening');const url='http://127.0.0.1:'+server.address().port+'/maps/';
 const password='Unrelated long sample secret';
 let browser;
 try{
  browser=await chromium.launch(process.env.ATLAS_CHROMIUM?{executablePath:process.env.ATLAS_CHROMIUM}:{});
  const context=await browser.newContext({acceptDownloads:true});
  const p=await context.newPage();
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  async function name(page,n){await page.goto(url);await page.locator('#name').fill(n);await page.getByRole('button',{name:'Продолжить'}).click();}
  async function create(page,n,pw=password){await name(page,n);await page.locator('#password').fill(pw);await page.locator('#confirmPass').fill(pw);await page.getByRole('button',{name:'Создать карту'}).click();await page.locator('#title').getByText(n,{exact:true}).waitFor();}
  async function write(kind,note){
   await p.locator('#eventKind').selectOption(kind);await p.locator('#eventNote').fill(note);
   await p.getByRole('button',{name:'Добавить в журнал'}).click();
   await p.locator('.history').getByText(note,{exact:true}).waitFor();
  }
  await create(p,'Test Clan A');
  assert.match(await p.locator('header').evaluate(el=>getComputedStyle(el).backgroundImage),/linear-gradient/);
  assert.ok(await p.locator('.city-icon').count()>80);
  await p.locator('#q').fill('2004');
  assert.equal(await p.locator('#borders .territory').count(),91,'every city or landmark has a territory');
  assert.equal(await p.locator('#borders [data-geometry=verified]').count(),4);
  assert.equal(await p.locator('#borders [data-geometry=schematic]').count(),87);
  assert.equal(await p.locator('#world').getAttribute('viewBox'),'-22 -22 1044 1044');
  assert.ok(Math.abs(await p.locator('#marks .city-name').evaluate(el=>el.getScreenCTM().a*Number(el.getAttribute('font-size')))-15)<.1);
  assert.ok(await p.locator('#marks .rank').evaluate(el=>el.getScreenCTM().a*Number(el.getAttribute('font-size')))>=13.9);
  const territory=p.locator('#borders [data-city="2004"]');
  assert.equal(await territory.getAttribute('data-ownership'),'other');
  const before=await territory.locator('.territory-fill').evaluate(el=>getComputedStyle(el).fill);
  await write('held','Captured safely');
  assert.equal(await territory.getAttribute('data-ownership'),'ours');
  assert.notEqual(await territory.locator('.territory-fill').evaluate(el=>getComputedStyle(el).fill),before);
  await write('lost','Lost safely');
  assert.equal(await territory.getAttribute('data-ownership'),'past');
  assert.equal(await territory.locator('.territory-fill').evaluate(el=>getComputedStyle(el).fill),before);
  assert.equal(await territory.locator('.territory-hatch').getAttribute('fill'),'url(#previously-held)');
  await p.locator('#onlyVerified').check();
  assert.equal(await p.locator('#borders .territory').count(),4);
  await p.locator('#onlyVerified').uncheck();
  await p.locator('#world').dispatchEvent('wheel',{deltaY:-300});
  assert.equal(await p.locator('#world').getAttribute('viewBox'),'-22 -22 1044 1044');
  await p.getByRole('button',{name:'Править'}).first().click();await p.locator('#eventNote').fill('Corrected loss');
  await p.getByRole('button',{name:'Сохранить правку'}).click();
  await p.locator('.history').getByText('Corrected loss',{exact:true}).waitFor();
  await p.getByRole('button',{name:'Брали и потеряли'}).click();
  assert.equal(await p.locator('#table button').count(),1);
  const event=p.waitForEvent('download');await p.getByRole('button',{name:'Скачать зашифрованную копию'}).click();
  const archive=readFileSync(await (await event).path());
  assert.doesNotMatch(archive.toString(),/Captured safely|Corrected loss|Unrelated long sample secret/);
  const store=await p.evaluate(()=>Object.values(localStorage).join(''));
  assert.doesNotMatch(store,/Captured safely|Corrected loss|Unrelated long sample secret/);
  await name(p,' test clan a ');
  await p.locator('#password').fill('Incorrect password here');await p.getByRole('button',{name:'Войти'}).click();
  await p.locator('#loginError').getByText('Неверный пароль или файл изменён.').waitFor();
  await p.locator('#password').fill(password);await p.getByRole('button',{name:'Войти'}).click();
  await p.locator('#title').getByText('Test Clan A',{exact:true}).waitFor();
  await p.locator('#q').fill('2004');await p.locator('.history').getByText('Corrected loss',{exact:true}).waitFor();
  await p.getByRole('button',{name:'Сменить пароль'}).click();
  await p.locator('#oldPassword').fill('Wrong current password');
  await p.locator('#newPassword').fill('A5b6Cd');await p.locator('#repeatPassword').fill('A5b6Cd');
  await p.getByRole('button',{name:'Сохранить пароль'}).click();
  await p.locator('#pwError').getByText('Неверный пароль или файл изменён.').waitFor();
  await p.locator('#oldPassword').fill(password);await p.getByRole('button',{name:'Сохранить пароль'}).click();
  await p.getByText('Пароль изменён. Скачайте новую резервную копию.').waitFor();
  const event2=p.waitForEvent('download');await p.getByRole('button',{name:'Скачать зашифрованную копию'}).click();
  const newArchive=readFileSync(await (await event2).path());
  assert.notDeepEqual(JSON.parse(archive).salt,JSON.parse(newArchive).salt);
  await name(p,'Test Clan A');
  await p.locator('#password').fill(password);await p.getByRole('button',{name:'Войти'}).click();
  await p.locator('#loginError').getByText('Неверный пароль или файл изменён.').waitFor();
  await p.locator('#password').fill('A5b6Cd');await p.getByRole('button',{name:'Войти'}).click();
  await p.locator('#title').getByText('Test Clan A',{exact:true}).waitFor();
  await p.locator('#q').fill('2004');await p.locator('.history').getByText('Corrected loss',{exact:true}).waitFor();
  await create(p,'Test Clan B','Z7x5Rq');await p.getByRole('button',{name:'Журнал',exact:true}).click();
  await p.locator('#table').getByText('Нет записей по выбранным условиям.').waitFor();
  const isolated=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await isolated.goto(url);await isolated.locator('#backupFile').setInputFiles({name:'a.ewatlas',mimeType:'application/json',buffer:archive});
  await isolated.locator('#password').fill(password);await isolated.getByRole('button',{name:'Войти'}).click();
  await isolated.locator('#title').getByText('Test Clan A',{exact:true}).waitFor();
  await isolated.locator('#q').fill('2004');await isolated.locator('.history').getByText('Corrected loss',{exact:true}).waitFor();
  assert.equal(await isolated.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await isolated.locator('#q').fill('2004');
  assert.ok(Math.abs(await isolated.locator('#marks .city-name').evaluate(el=>el.getScreenCTM().a*Number(el.getAttribute('font-size')))-15)<.1);
  assert.deepEqual(errors,[]);assert.ok(requests.every(x=>!x.includes('/api/')));
 }finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
});
