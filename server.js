'use strict';
const {createServer}=require('node:http');
const {randomBytes,createHash,timingSafeEqual,scrypt}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path');
const appRoot=__dirname;
const secret=()=>randomBytes(32).toString('base64url');
const digest=s=>createHash('sha256').update(s).digest('hex');
const isToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const eq=(a,b)=>{if(!a||!b)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const mskDate=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
const {promisify}=require('node:util');const stretch=promisify(scrypt);
const kinds=['held','lost','failed','war','unknown','plan'];
function bad(status,message){throw Object.assign(new Error(message),{status});}
function geography(file){
  const {cities}=JSON.parse(fs.readFileSync(path.join(appRoot,'geography.json'),'utf8'));
  const ids=new Set(cities.map(c=>c.id)), polygons=[];
  if(fs.existsSync(file)){
    const geo=JSON.parse(fs.readFileSync(file,'utf8'));
    if(geo?.coordinateSystem!=='emberwing-server-1-xy' || typeof geo.source!=='string' || !geo.source.trim() || !Array.isArray(geo.polygons)) throw Error('Invalid boundaries schema');
    for(const p of geo.polygons){
      if(!ids.has(p.cityId)||!Array.isArray(p.points)||p.points.length<3||p.points.length>800||p.points.some(q=>!Array.isArray(q)||q.length!==2||q.some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1000)))throw Error('Invalid boundary');
      polygons.push({cityId:p.cityId,points:p.points});
    }
    return {cities,polygons,source:geo.source.slice(0,200)};
  }
  return {cities,polygons,source:null};
}
async function body(req){
  if(!(req.headers['content-type']||'').startsWith('application/json'))bad(415,'Ожидается JSON.');
  let size=0; const chunks=[];
  for await(const chunk of req){ size+=chunk.length;if(size>16384)bad(413,'Запись слишком большая.');chunks.push(chunk); }
  try{const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(v && !Array.isArray(v)&&typeof v==='object')return v;}catch{}
  bad(400,'Некорректная запись.');
}
function makeServer({dbPath=':memory:',createKey='',secureCookies=false,publicOrigin='',legacyCreate=false,geometryPath=path.join(appRoot,'boundaries.json')}={}){
  const geo=geography(geometryPath), ids=new Set(geo.cities.map(c=>c.id));
  const html=fs.readFileSync(path.join(appRoot,'index.html'),'utf8'),js=fs.readFileSync(path.join(appRoot,'app.js'));
  if(dbPath!==':memory:')fs.mkdirSync(path.dirname(dbPath),{recursive:true});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS maps(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_hash TEXT NOT NULL UNIQUE, read_hash TEXT UNIQUE, edit_hash TEXT UNIQUE); CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, map_id TEXT NOT NULL REFERENCES maps(id), city_id INTEGER NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL); CREATE INDEX IF NOT EXISTS events_by_map ON events(map_id,day,id);');
  db.exec('CREATE TABLE IF NOT EXISTS clan_login(name_key TEXT PRIMARY KEY,map_id TEXT UNIQUE NOT NULL REFERENCES maps(id),salt TEXT NOT NULL,password_hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS clan_sessions(hash TEXT PRIMARY KEY,map_id TEXT NOT NULL REFERENCES maps(id),expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS clan_session_expiry ON clan_sessions(expires);');
  const stmt=s=>db.prepare(s);
  const cookieName=secureCookies?'__Host-atlas_session':'atlas_session', maxAge=43200, attempts=new Map();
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
  function cookie(raw,max=maxAge){return cookieName+'='+raw+'; Path=/; Max-Age='+max+'; HttpOnly; SameSite=Strict'+(secureCookies?'; Secure':'');}
  function sessionRaw(req){const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);return isToken(value)?value:null;}
  function startSession(mapId,req){
    const raw=secret(), now=Date.now();
    stmt('DELETE FROM clan_sessions WHERE expires<=?').run(now);
    const previous=sessionRaw(req);
    if(previous)stmt('DELETE FROM clan_sessions WHERE hash=?').run(digest(previous));
    stmt('INSERT INTO clan_sessions VALUES(?,?,?)').run(digest(raw),mapId,now+maxAge*1000);
    return cookie(raw);
  }
  function sameOrigin(req){
    const origin=req.headers.origin, expected=publicOrigin||'http://'+req.headers.host;
    if(req.headers['sec-fetch-site']==='cross-site'||(origin&&origin!==expected))bad(403,'Запрос из другого сайта запрещён.');
  }
  function access(req){
    const t=(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if(!isToken(t)){
      const raw=sessionRaw(req);
      const m=raw&&stmt('SELECT maps.* FROM maps JOIN clan_sessions ON clan_sessions.map_id=maps.id WHERE clan_sessions.hash=? AND clan_sessions.expires>?').get(digest(raw),Date.now());
      if(m)return {m,role:'owner'};
      bad(404,'Карта недоступна. Войдите по названию клана и паролю.');
    }
    const hash=digest(t), m=stmt('SELECT * FROM maps WHERE owner_hash=? OR read_hash=? OR edit_hash=?').get(hash,hash,hash);
    if(!m)bad(404,'Карта недоступна. Проверьте ссылку.');
    return {m,role:eq(m.owner_hash,hash)?'owner':eq(m.edit_hash,hash)?'edit':'read'};
  }
  function entry(o){
    const {cityId,kind,day,note=''}=o;
    if(!ids.has(cityId)||!kinds.includes(kind)||typeof day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(day)||day<'2000-01-01'||day>mskDate()||Number.isNaN(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||typeof note!=='string'||note.length>500)bad(400,'Проверьте город, тип события, дату и заметку.');
    return [cityId,kind,day,note.trim(),new Date().toISOString()];
  }
  const events=m=>stmt('SELECT id,city_id AS cityId,kind,day,note,updated FROM events WHERE map_id=? ORDER BY day DESC,id DESC').all(m.id);
  const csvCell=x=>'"'+String(x??'').replace(/^[\s\uFEFF]*[=+@-]/,"'$&").replaceAll('"','""')+'"';
  const server=createServer(async(req,res)=>{
    const send=(status,value,type='application/json; charset=utf-8',extra={})=>{
      const payload=type.startsWith('application/json')?JSON.stringify(value):value;
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow, noarchive','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",...extra});
      res.end(payload);
    };
    try{
      const p=new URL(req.url,'http://localhost').pathname, method=req.method;
      if(p==='/'&&method==='GET')return send(200,html,'text/html; charset=utf-8');
      if(p==='/app.js'&&method==='GET')return send(200,js,'text/javascript; charset=utf-8');
      if(method!=='GET'&&method!=='HEAD')sameOrigin(req);
      const ip=req.socket.remoteAddress||'local';
      if(p==='/api/clan/check'&&method==='POST'){
        lim('check:'+ip,120,60000);
        const [,key]=normalizeName((await body(req)).name);
        return send(200,{registered:!!stmt('SELECT 1 FROM clan_login WHERE name_key=?').get(key),requireCode:!!createKey});
      }
      if(method==='POST'&&['/api/clan/register','/api/clan/login'].includes(p)){
        lim('auth-ip:'+ip,35);
        const o=await body(req),[name,key]=normalizeName(o.name), register=p.endsWith('/register');
        if(typeof o.password!=='string'||[...o.password].length<12||Buffer.byteLength(o.password)>256)bad(400,register?'Пароль: от 12 символов, не более 256 байт.':'Неверное название клана или пароль.');
        lim('auth-clan:'+key,8);
        if(activeAuth>=4)bad(429,'Слишком много попыток. Попробуйте позже.');
        const login=stmt('SELECT * FROM clan_login WHERE name_key=?').get(key);
        if(register&&login)bad(409,'Клан уже зарегистрирован. Войдите с паролем.');
        if(register&&createKey && (typeof o.key!=='string'||!eq(digest(o.key),digest(createKey))))bad(403,'Неверный код создания.');
        const salt=login?.salt||randomBytes(16).toString('hex');
        let hash;activeAuth++;
        try{hash=(await stretch(o.password,salt,64,{N:32768,r:8,p:1,maxmem:67108864})).toString('hex');}
        finally{activeAuth--;}
        if(!register){
          if(!login||!eq(hash,login.password_hash))bad(401,'Неверное название клана или пароль.');
          return send(200,{ok:true},undefined,{'Set-Cookie':startSession(login.map_id,req)});
        }
        const id=secret();
        db.exec('BEGIN IMMEDIATE');
        try{
          if(stmt('SELECT 1 FROM clan_login WHERE name_key=?').get(key))bad(409,'Клан уже зарегистрирован. Войдите с паролем.');
          stmt('INSERT INTO maps VALUES(?,?,?,?,?)').run(id,name,digest(secret()),null,null);
          stmt('INSERT INTO clan_login VALUES(?,?,?,?)').run(key,id,salt,hash);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return send(201,{ok:true},undefined,{'Set-Cookie':startSession(id,req)});
      }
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
      const {m,role}=access(req);
      if(p==='/api/map'&&method==='GET')return send(200,{name:m.name,role,events:events(m),...geo});
      if(p==='/api/export'&&method==='GET'){
        const cityNames=new Map(geo.cities.map(c=>[c.id,c.name]));
        const csv=[['Город','Тип события','Дата','Заметка'],...events(m).map(e=>[cityNames.get(e.cityId),({held:'Захватили',lost:'Потеряли',failed:'Не взяли',war:'Осада',unknown:'Итог неизвестен',plan:'Цель'})[e.kind],e.day,e.note])].map(row=>row.map(csvCell).join(';')).join('\r\n');
        return send(200,'\uFEFF'+csv,'text/csv; charset=utf-8',{'Content-Disposition':'attachment; filename="city-history.csv"'});
      }
      if(role==='read')bad(403,'Эта ссылка только для просмотра.');
      if(p==='/api/events'&&method==='POST'){
        const vals=entry(await body(req));
        const count=stmt('SELECT count(*) AS n FROM events WHERE map_id=?').get(m.id).n;
        if(count>=10000)bad(409,'Достигнут лимит записей карты.');
        stmt('INSERT INTO events(map_id,city_id,kind,day,note,updated) VALUES(?,?,?,?,?,?)').run(m.id,...vals);
        return send(201,{events:events(m)});
      }
      const eventId=p.match(/^\/api\/events\/([1-9]\d{0,14})$/)?.[1];
      if(eventId && method==='PUT'){
        const vals=entry(await body(req));
        const result=stmt('UPDATE events SET city_id=?,kind=?,day=?,note=?,updated=? WHERE map_id=? AND id=?').run(...vals,m.id,Number(eventId));
        if(!result.changes)bad(404,'Эта запись не найдена в вашей карте.');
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
  const host=process.env.ATLAS_HOST||'127.0.0.1',port=Number(process.env.ATLAS_PORT||8765);
  const createKey=process.env.ATLAS_CREATE_KEY||'';
  if(!['127.0.0.1','::1'].includes(host)&&createKey.length<24)throw Error('Set ATLAS_CREATE_KEY (at least 24 characters) before binding a non-loopback address.');
  const dbPath=process.env.ATLAS_DB||path.join(appRoot,'private','atlas.sqlite');
  makeServer({dbPath,createKey,secureCookies:process.env.ATLAS_SECURE_COOKIES==='1'||!['127.0.0.1','::1'].includes(host),publicOrigin:process.env.ATLAS_PUBLIC_ORIGIN||''}).listen(port,host,()=>console.log('Emberwing Atlas: http://'+host+':'+port+'/'));
}
