'use strict';
const {createServer}=require('node:http');
const {randomBytes,createHash,timingSafeEqual,scrypt}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path');
const appRoot=__dirname, webRoot=path.join(appRoot,'docs');
const secret=()=>randomBytes(32).toString('base64url');
const digest=s=>createHash('sha256').update(s).digest('hex');
const isToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const eq=(a,b)=>{if(!a||!b)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const mskDate=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
const {promisify}=require('node:util');const stretch=promisify(scrypt);
const kinds=['held','lost','failed','war','unknown','plan'];
function bad(status,message){throw Object.assign(new Error(message),{status});}
function geography(file){
  const geo=JSON.parse(fs.readFileSync(path.join(webRoot,'geography.json'),'utf8'));
  const {cities,grid}=geo;
  const ids=new Set(cities.map(c=>c.id)), polygons=[];
  if(grid?.n!==63||!Array.isArray(grid.ids)||grid.ids.length!==grid.n**2||grid.ids.some(id=>id!==0&&!ids.has(id)))throw Error('Invalid territory grid');
  if(!file)return geo;
  if(fs.existsSync(file)){
    const geo=JSON.parse(fs.readFileSync(file,'utf8'));
    if(geo?.coordinateSystem!=='emberwing-server-1-xy' || typeof geo.source!=='string' || !geo.source.trim() || !Array.isArray(geo.polygons)) throw Error('Invalid boundaries schema');
    for(const p of geo.polygons){
      if(!ids.has(p.cityId)||!Array.isArray(p.points)||p.points.length<3||p.points.length>800||p.points.some(q=>!Array.isArray(q)||q.length!==2||q.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1000)))throw Error('Invalid boundary');
      polygons.push({cityId:p.cityId,points:p.points});
    }
    return {cities,grid,polygons,source:geo.source.slice(0,200)};
  }
  return geo;
}
async function body(req,max=16384){
  if(!(req.headers['content-type']||'').startsWith('application/json'))bad(415,'Ожидается JSON.');
  let size=0; const chunks=[];
  if(Number(req.headers['content-length'])>max)bad(413,'Запись слишком большая.');
  for await(const chunk of req.iterator({destroyOnReturn:false})){ size+=chunk.length;if(size>max){req.resume();bad(413,'Запись слишком большая.');}chunks.push(chunk); }
  try{const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(v && !Array.isArray(v)&&typeof v==='object')return v;}catch{}
  bad(400,'Некорректная запись.');
}
function makeServer({dbPath=':memory:',createKey='',secureCookies=false,publicOrigin='',legacyCreate=false,geometryPath,trustProxy=false,sessionSeconds=43200,rememberSeconds=30*86400,botReadToken=""}={}){
  const geo=geography(geometryPath), ids=new Set(geo.cities.map(c=>c.id));
  const html=fs.readFileSync(path.join(webRoot,'index.html'),'utf8').replace(/(<html\b[^>]*?)\s+data-static(?=[\s>])/i,'$1 data-shared');
  if(!/<html\b[^>]*\bdata-shared(?=[\s>])/i.test(html))throw Error('Missing Atlas HTML mode marker');
  const staticFile=new Map([['/',[html,'text/html; charset=utf-8']],...[
    ['app.js','text/javascript; charset=utf-8'],['local-vault.js','text/javascript; charset=utf-8'],
    ['atlas-skin.css','text/css; charset=utf-8'],['geography.json','application/json; charset=utf-8'],
    ['emberwing-bot-dragon.jpg','image/jpeg'],
  ].map(([file,type])=>['/'+file,[fs.readFileSync(path.join(webRoot,file)),type]])]);
  if(dbPath!==':memory:')fs.mkdirSync(path.dirname(dbPath),{recursive:true});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS maps(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_hash TEXT NOT NULL UNIQUE, read_hash TEXT UNIQUE, edit_hash TEXT UNIQUE); CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, map_id TEXT NOT NULL REFERENCES maps(id), city_id INTEGER NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL); CREATE INDEX IF NOT EXISTS events_by_map ON events(map_id,day,id);');
  db.exec('CREATE TABLE IF NOT EXISTS clan_login(name_key TEXT PRIMARY KEY,map_id TEXT UNIQUE NOT NULL REFERENCES maps(id),salt TEXT NOT NULL,password_hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS clan_sessions(hash TEXT PRIMARY KEY,map_id TEXT NOT NULL REFERENCES maps(id),expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS clan_session_expiry ON clan_sessions(expires);');
  const stmt=s=>db.prepare(s);
  function addColumn(table,column,definition){
    if(!stmt('PRAGMA table_info('+table+')').all().some(c=>c.name===column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+definition);
  }
  addColumn('clan_login','owner_salt','TEXT');
  addColumn('clan_login','owner_code_hash','TEXT');
  addColumn('clan_sessions','remembered','INTEGER NOT NULL DEFAULT 0');
  const cookieName=secureCookies?'__Host-atlas_session':'atlas_session', attempts=new Map();
  let activeAuth=0;
  function lim(k,n,ms=900000){
    const now=Date.now();
    if(attempts.size>=4000)for(const [a,b] of attempts)if(b.until<=now)attempts.delete(a);
    const old=attempts.get(k),q=old?.until>now?old:{count:0,until:now+ms};
    if(q.count>=n||(!old&&attempts.size>=5000))bad(429,'Слишком много попыток. Попробуйте позже.');
    q.count++;attempts.set(k,q);
  }
  function normalizeName(raw){
    if(typeof raw!=='string')bad(400,'Введите название клана.');
    const name=raw.normalize('NFKC').trim().replace(/\s+/g,' ');
    if(!name||name.length>60||/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(name))bad(400,'Введите название клана (до 60 символов).');
    return [name,name.toLowerCase()];
  }
  function cookie(raw,max){return cookieName+'='+raw+'; Path=/'+(max!==undefined?'; Max-Age='+max:'')+'; HttpOnly; SameSite=Strict'+(secureCookies?'; Secure':'');}
  function sessionRaw(req){const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);return isToken(value)?value:null;}
  function currentSession(req){
    const raw=sessionRaw(req);
    return raw&&stmt('SELECT * FROM clan_sessions WHERE hash=? AND expires>?').get(digest(raw),Date.now());
  }
  function startSession(mapId,req,remembered=false){
    const raw=secret(), now=Date.now();
    stmt('DELETE FROM clan_sessions WHERE expires<=?').run(now);
    const previous=sessionRaw(req);
    if(previous)stmt('DELETE FROM clan_sessions WHERE hash=?').run(digest(previous));
    const maxAge=remembered?rememberSeconds:sessionSeconds;
    stmt('INSERT INTO clan_sessions(hash,map_id,expires,remembered) VALUES(?,?,?,?)').run(digest(raw),mapId,now+maxAge*1000,remembered?1:0);
    return cookie(raw,remembered?maxAge:undefined);
  }
  function sameOrigin(req){
    const origin=req.headers.origin, expected=publicOrigin||(secureCookies?'https://':'http://')+req.headers.host;
    if(req.headers['sec-fetch-site']==='cross-site'||(origin&&origin!==expected))bad(403,'Запрос из другого сайта запрещён.');
  }
  function access(req){
    const t=(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if(!isToken(t)){
      const session=currentSession(req);
      const m=session&&stmt('SELECT * FROM maps WHERE id=?').get(session.map_id);
      if(m)return {m,role:'edit',session};
      bad(404,'Карта недоступна. Войдите по названию клана и паролю.');
    }
    const hash=digest(t), m=stmt('SELECT * FROM maps WHERE owner_hash=? OR read_hash=? OR edit_hash=?').get(hash,hash,hash);
    if(!m)bad(404,'Карта недоступна. Проверьте ссылку.');
    return {m,role:eq(m.owner_hash,hash)?'owner':eq(m.edit_hash,hash)?'edit':'read'};
  }
  function entry(o){
    if(!o||typeof o!=='object'||Array.isArray(o))bad(400,'Некорректная запись.');
    const {cityId,kind,day,note=''}=o;
    if(!ids.has(cityId)||!kinds.includes(kind)||typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||day<'2000-01-01'||day>mskDate()||Number.isNaN(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||typeof note!=='string'||note.length>500)bad(400,'Проверьте город, тип события, дату и заметку.');
    return [cityId,kind,day,note.trim(),new Date().toISOString()];
  }
  const events=m=>stmt('SELECT id,city_id AS cityId,kind,day,note,updated FROM events WHERE map_id=? ORDER BY day DESC,id DESC').all(m.id);
  const validPassword=p=>typeof p==='string'&&[...p].length>=6&&Buffer.byteLength(p)<=256;
  const validOwnerCode=validPassword;
  const hashPassword=async(password,salt)=>(await stretch(password,salt,64,{N:32768,r:8,p:1,maxmem:67108864})).toString('hex');
  async function authWork(fn){
    if(activeAuth>=4)bad(429,'Слишком много попыток. Попробуйте позже.');
    activeAuth++;
    try{return await fn();}finally{activeAuth--;}
  }
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}
  }
  const csvCell=x=>'"'+String(x??'').replace(/^[\s\uFEFF]*[=+@-]/,"'$&").replaceAll('"','""')+'"';
  const server=createServer(async(req,res)=>{
    const send=(status,value,type='application/json; charset=utf-8',extra={})=>{
      const payload=type.startsWith('application/json')&&!Buffer.isBuffer(value)?JSON.stringify(value):value;
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow, noarchive','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",...extra});
      res.end(payload);
    };
    try{
      const p=new URL(req.url,'http://localhost').pathname, method=req.method;
      const asset=staticFile.get(p);
      if(asset&&['GET','HEAD'].includes(method))return send(200,...asset);
      if(method!=='GET'&&method!=='HEAD')sameOrigin(req);
      // Trust the last forwarded address only when the operator explicitly enables a single
      // trusted reverse proxy, and the backend is unreachable directly from the Internet.
      const forwarded=trustProxy&&req.headers['x-forwarded-for']?.split(',').at(-1).trim();
      const ip=forwarded&&require('node:net').isIP(forwarded)?forwarded:req.socket.remoteAddress||'local';
      // Isolated reader, never a map session or a share credential.
      if(p==='/api/bot/v1/snapshot'){
        const supplied=req.headers.authorization||'';
        if(method!=='GET'||req.url!==p||!/^[a-f0-9]{64}$/.test(botReadToken)||
           !eq(supplied,'AtlasRead '+botReadToken))bad(404,'Недоступно.');
        lim('atlas-bot',120,60000);
        const clan=stmt('SELECT map_id FROM clan_login WHERE name_key=?').get('dracarys');
        if(!clan)bad(404,'Недоступно.');
        const rows=stmt('SELECT city_id AS cityId,kind,day FROM events WHERE map_id=? ORDER BY day DESC,id DESC').all(clan.map_id);
        const summaries=new Map();
        for(const row of rows){
          const {cityId,kind,day}=row;
          if(!summaries.has(cityId))summaries.set(cityId,{cityId,last:kind,day});
          const item=summaries.get(cityId);
          if(kind==='held'||kind==='lost'){
            if(!item.ownership){item.ownership=kind;item.ownershipDay=day;}
            item.firstEvidence=day;
          }
          if(kind==='failed'&&!item.failed)item.failed=day;
        }
        const cities=geo.cities.map(({id,name,lv,x,y})=>({id,name,lv,x,y}));
        return send(200,{version:1,scope:'dracarys',asOf:new Date().toISOString(),
          cities,grid:geo.grid,records:[...summaries.values()]});
      }
      if(p==='/api/clan/check'&&method==='POST'){
        lim('check:'+ip,120,60000);
        const [,key]=normalizeName((await body(req)).name);
        return send(200,{registered:!!stmt('SELECT 1 FROM clan_login WHERE name_key=?').get(key),requireCode:!!createKey});
      }
      if(method==='POST'&&['/api/clan/register','/api/clan/login'].includes(p)){
        lim('auth-ip:'+ip,100,60000);
        const o=await body(req),[name,key]=normalizeName(o.name), register=p.endsWith('/register');
        if(!validPassword(o.password))bad(400,register?'Пароль: от 6 символов, не более 256 байт.':'Неверное название клана или пароль.');
        const loginFailures='failure-clan:'+key, ipFailures='failure-ip-clan:'+ip+':'+key;
        if(!register){
          for(const [k,n] of [[loginFailures,50],[ipFailures,8]]){
            const previous=attempts.get(k);
            if(previous?.until>Date.now()&&previous.count>=n)bad(429,'Слишком много неверных паролей. Попробуйте позже.');
          }
        }
        const login=stmt('SELECT * FROM clan_login WHERE name_key=?').get(key);
        if(register&&login)bad(409,'Клан уже зарегистрирован. Войдите с паролем.');
        if(register&&createKey && (typeof o.key!=='string'||!eq(digest(o.key),digest(createKey))))bad(403,'Неверный код создания.');
        const ownerCode=register&&(o.ownerCode??'');
        if(ownerCode!==false&&ownerCode!==''&&(!validOwnerCode(ownerCode)||ownerCode===o.password||ownerCode===createKey))bad(400,'Код владельца: от 6 символов, не совпадает с паролем или кодом создания.');
        const salt=login?.salt||randomBytes(16).toString('hex'),ownerSalt=ownerCode?randomBytes(16).toString('hex'):null;
        const [hash,ownerHash]=await authWork(async()=>[
          await hashPassword(o.password,salt),ownerCode?await hashPassword(ownerCode,ownerSalt):null,
        ]);
        const remembered=o.remember===true;
        if(!register){
          const fresh=stmt('SELECT password_hash,salt FROM clan_login WHERE name_key=?').get(key);
          if(!login||!fresh||fresh.salt!==salt||!eq(hash,fresh.password_hash)){
            lim(ipFailures,8);lim(loginFailures,50);bad(401,'Неверное название клана или пароль.');
          }
          attempts.delete(ipFailures);
          return send(200,{ok:true,remembered},undefined,{'Set-Cookie':startSession(login.map_id,req,remembered)});
        }
        const id=secret();
        transaction(()=>{
          if(stmt('SELECT 1 FROM clan_login WHERE name_key=?').get(key))bad(409,'Клан уже зарегистрирован. Войдите с паролем.');
          stmt('INSERT INTO maps VALUES(?,?,?,?,?)').run(id,name,digest(secret()),null,null);
          stmt('INSERT INTO clan_login(name_key,map_id,salt,password_hash,owner_salt,owner_code_hash) VALUES(?,?,?,?,?,?)').run(key,id,salt,hash,ownerSalt,ownerHash);
        });
        return send(201,{ok:true,remembered},undefined,{'Set-Cookie':startSession(id,req,remembered)});
      }
      if(p==='/api/clan/restore'&&method==='POST')return send(200,{ok:true,restored:!!currentSession(req)});
      if(p==='/api/clan/logout'&&method==='POST'){
        const raw=sessionRaw(req);
        if(raw)stmt('DELETE FROM clan_sessions WHERE hash=?').run(digest(raw));
        return send(200,{ok:true},undefined,{'Set-Cookie':cookie('',0)});
      }
      if(p==='/api/maps'&&method==='POST'&&legacyCreate){
        const {name,key}=await body(req);
        if(createKey && (typeof key!=='string'||!eq(digest(key),digest(createKey))))bad(403,'Неверный код создания.');
        if(typeof name!=='string'||!name.trim()||name.trim().length>80)bad(400,'Укажите имя карты (до 80 символов).');
        const owner=secret(),read=secret(),edit=secret();
        stmt('INSERT INTO maps VALUES(?,?,?,?,?)').run(secret(),name.trim(),digest(owner),digest(read),digest(edit));
        return send(201,{owner,read,edit});
      }
      if(!p.startsWith('/api/'))bad(404,'Страница не найдена.');
      const {m,role,session}=access(req);
      if(p==='/api/map'&&method==='GET'){
        const canRotatePassword=!!(session&&stmt('SELECT owner_code_hash IS NOT NULL as configured FROM clan_login WHERE map_id=?').get(m.id)?.configured);
        return send(200,{name:m.name,role,events:events(m),...geo,canRotatePassword});
      }
      if(p==='/api/clan/password'&&method==='POST'){
        if(!session)bad(403,'Войдите по названию клана и паролю.');
        lim('auth-ip:'+ip,30);lim('rotate-clan:'+m.id,8);
        const {current,next,ownerCode}=await body(req);
        if(!validPassword(current)||!validPassword(next)||next===current)bad(400,'Укажите текущий и новый пароль (от 6 символов).');
        const login=stmt('SELECT * FROM clan_login WHERE map_id=?').get(m.id);
        if(!login?.owner_code_hash)bad(403,'Смена пароля не настроена владельцем.');
        if(!validOwnerCode(ownerCode))bad(403,'Требуется код владельца.');
        if(next===ownerCode)bad(400,'Новый пароль не должен совпадать с кодом владельца.');
        const salt=randomBytes(16).toString('hex');
        const nextHash=await authWork(async()=>{
          const candidate=await hashPassword(ownerCode,login.owner_salt);
          if(!eq(candidate,login.owner_code_hash)||!eq(await hashPassword(current,login.salt),login.password_hash))bad(403,'Неверный текущий пароль или код владельца.');
          return hashPassword(next,salt);
        });
        const newCookie=transaction(()=>{
          const fresh=currentSession(req), existing=stmt('SELECT salt FROM clan_login WHERE map_id=?').get(m.id);
          if(!fresh||fresh.hash!==session.hash||existing?.salt!==login.salt)bad(409,'Состояние входа изменилось. Войдите снова.');
          stmt('UPDATE clan_login SET salt=?,password_hash=? WHERE map_id=?').run(salt,nextHash,m.id);
          stmt('DELETE FROM clan_sessions WHERE map_id=?').run(m.id);
          return startSession(m.id,req,!!session.remembered);
        });
        return send(200,{ok:true},undefined,{'Set-Cookie':newCookie});
      }
      if(p==='/api/import'&&method==='POST'){
        if(!session)bad(403,'Войдите в клан, чтобы перенести журнал.');
        lim('import-ip:'+ip,12);
        const archive=await body(req,8*1024*1024);
        const [,archiveKey]=normalizeName(archive.clan);
        const [,activeKey]=normalizeName(m.name);
        if(archiveKey!==activeKey)bad(409,'Архив относится к другому клану.');
        if(!Array.isArray(archive.events)||archive.events.length>10000)bad(400,'Некорректный архив событий.');
        const rows=archive.events.map(entry), keyOf=(city,kind,day,note)=>JSON.stringify([city,kind,day,note]);
        const added=transaction(()=>{
          if(currentSession(req)?.hash!==session.hash)bad(403,'Войдите в клан повторно.');
          const unique=new Set(events(m).map(e=>keyOf(e.cityId,e.kind,e.day,e.note)));
          const fresh=rows.filter(([city,kind,day,note])=>{
            const key=keyOf(city,kind,day,note);
            if(unique.has(key))return false;
            unique.add(key);return true;
          });
          const count=stmt('SELECT count(*) AS n FROM events WHERE map_id=?').get(m.id).n;
          if(count+fresh.length>10000)bad(409,'Достигнут лимит записей карты. Архив не изменил журнал.');
          const insert=stmt('INSERT INTO events(map_id,city_id,kind,day,note,updated) VALUES(?,?,?,?,?,?)');
          // UI journal orders equal dates by ascending ID before reversing for display.
          // Preserve source tie order by expecting archive entries oldest-first for that date.
          for(const row of fresh)insert.run(m.id,...row);
          return fresh.length;
        });
        return send(200,{events:events(m),added,skipped:rows.length-added});
      }
      if(p==='/api/export'&&method==='GET'){
        const cityNames=new Map(geo.cities.map(c=>[c.id,c.name]));
        const csv=[['Город','Тип события','Дата','Заметка'],...events(m).map(e=>[cityNames.get(e.cityId),({held:'Захватили',lost:'Потеряли',failed:'Не взяли',war:'Осада',unknown:'Итог неизвестен',plan:'Цель'})[e.kind],e.day,e.note])].map(row=>row.map(csvCell).join(';')).join('\r\n');
        return send(200,'\uFEFF'+csv,'text/csv; charset=utf-8',{'Content-Disposition':'attachment; filename="city-history.csv"'});
      }
      if(role==='read')bad(403,'Эта ссылка только для просмотра.');
      if(p==='/api/events'&&method==='POST'){
        const vals=entry(await body(req));
        if(session&&currentSession(req)?.hash!==session.hash)bad(403,'Войдите в клан повторно.');
        const count=stmt('SELECT count(*) AS n FROM events WHERE map_id=?').get(m.id).n;
        if(count>=10000)bad(409,'Достигнут лимит записей карты.');
        stmt('INSERT INTO events(map_id,city_id,kind,day,note,updated) VALUES(?,?,?,?,?,?)').run(m.id,...vals);
        return send(201,{events:events(m)});
      }
      const eventId=p.match(/^\/api\/events\/([1-9]\d{0,14})$/)?.[1];
      if(eventId && method==='PUT'){
        const input=await body(req),vals=entry(input),id=Number(eventId);
        if(session&&currentSession(req)?.hash!==session.hash)bad(403,'Войдите в клан повторно.');
        if(input.expectedUpdated!==undefined&&(typeof input.expectedUpdated!=='string'||input.expectedUpdated.length>64))bad(400,'Некорректная версия записи.');
        transaction(()=>{
          const previous=stmt('SELECT updated FROM events WHERE map_id=? AND id=?').get(m.id,id);
          if(!previous)bad(404,'Эта запись не найдена в вашей карте.');
          if(input.expectedUpdated!==undefined&&input.expectedUpdated!==previous.updated)bad(409,'Запись уже изменил другой участник. Обновите журнал и повторите правку.');
          const last=Date.parse(previous.updated);
          if(Number.isFinite(last)&&last>=Date.parse(vals[4]))vals[4]=new Date(last+1).toISOString();
          stmt('UPDATE events SET city_id=?,kind=?,day=?,note=?,updated=? WHERE map_id=? AND id=? AND updated=?').run(...vals,m.id,id,previous.updated);
        });
        return send(200,{events:events(m)});
      }
      if(p==='/api/share'&&method==='POST'){
        if(role!=='owner')bad(403,'Управлять ссылками может только владелец.');
        const {scope,mode}=await body(req);
        if(!['read','edit'].includes(scope)||!['renew','revoke'].includes(mode))bad(400,'Некорректное действие.');
        const token=mode==='renew'?secret():null;
        stmt(scope==='read'?'UPDATE maps SET read_hash=? WHERE id=?':'UPDATE maps SET edit_hash=? WHERE id=?').run(token?digest(token):null,m.id);
        return send(200,{token});
      }
      bad(404,'Страница не найдена.');
    }catch(e){if(!res.headersSent)send(e.status||500,{error:e.status?e.message:'Сервис временно недоступен.'});}
  });
  server.on('close',()=>db.close());
  return server;
}
module.exports={makeServer};
if(require.main===module){
  const host=process.env.ATLAS_HOST||'127.0.0.1',port=Number(process.env.ATLAS_PORT||process.env.PORT||8765);
  const openRegistration=process.env.ATLAS_OPEN_REGISTRATION==='1';
  const createKey=openRegistration?'':process.env.ATLAS_CREATE_KEY||'';
  const publicOrigin=process.env.ATLAS_PUBLIC_ORIGIN||'';
  const production=process.env.NODE_ENV==='production'||publicOrigin!==''||!['127.0.0.1','::1'].includes(host);
  if(production&&!openRegistration&&createKey.length<24)throw Error('Set ATLAS_CREATE_KEY (at least 24 characters) or explicitly allow open registration with ATLAS_OPEN_REGISTRATION=1.');
  if(production&&(!publicOrigin.startsWith('https://')||new URL(publicOrigin).origin!==publicOrigin))throw Error('Set ATLAS_PUBLIC_ORIGIN to the exact HTTPS origin without a trailing slash.');
  const dbPath=process.env.ATLAS_DB||path.join(appRoot,'private','atlas.sqlite');
  makeServer({dbPath,createKey,botReadToken:process.env.ATLAS_DRACARYS_READ_TOKEN||'',secureCookies:production||process.env.ATLAS_SECURE_COOKIES==='1',publicOrigin,trustProxy:process.env.ATLAS_TRUST_PROXY==='1'}).listen(port,host,()=>console.log('Emberwing Atlas: http://'+host+':'+port+'/'));
}
