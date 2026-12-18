'use strict';
const {createServer}=require('node:http');
const {randomBytes,createHash,timingSafeEqual}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),path=require('node:path');
const appRoot=__dirname;
const secret=()=>randomBytes(32).toString('base64url');
const digest=s=>createHash('sha256').update(s).digest('hex');
const isToken=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const eq=(a,b)=>{if(!a||!b)return false;const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const mskDate=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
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
function makeServer({dbPath=':memory:',createKey='',geometryPath=path.join(appRoot,'boundaries.json')}={}){
  const geo=geography(geometryPath), ids=new Set(geo.cities.map(c=>c.id));
  const html=fs.readFileSync(path.join(appRoot,'index.html'),'utf8'),js=fs.readFileSync(path.join(appRoot,'app.js'));
  if(dbPath!==':memory:')fs.mkdirSync(path.dirname(dbPath),{recursive:true});
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS maps(id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_hash TEXT NOT NULL UNIQUE, read_hash TEXT UNIQUE, edit_hash TEXT UNIQUE); CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, map_id TEXT NOT NULL REFERENCES maps(id), city_id INTEGER NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL); CREATE INDEX IF NOT EXISTS events_by_map ON events(map_id,day,id);');
  const stmt=s=>db.prepare(s);
  function access(req){
    const t=(req.headers.authorization||'').match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if(!isToken(t))bad(404,'Карта недоступна. Проверьте ссылку.');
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
      if(p==='/api/maps'&&method==='POST'){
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
  makeServer({dbPath,createKey}).listen(port,host,()=>console.log('Emberwing Atlas: http://'+host+':'+port+'/'));
}
