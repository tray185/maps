'use strict';
const $=id=>document.getElementById(id);
const token=null;
const labels={held:'Захватили',lost:'Потеряли',failed:'Не взяли',war:'Осада',unknown:'Итог неизвестен',plan:'Цель'};

const today=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
let data,active,tab='map',cx=500,cy=500,z=1,editing=null,drag=null,dragged=false,linkValues={};
function el(tag,txt,parent){const n=document.createElement(tag);if(txt!=null)n.textContent=txt;if(parent)parent.append(n);return n;}
function svg(tag,attrs,parent){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent.append(n);return n;}
function route(t){return location.origin+location.pathname+'#'+t;}
async function req(url,method='GET',json){
  return atlasVault.request(url,method,json);
}

function links(){
  const place=$('generated');place.replaceChildren();
  for(const [role,key] of Object.entries(linkValues)){
    if(!key)continue;
    const label=el('label',({owner:'Владелец',read:'Просмотр',edit:'Редактор'})[role],place),field=el('input',null,place);
    field.readOnly=true;field.value=route(key);field.id='link-'+role;label.htmlFor=field.id;
    const b=el('button','Копировать',place);b.onclick=async()=>{try{await navigator.clipboard.writeText(field.value);$('msg').textContent='Ссылка скопирована.'}catch{field.select();$('msg').textContent='Скопируйте выделенную ссылку.'}};
  }
}
function drawAxes(){
  const a=$('axes');
  for(let i=0;i<=1000;i+=100){
    svg('text',{x:i,y:1020,fill:'#506784','font-size':14,'text-anchor':'middle'},a).textContent=i;
    svg('text',{x:-8,y:1005-i,fill:'#506784','font-size':14,'text-anchor':'end'},a).textContent=i;
  }
}
function hist(id){return data.events.filter(e=>e.cityId===id);}
function ownership(id){return hist(id).find(e=>e.kind==='held'||e.kind==='lost')?.kind;}
function paint(id){return ownership(id)||hist(id)[0]?.kind||'none';}
function territoryState(id){return ownership(id)==='held'?'ours':hist(id).some(e=>e.kind==='held'||e.kind==='lost')?'past':'other';}
function status(id){return ({held:'У нас',lost:'Потеряли'})[ownership(id)]||labels[paint(id)]||'Без записи';}
function match(c){const q=$('q').value.trim().toLocaleLowerCase().replace(/[,;\s]+/g,' ');return (!$('lv').value||Number($('lv').value)===c.lv)&&[c.name,c.id,c.x+' '+c.y].some(k=>String(k).toLocaleLowerCase().includes(q));}
function focus(c){active=c;editing=null;cx=c.x;cy=1000-c.y;z=3.4;render();}
function view(){
  const r=$('world').getBoundingClientRect(),aspect=r.height>0?r.width/r.height:1;
  const h=1070/z*Math.max(1,1/aspect),w=h*aspect;
  $('world').setAttribute('viewBox',[cx-w/2,cy-h/2,w,h].join(' '));
  if($('radarView'))for(const [k,v] of Object.entries({x:Math.max(0,cx-w/2),y:Math.max(0,cy-h/2),width:Math.max(0,Math.min(1000,cx+w/2)-Math.max(0,cx-w/2)),height:Math.max(0,Math.min(1000,cy+h/2)-Math.max(0,cy-h/2))}))$('radarView').setAttribute(k,v);
  return {w,h};
}
function draw(){
  const layer=$('marks'), borders=$('borders');layer.replaceChildren();borders.replaceChildren();
  const shown=new Map(data.cities.filter(match).map(c=>[c.id,c]));
  const pointsById=new Map(data.cities.map(c=>[c.id,c]));
  for(const p of data.polygons){
    const c=pointsById.get(p.cityId);if(!c)continue;
    const points=p.points.map(([x,y])=>x+','+(1000-y)).join(' '), state=territoryState(c.id);
    const region=svg('g',{'data-city':c.id,'data-ownership':state,class:'territory'+(c===active?' territory-active':'')},borders);
    svg('polygon',{points,class:'territory-fill'},region);
    if(state==='past')svg('polygon',{points,fill:'url(#previously-held)',class:'territory-hatch'},region);
    svg('polygon',{points,class:'territory-edge','vector-effect':'non-scaling-stroke'},region);
    svg('polygon',{points,class:'territory-trim','vector-effect':'non-scaling-stroke'},region);
    region.onclick=()=>{if(!dragged){active=c;editing=null;render();}};
  }
  for(const c of shown.values()){
    const s=1/Math.pow(z,.7), isActive=c===active;
    const g=svg('g',{transform:'translate('+c.x+' '+(1000-c.y)+') scale('+s+')',class:'marker is-'+territoryState(c.id)+(isActive?' is-active':''),'data-city':c.id,role:'button',tabindex:'0','aria-label':c.name},layer);
    svg('title',{},g).textContent=c.name+' · '+status(c.id);
    if(c.lv<7)svg('use',{href:'#castle',x:0,y:-4,class:'city-icon'},g);
    else svg('text',{x:0,y:0,fill:'#b27a2f',class:'rank','font-size':19,'text-anchor':'middle'},g).textContent=c.id===7000?'♛':'♜';
    const showName=z>2.65||isActive, name=showName?c.name:'', w=showName?Math.min(238,Math.max(22,name.length*6+19)):14;
    const label=svg('g',{transform:'translate('+(-w/2)+' 10)'},g);
    svg('rect',{x:0,y:0,width:w,height:13,rx:4,fill:'#33465b',stroke:'#9baac0','stroke-width':.85,class:'city-sign'},label);
    if(c.lv<7){
      svg('rect',{x:0,y:0,width:13,height:13,rx:3,fill:'#a27242',stroke:'#e8be79','stroke-width':.85},label);
      svg('text',{x:6.5,y:9.6,fill:'#fff1d9','text-anchor':'middle','font-size':8,'font-weight':750,class:'rank'},label).textContent=c.lv;
    }
    if(showName)svg('text',{x:c.lv<7?16:4,y:9.4,fill:'#fff7ed','font-size':8.9,class:'city-name'},label).textContent=name;    const pick=()=>{if(!dragged){active=c;editing=null;render();}};g.onclick=pick;g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick();}};
  }
  view();
}
function drawList(){
  const box=$('table');box.replaceChildren();
  if(tab==='log'){
    for(const entry of data.events){
      const c=data.cities.find(c=>c.id===entry.cityId);
      if(!c||!match(c))continue;
      const b=el('button',entry.day+' · '+c.name+' · '+labels[entry.kind]+(entry.note?' · '+entry.note:''),box);
      b.onclick=()=>focus(c);
    }
  }else{
    for(const c of data.cities.filter(match)){
      const own=ownership(c.id);
      if(tab==='held'&&own!=='held'||tab==='lost'&&own!=='lost'||tab==='ever'&&!own)continue;
      const b=el('button',c.name+' · X '+c.x+' / Y '+c.y+' · '+status(c.id),box);
      b.onclick=()=>focus(c);
    }
  }
  if(!box.children.length)el('p','Нет записей по выбранным условиям.',box);
}
function label(p,txt,id){const n=el('label',txt,p);n.htmlFor=id;}
function showCity(){
  const pane=$('city');pane.replaceChildren();
  if(!active){el('p','Выберите город.',pane);return;}
  const c=active;
  el('div',c.lv===7?'Особый объект':'Город · уровень '+c.lv,pane).className='kicker';
  el('h2',c.name,pane);el('p','X '+c.x+' · Y '+c.y+' · '+status(c.id),pane);
  const a=el('a','Открыть в игре ↗',pane);a.href='https://t.me/emberwing_emb_bot?startapp=map_'+c.x+'_'+c.y;a.target='_blank';a.rel='noopener noreferrer';
  if(data.role!=='read'){
    const existing=hist(c.id).find(e=>e.id===editing);
    el('h3',existing?'Правка записи':'Записать событие',pane);
    const form=el('form',null,pane);
    label(form,'Событие','eventKind');const k=el('select',null,form);k.id='eventKind';
    for(const [value,name] of Object.entries(labels)){const o=el('option',name,k);o.value=value;}
    k.value=existing?.kind||'held';
    label(form,'Дата (МСК)','eventDay');const d=el('input',null,form);d.id='eventDay';d.type='date';d.max=today();d.required=true;d.value=existing?.day||today();
    label(form,'Заметка','eventNote');const n=el('textarea',existing?.note||'',form);n.id='eventNote';n.maxLength=500;
    const row=el('div',null,form);row.className='actions';const b=el('button',existing?'Сохранить правку':'Добавить в журнал',row);b.className='primary';
    if(existing){const cancel=el('button','Отмена',row);cancel.type='button';cancel.onclick=()=>{editing=null;showCity();};}
    const notice=el('p','',form);notice.id='formError';notice.setAttribute('role','status');
    form.onsubmit=async e=>{e.preventDefault();b.disabled=true;notice.textContent='';try{
      const payload={cityId:c.id,kind:k.value,day:d.value,note:n.value};
      const r=await req(existing?'/api/events/'+existing.id:'/api/events',existing?'PUT':'POST',payload);
      data.events=(await r.json()).events;editing=null;render();$('msg').textContent=existing?'Правка сохранена.':'Запись добавлена.';
    }catch(e){notice.textContent=e.message;b.disabled=false;}};
  }
  el('h3','История города',pane);
  for(const e of hist(c.id)){
    const card=el('div',null,pane);card.className='history';
    el('strong',e.day+' · '+labels[e.kind],card);if(e.note)el('p',e.note,card);
    if(data.role!=='read'){const b=el('button','Править',card);b.onclick=()=>{editing=e.id;showCity();$('eventKind').focus();};}
  }
  if(!hist(c.id).length)el('p','Здесь пока нет записей.',pane).className='dim';
}
function render(){
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));
  $('map').hidden=tab!=='map';$('territoryLegend').hidden=tab!=='map';$('table').hidden=tab==='map';$('geo').hidden=tab!=='map';
  if(tab==='map')draw();else drawList();showCity();
}
function zoom(f){z=Math.max(1,Math.min(14,z*f));draw();}
async function init(){
  try{
    data=await (await req('/api/map')).json();
    $('title').textContent=data.name;$('mode').textContent=({owner:'Владелец',edit:'Редактирование',read:'Только просмотр'})[data.role];
    $('links').hidden=true;$('logout').hidden=false;$('board').hidden=false;
    const covered=new Set(data.polygons.map(p=>p.cityId)).size;
    $('geo').textContent=covered?'Границы сверены с игрой: '+covered+' из '+data.cities.length+' объектов. В остальных местах пока только метки.':'Показаны метки городов. Границы пока не добавлены.';
    $('verified').hidden=!covered;
    drawAxes();for(const c of data.cities)svg('circle',{cx:c.x,cy:1000-c.y,r:c.lv===7?10:7,fill:c.lv===7?'#926044':'#596478'},$('radarCities'));render();
  }catch(e){if(token)$('msg').textContent=e.message;else{$('intro').hidden=false;$('name').focus();}}
}
let stage='name';
function setLoginStage(next,requireCode=false){
  stage=next;
  $('passStep').hidden=next==='name';$('confirmStep').hidden=next!=='register';
  $('name').readOnly=next!=='name';$('back').hidden=next==='name';$('createKeyStep').hidden=!requireCode;
  $('password').required=next!=='name';$('confirmPass').required=next==='register';$('key').required=next==='register'&&requireCode;
  $('password').autocomplete=next==='register'?'new-password':'current-password';
  $('loginTitle').textContent=next==='register'?'Создать карту клана':'Вход в атлас';
  $('passLabel').textContent=next==='register'?'Придумайте пароль (от 6 символов)':'Пароль клана';
  $('proceed').textContent=next==='register'?'Создать карту':next==='login'?'Войти':'Продолжить';
  $('loginError').textContent='';
  $(next==='name'?'name':'password').focus();
}
$('back').onclick=()=>{$('password').value='';$('confirmPass').value='';$('key').value='';setLoginStage('name');};
$('clanForm').onsubmit=async e=>{
  e.preventDefault();const button=$('proceed');button.disabled=true;$('loginError').textContent='';
  try{
    const name=$('name').value;
    if(stage==='name'){
      const x=await (await req('/api/clan/check','POST',{name})).json();
      setLoginStage(x.registered?'login':'register',x.requireCode===true);return;
    }
    const password=$('password').value;
    if(stage==='register'&&password!==$('confirmPass').value){$('loginError').textContent='Пароли не совпадают.';return;}
    await req('/api/clan/'+stage,'POST',{name,password,key:$('key').value});
    $('password').value='';$('confirmPass').value='';$('key').value='';$('intro').hidden=true;await init();
  }catch(e){$('loginError').textContent=e.message;}finally{button.disabled=false;}
};
$('logout').onclick=async()=>{try{await req('/api/clan/logout','POST',{});location.reload();}catch(e){$('msg').textContent=e.message;}};
document.querySelectorAll('[data-renew],[data-revoke]').forEach(b=>b.onclick=async()=>{
  if(!confirm('Старая ссылка перестанет открывать карту. Продолжить?'))return;
  b.disabled=true;const scope=b.dataset.renew||b.dataset.revoke;
  try{const r=await (await req('/api/share','POST',{scope,mode:b.dataset.renew?'renew':'revoke'})).json();linkValues[scope]=r.token;links();$('msg').textContent=r.token?'Новая ссылка готова.':'Ссылка отозвана.';}catch(e){$('msg').textContent=e.message;}finally{b.disabled=false;}
});
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render();});
$('q').oninput=()=>{const found=data.cities.filter(match);if(found.length===1){const c=found[0];active=c;editing=null;cx=c.x;cy=1000-c.y;z=3.4;}render();};
$('lv').onchange=render;
$('plus').onclick=()=>zoom(1.5);$('minus').onclick=()=>zoom(1/1.5);
$('radarSvg').onclick=e=>{
 const r=e.currentTarget.getBoundingClientRect();
 cx=Math.max(0,Math.min(1000,(e.clientX-r.left)/r.width*1000));cy=Math.max(0,Math.min(1000,(e.clientY-r.top)/r.height*1000));
 z=Math.max(3.4,z);draw();
};
$('verified').onclick=()=>{
 const points=data.polygons.flatMap(p=>p.points),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
 if(!points.length)return;
 cx=(Math.min(...xs)+Math.max(...xs))/2;cy=1000-(Math.min(...ys)+Math.max(...ys))/2;z=3.1;tab='map';render();
};
$('fit').onclick=()=>{cx=cy=500;z=1;tab='map';render();};
$('world').addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY<0?1.19:1/1.19);},{passive:false});
$('world').onpointerdown=e=>{dragged=false;drag=[e.clientX,e.clientY,cx,cy];};
window.addEventListener('pointermove',e=>{if(!drag)return;const dx=e.clientX-drag[0],dy=e.clientY-drag[1];if(Math.abs(dx)+Math.abs(dy)<5)return;const r=$('world').getBoundingClientRect(),v=view();dragged=true;cx=Math.max(0,Math.min(1000,drag[2]-dx*v.w/r.width));cy=Math.max(0,Math.min(1000,drag[3]-dy*v.h/r.height));view();});
for(const event of ['pointerup','pointercancel'])window.addEventListener(event,()=>{drag=null;setTimeout(()=>dragged=false,100);});
window.addEventListener('resize',()=>{if(data&&tab==='map')view();});
const passForm=$('changePasswordForm');
$('changePassword').onclick=()=>{
  const opening=passForm.hidden;
  passForm.reset();$('pwError').textContent='';passForm.hidden=!opening;
  $('changePassword').setAttribute('aria-expanded',String(opening));
  if(opening)$('oldPassword').focus();
};
$('cancelPassword').onclick=()=>{
  passForm.reset();$('pwError').textContent='';passForm.hidden=true;
  $('changePassword').setAttribute('aria-expanded','false');$('changePassword').focus();
};
passForm.onsubmit=async e=>{
  e.preventDefault();const button=e.submitter;button.disabled=true;$('pwError').textContent='';
  try{
    const current=$('oldPassword').value,next=$('newPassword').value;
    if(next!==$('repeatPassword').value)throw Error('Новые пароли не совпадают.');
    await req('/api/clan/password','POST',{current,next});
    passForm.reset();passForm.hidden=true;$('changePassword').setAttribute('aria-expanded','false');
    $('msg').textContent='Пароль изменён. Скачайте новую резервную копию.';
    $('changePassword').focus();
  }catch(e){$('pwError').textContent=e.message;}finally{button.disabled=false;}
};
$('backup').onclick=()=>{
  try{
    const uri=URL.createObjectURL(new Blob([atlasVault.backup()],{type:'application/json'})),a=el('a','');
    a.href=uri;a.download='emberwing-'+today()+'.ewatlas';document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(uri),1000);
  }catch(e){$('msg').textContent=e.message;}
};
$('importBackup').onclick=()=>$('backupFile').click();
$('backupFile').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  try{
    $('name').value=await atlasVault.importFile(f);setLoginStage('login');
    $('cancelImport').hidden=false;$('back').hidden=true;
    $('loginError').textContent='Введите пароль от этой резервной копии.';
  }catch(e){$('loginError').textContent=e.message;}
};
$('cancelImport').onclick=()=>{
  atlasVault.cancelImport();$('cancelImport').hidden=true;$('name').value='';$('password').value='';setLoginStage('name');
};
window.addEventListener('hashchange',()=>location.reload());
$('intro').hidden=false;
