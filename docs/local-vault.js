'use strict';
globalThis.atlasVault=(()=>{
 const utf=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
 const prefix='emberwing.atlas.v1:', rounds=600000, cap=2_500_000;
 let session=null,incoming=null,geo=null;
 const err=s=>{throw Error(s);};
 const clean=v=>String(v??'').normalize('NFKC').trim().replace(/\s+/g,' ');
 const norm=v=>clean(v).toLowerCase();
 const today=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
 const kinds=new Set(['held','lost','failed','war','unknown','plan']);
 const bytes=n=>crypto.getRandomValues(new Uint8Array(n));
 const b64=arr=>{
   let text='';for(let i=0;i<arr.length;i+=16000)text+=String.fromCharCode(...arr.subarray(i,i+16000));return btoa(text);
 };
 const un64=(t,min,max)=>{
   if(typeof t!=='string'||t.length>Math.ceil(max/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(t))err('Повреждённый архив.');
   const result=Uint8Array.from(atob(t),c=>c.charCodeAt(0));
   if(result.length<min||result.length>max||b64(result)!==t)err('Повреждённый архив.');
   return result;
 };

 const rememberPointer=prefix+'remember/device-token', rememberDB='emberwing.atlas.remember.v1';
 let generation=0;
 function rememberToken(){return localStorage.getItem(rememberPointer);}
 function useRemember(mode,op){
   return new Promise((resolve,reject)=>{
     let settled=false,db=null,tx=null;
     const finish=(error,result)=>{
       if(settled)return;
       settled=true;clearTimeout(timer);
       if(error){try{tx?.abort();}catch{}}
       db?.close();
       if(error)reject(error);else resolve(result);
     };
     const timer=setTimeout(()=>finish(Error('Trusted-browser storage did not respond')),1800);
     try{
       const open=indexedDB.open(rememberDB,1);
       open.onupgradeneeded=()=>{if(!open.result.objectStoreNames.contains('device'))open.result.createObjectStore('device');};
       open.onerror=()=>finish(open.error||Error('Cannot open trusted-browser storage'));
       open.onblocked=()=>finish(Error('Trusted-browser storage is blocked'));
       open.onsuccess=()=>{
         if(settled){open.result.close();return;}
         db=open.result;
         db.onversionchange=()=>finish(Error('Trusted-browser storage changed'));
         try{
           tx=db.transaction('device',mode);
           const req=op(tx.objectStore('device'));
           tx.oncomplete=()=>finish(null,req.result);
           tx.onerror=tx.onabort=()=>finish(tx.error||req.error||Error('Trusted-browser storage error'));
         }catch(e){finish(e);}
       };
     }catch(e){finish(e);}
   });
 }
 function authLock(fn){return locked(rememberPointer,fn);}
 function forgetPointer(token){
   try{
     if(token===undefined||rememberToken()===token)localStorage.removeItem(rememberPointer);
     return token===undefined?!rememberToken():rememberToken()!==token;
   }catch{return false;}
 }
 async function forgetLogin(){
   const revoked=forgetPointer();
   try{await useRemember('readwrite',store=>store.delete('current'));return true;}
   catch{return revoked;}
 }
 async function trustLogin(active,wanted,version){
   return authLock(async()=>{
     if(generation!==version||session!==active)return false;
     if(!wanted){
       try{if(!rememberToken())return false;}catch{}
     }
     const revoked=forgetPointer();
     if(!wanted||!revoked){await forgetLogin();return false;}
     const token=b64(bytes(18));
     try{
       // The current PBKDF2-derived AES key is already nonextractable. Store
       // the structured-cloned CryptoKey, never the entered password.
       await useRemember('readwrite',store=>store.put({token,clan:active.name,salt:active.salt,key:active.key},'current'));
       if(generation!==version||session!==active||parse(read(active.name)).salt!==active.salt)return false;
       localStorage.setItem(rememberPointer,token);
       return rememberToken()===token;
     }catch{return false;}
   }).catch(()=>false);
 }
 async function restoreLogin(){
   const version=generation;
   return authLock(async()=>{
     if(session||incoming||version!==generation)return false;
     let token, record;
     try{
       token=rememberToken();
       if(!token)return false;
       record=await useRemember('readonly',store=>store.get('current'));
     }catch{return false;}
     // A temporarily unavailable map is not evidence that the stored key failed.
     try{await geography();}catch{return false;}
     let restored,current;
     try{
       if(record?.token!==token||typeof record.clan!=='string'||
         record.key?.type!=='secret'||record.key.extractable!==false||
         record.key.algorithm?.name!=='AES-GCM')throw Error('Invalid remembered key');
       current=read(record.clan);
       const parsed=parse(current);
       if(parsed.clan!==record.clan||parsed.salt!==record.salt)throw Error('Remembered key expired');
       restored=await unlockWithKey(current,record.key);
     }catch{
       forgetPointer(token);
       try{await useRemember('readwrite',store=>store.delete('current'));}catch{}
       return false;
     }
     if(session||incoming||version!==generation||rememberToken()!==token||read(record.clan)!==current)return false;
     session=restored;
     return true;
   }).catch(()=>false);
 }

 const aad=(name,salt)=>utf.encode('emberwing-atlas/v1/'+salt+'/'+norm(name));
 const storageKey=name=>prefix+norm(name);
 function nameOf(raw){
   const n=clean(raw);
   if(!n||n.length>60||/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(n))err('Введите название клана (до 60 символов).');
   return n;
 }
 function parse(raw){
   if(typeof raw!=='string'||raw.length>cap)err('Архив слишком большой.');
   let t;
   try{t=JSON.parse(raw);}catch{err('Это не архив атласа.');}
   if(t?.format!=='emberwing-atlas-v1'||typeof t.clan!=='string'||nameOf(t.clan)!==t.clan||t.rounds!==rounds)err('Это не архив атласа.');
   un64(t.salt,16,16);un64(t.iv,12,12);un64(t.data,17,1_850_000);return t;
 }
 async function derive(password,salt){
   if(typeof password!=='string'||utf.encode(password).length>256)err('Проверьте пароль.');
   const h=await crypto.subtle.importKey('raw',utf.encode(password),'PBKDF2',false,['deriveKey']);
   return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:un64(salt,16,16),iterations:rounds},h,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 }
 async function encrypt(clan,salt,key,value){
   const iv=bytes(12);
   const ct=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(clan,salt)},key,utf.encode(JSON.stringify(value)));
   const raw=JSON.stringify({format:'emberwing-atlas-v1',clan,rounds,salt,iv:b64(iv),data:b64(new Uint8Array(ct))});
   if(raw.length>cap)err('Журнал достиг предельного размера. Сделайте резервную копию.');
   return raw;
 }
 async function unlock(raw,password){
   const t=parse(raw);
   return unlockWithKey(raw,await derive(password,t.salt));
 }
 async function unlockWithKey(raw,key){
   const t=parse(raw);
   let v;
   try{
     const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:un64(t.iv,12,12),additionalData:aad(t.clan,t.salt)},key,un64(t.data,17,1_850_000));
     v=JSON.parse(dec.decode(clear));
   }catch{err('Неверный пароль или файл изменён.');}
   if(!v||typeof v.id!=='string'||!Number.isSafeInteger(v.rev)||v.rev<0||!Number.isSafeInteger(v.next)||v.next<1||!Array.isArray(v.events)||v.events.length>10000)err('Неподдерживаемый журнал.');
   const known=new Set(), cities=new Set((await geography()).cities.map(c=>c.id));
   for(const e of v.events){
     if(!e||!Number.isSafeInteger(e.id)||e.id<1||e.id>=v.next||known.has(e.id)||!cities.has(e.cityId)||!kinds.has(e.kind)||!validDay(e.day)||typeof e.note!=='string'||e.note.length>500)err('Неподдерживаемая запись в архиве.');
     known.add(e.id);
   }
   return {name:t.clan,salt:t.salt,key,value:v,raw};
 }
 async function locked(key,fn){
   return navigator.locks?.request?navigator.locks.request(key,fn):fn();
 }
 function read(name){return localStorage.getItem(storageKey(name));}
 function save(name,raw){
   try{localStorage.setItem(storageKey(name),raw);}
   catch{err('Браузер не смог сохранить журнал. Освободите место и повторите.');}
 }
 async function geography(){
   if(!geo){
     const res=await fetch('./geography.json',{cache:'no-cache'});
     if(!res.ok)err('Не удалось загрузить координаты городов.');
     const data=await res.json();
     if(!Array.isArray(data.cities))err('Координаты городов недоступны.');
     geo={cities:data.cities,polygons:data.polygons||[],grid:data.grid||null,source:data.source||null};
   }
   return geo;
 }
 function validDay(d){
   return typeof d==='string'&&/^\d{4}-\d\d-\d\d$/.test(d)&&d>='2000-01-01'&&!Number.isNaN(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
 }
 const list=()=>[...session.value.events].sort((a,b)=>b.day.localeCompare(a.day)||b.id-a.id);
 function requireOpen(){if(!session)err('Введите название клана и пароль.');}
 async function request(url,method,payload){
   if(url==='/api/clan/restore')return {ok:true,restored:await restoreLogin()};
   if(url==='/api/clan/check'){
     const n=nameOf(payload.name);
     return {registered:!!read(n)||!!(incoming&&norm(incoming.name)===norm(n)),requireCode:false};
   }
   if(url==='/api/clan/register'){
     const version=++generation;
     const n=nameOf(payload.name),password=payload.password;
     if(typeof password!=='string'||[...password].length<6||utf.encode(password).length>256)err('Нужно не менее 6 символов, максимум 256 байт.');
     if(incoming)err('Сначала завершите импорт или отмените его.');
     await geography();
     const salt=b64(bytes(16)),key=await derive(password,salt);
     const value={id:crypto.randomUUID(),rev:0,next:1,events:[]};
     const raw=await encrypt(n,salt,key,value);
     await locked(storageKey(n),()=>{
       if(read(n))err('Клан уже есть в этом браузере. Войдите с паролем.');
       save(n,raw);session={name:n,salt,key,value,raw};
     });
     return {ok:true,remembered:await trustLogin(session,payload.remember===true,version)};
   }
   if(url==='/api/clan/login'){
     const version=++generation;
     const n=nameOf(payload.name),password=payload.password;
     const imported=incoming&&norm(incoming.name)===norm(n)?incoming:null;
     if(imported){
       const entry=await unlock(imported.raw,password);
       await locked(storageKey(n),async()=>{
         const current=read(n);
         if(current&&current!==entry.raw){
           let old;try{old=await unlock(current,password);}catch{err('Карта с таким названием уже есть. Импорт ничего не заменил.');}
           const a=old.value,b=entry.value;
           if(a.id!==b.id||a.rev>=b.rev)err('В этом браузере уже есть эта или другая версия карты. Импорт ничего не заменил.');
           if(!confirm('Заменить местный журнал более новой резервной копией?'))err('Импорт отменён.');
           if(read(n)!==current)err('Журнал изменён в другой вкладке. Повторите импорт.');
         }
         save(n,entry.raw);session=entry;incoming=null;
       });
     }else{
       const raw=read(n);if(!raw)err('Клана нет в этом браузере. Импортируйте архив или создайте карту.');
       session=await unlock(raw,password);
     }
     return {ok:true,remembered:await trustLogin(session,payload.remember===true,version)};
   }
   if(url==='/api/clan/logout'){
     generation++;session=null;incoming=null;
     if(!await authLock(forgetLogin).catch(()=>false)){
       err('Не удалось удалить сохранённый вход. Очистите данные этого сайта в настройках браузера.');
     }
     return {ok:true};
   }
   requireOpen();
   if(url==='/api/clan/password'){
     const active=session, p=payload;
     if(!p||typeof p.next!=='string'||[...p.next].length<6||utf.encode(p.next).length>256)err('Новый пароль: от 6 символов, максимум 256 байт.');
     if(p.current===p.next)err('Новый пароль должен отличаться от текущего.');
     return locked(storageKey(active.name),async()=>{
       if(session!==active||read(active.name)!==active.raw)err('Журнал изменён в другой вкладке. Войдите заново.');
       await unlock(active.raw,p.current);
       const value=structuredClone(active.value);value.rev++;
       const salt=b64(bytes(16)),key=await derive(p.next,salt),raw=await encrypt(active.name,salt,key,value);
       if(session!==active||read(active.name)!==active.raw)err('Журнал изменён в другой вкладке. Войдите заново.');
       save(active.name,raw);
       generation++;
       session={name:active.name,salt,key,value,raw};
       forgetPointer();
       await authLock(forgetLogin).catch(()=>false);
       return {ok:true};
     });
   }
   if(url==='/api/map')return {name:session.name,role:'owner',events:list(),...await geography()};
   if(url==='/api/events'||/^\/api\/events\/\d+$/.test(url)){
     const active=session, p=payload;
     if(!(await geography()).cities.some(c=>c.id===p.cityId)||!kinds.has(p.kind)||!validDay(p.day)||p.day>today()||typeof p.note!=='string'||p.note.length>500)err('Проверьте город, тип события, дату и заметку.');
     return locked(storageKey(active.name),async()=>{
       if(active!==session||active.raw!==read(active.name))err('Журнал изменён в другой вкладке. Войдите заново.');
       const value=structuredClone(active.value);
       const e={cityId:p.cityId,kind:p.kind,day:p.day,note:p.note.trim()};
       if(method==='POST'&&url==='/api/events'){
         if(value.events.length>=10000)err('Достигнут лимит записей.');
         e.id=value.next++;value.events.push(e);
       }else if(method==='PUT'){
         e.id=Number(url.split('/').at(-1));const i=value.events.findIndex(x=>x.id===e.id);
         if(i<0)err('Запись не найдена.');value.events[i]=e;
       }else err('Действие недоступно.');
       value.rev++;
       const raw=await encrypt(active.name,active.salt,active.key,value);
       if(session!==active||read(active.name)!==active.raw)err('Журнал изменён в другой вкладке. Войдите заново.');
       save(active.name,raw);active.value=value;active.raw=raw;
       return {events:list()};
     });
   }
   err('Действие недоступно.');
 }
 return {
   request:async(url,method,payload)=>new Response(JSON.stringify(await request(url,method,payload)),{headers:{'Content-Type':'application/json'}}),
   importFile:async f=>{
     if(!f||f.size>cap)err('Архив слишком большой.');
     const raw=await f.text(),t=parse(raw);incoming={raw,name:t.clan};return t.clan;
   },
   readArchive:async(f,password)=>{
     if(!f||f.size>cap)err('Архив слишком большой.');
     const opened=await unlock(await f.text(),password);
     return {clan:opened.name,events:[...opened.value.events].sort((a,b)=>a.id-b.id).map(({cityId,kind,day,note})=>({cityId,kind,day,note}))};
   },
   cancelImport:()=>{incoming=null;},
   backup:()=>{requireOpen();return read(session.name)||session.raw;}
 };
})();
