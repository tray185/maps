'use strict';
const $=id=>document.getElementById(id);
const token=null;
const shared=document.documentElement.hasAttribute('data-shared');
let sharedWrites=0, sharedFetch=false;
const labels={held:'Захватили',lost:'Потеряли',failed:'Не взяли',war:'Осада',unknown:'Итог неизвестен',plan:'Цель'};

const today=()=>new Date(Date.now()+10800000).toISOString().slice(0,10);
let data,active,tab='map',editing=null,linkValues={},schematic=[],original=[],neighbors=new Map();
function el(tag,txt,parent){const n=document.createElement(tag);if(txt!=null)n.textContent=txt;if(parent)parent.append(n);return n;}
function svg(tag,attrs,parent){const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent.append(n);return n;}
function route(t){return location.origin+location.pathname+'#'+t;}
async function req(url,method='GET',json){
  if(!shared)return atlasVault.request(url,method,json);
  const options={method,credentials:'same-origin',cache:'no-store'};
  if(json!==undefined){ options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(json); }
  let r;try{r=await fetch(url,options);}catch{throw Error('Общий журнал недоступен. Проверьте подключение и повторите.');}
  if(!r.ok){const failure=await r.json().catch(()=>({}));throw Error(failure.error||'Не удалось выполнить действие.');}
  return r;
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

function focus(c){active=c;editing=null;render();openCitySheet();}
// Reconstruct only a schematic from public city positions. Measured outlines are independent.
function cityScheme(cities,verified){
  const known=new Set(verified.map(p=>p.cityId));
  const open=cities.filter(c=>!known.has(c.id)).map(c=>({...c,screenY:1000-c.y}));
  const pin=verified.map(p=>p.points.map(([x,y])=>[x,1000-y]));
  function inLoop(points,x,y){
    let inside=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const [a,b]=points[i],[c,d]=points[j];
      if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
    }return inside;
  }
  function axis(origin,step){
    const cuts=[0];for(let i=-150;i<160;i++){const p=+(origin+i*step).toFixed(2);if(p>0&&p<1000)cuts.push(p);}cuts.push(1000);return cuts;
  }
  // Step units are half the measured grid, so closely spaced towers get individual territories.
  const X=axis(498+(26-126)/1.96,32.15/3.92),Y=axis(1000-817+(70-277)/1.54,24.6/3.08);
  const W=X.length-1,H=Y.length-1;
  const cells=Array.from({length:H},(_,j)=>Array.from({length:W},(_,i)=>{
    const x=(X[i]+X[i+1])/2,y=(Y[j]+Y[j+1])/2;
    if(pin.some(p=>inLoop(p,x,y)))return null;
    let closest=null,best=Infinity;
    for(const c of open){
      const d=(c.x-x)**2+(c.screenY-y)**2;
      if(d<best){best=d;closest=c.id;}
    }return closest;
  }));
  return gridRegions(cells,X,Y,open,false);
}
function neighborIndex(grid,cities){
  const adjacent=new Map(cities.map(c=>[c.id,new Set()]));
  const n=grid?.n,ids=grid?.ids;
  if(!Number.isSafeInteger(n)||n<1||!Array.isArray(ids)||ids.length!==n*n)return adjacent;
  function link(a,b){
    if(a!==b&&a!==0&&b!==0&&adjacent.has(a)&&adjacent.has(b)){
      adjacent.get(a).add(b);adjacent.get(b).add(a);
    }
  }
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const i=y*n+x,a=ids[i];
    if(x+1<n)link(a,ids[i+1]);
    if(y+1<n)link(a,ids[i+n]);
  }
  return adjacent;
}
function originalScheme(cities,grid){
  const {n,bs,ids}=grid;
  const axis=Array.from({length:Math.min(n,Math.ceil(999/bs))+1},(_,i)=>Math.min(999,i*bs));
  const w=axis.length-1;
  const cells=Array.from({length:w},(_,row)=>ids.slice(row*n,row*n+w));
  return gridRegions(cells,axis,axis,cities,true);
}
function gridRegions(cells,X,Y,cities,official){
  const W=X.length-1,H=Y.length-1;
  const regions=new Map(cities.map(c=>[c.id,{cityId:c.id,fill:[],edges:[],official}]));
  const cell=(i,j)=>cells[j]?.[i]??null;
  for(let j=0;j<H;j++){
    for(let i=0;i<W;i++){
      const id=cell(i,j),p=regions.get(id);if(!p)continue;
      const l=X[i],r=X[i+1],t=Y[j],b=Y[j+1];
      if(cell(i-1,j)!==id){
        let e=i+1;while(cell(e,j)===id)e++;
        p.fill.push('M'+l+' '+t+'H'+X[e]+'V'+b+'H'+l+'Z');
        p.edges.push('M'+l+' '+t+'V'+b);
      }
      if(cell(i+1,j)!==id)p.edges.push('M'+r+' '+t+'V'+b);
      if(cell(i,j-1)!==id)p.edges.push('M'+l+' '+t+'H'+r);
      if(cell(i,j+1)!==id)p.edges.push('M'+l+' '+b+'H'+r);
    }
  }
  return [...regions.values()].filter(p=>p.fill.length).map(p=>({...p,fill:p.fill.join(''),edges:p.edges.join('')}));
}
function pickCity(c){active=c;editing=null;render();if(atlasTouchLayout()&&!$('citySheet').open)$('openCitySheet').focus({preventScroll:true});}
function draw(){
  const world=$('world'),layer=$('marks'),borders=$('borders');
  layer.replaceChildren();borders.replaceChildren();
  world.setAttribute('viewBox','-22 -22 1044 1044');
  const r=world.getBoundingClientRect();
  const px=Math.min(r.width,r.height)/1044||1;
  const standard=1/px;
  const shown=data.cities.filter(match),compact=atlasTouchLayout();
  const pointsById=new Map(data.cities.map(c=>[c.id,c]));
  const near=neighbors.get(active?.id);
  const pointList=pts=>pts.map(([x,y])=>x+','+(1000-y)).join(' ');
  const regions=data.grid?original:[...($('onlyVerified').checked?[]:schematic),...data.polygons];
  const layerRank=id=>id===active?.id?2:near?.has(id)?1:0;
  for(const p of [...regions].sort((a,b)=>layerRank(a.cityId)-layerRank(b.cityId))){
    const c=pointsById.get(p.cityId);if(!c)continue;
    const approx=!p.points&&!p.official,state=territoryState(c.id),tag=p.points?'polygon':'path';
    const fill=p.points?{points:pointList(p.points)}:{d:p.fill},edge=p.points?fill:{d:p.edges};
    const region=svg('g',{'data-city':c.id,'data-ownership':state,'data-geometry':approx?'schematic':'verified',class:'territory'+(c===active?' territory-active':'')+(near?.has(c.id)?' territory-neighbor':'')},borders);
    svg(tag,{...fill,class:'territory-fill'},region);
    if(state==='past')svg(tag,{...fill,fill:'url(#previously-held)',class:'territory-hatch'},region);
    svg(tag,{...edge,class:'territory-edge','vector-effect':'non-scaling-stroke'},region);
    if(!approx)svg(tag,{...edge,class:'territory-trim','vector-effect':'non-scaling-stroke'},region);
    region.onclick=()=>pickCity(c);
  }
  const metrics=document.createElement('canvas').getContext('2d');
  const nameFont=12,nameHeight=20,namePad=7;
  metrics.font='750 '+nameFont+'px system-ui, sans-serif';
  const occupied=[];
  const markerBoxes=shown.map(c=>[c,c.x*px-10,(1000-c.y)*px-14,20,36]);
  const intersects=(a,b)=>a[0]<b[0]+b[2]+2&&a[0]+a[2]+2>b[0]&&a[1]<b[1]+b[3]+2&&a[1]+a[3]+2>b[1];
  const maxNameBox=Math.max(106,Math.min(255,Math.min(r.width,r.height)-20));
  const candidates=[...shown].sort((a,b)=>a===active?-1:b===active?1:b.lv-a.lv);
  const placements=new Map();
  for(const c of candidates){
    const x=c.x*px,y=(1000-c.y)*px;
    const w=Math.min(maxNameBox,Math.ceil(metrics.measureText(c.name).width)+namePad*2);
    const left=Math.max(-17,Math.min(x-w/2,1000*px+17-w));
    // Keep the entire name on the map, including the cities near the southern edge.
    const top=y+22+nameHeight>1000*px+15?y-nameHeight-18:y+22;
    const box=[left,top,w,nameHeight];
    if(c===active||((!compact||shown.length<=5)&&!occupied.some(b=>intersects(box,b))&&!markerBoxes.some(([other,...b])=>other!==c&&intersects(box,b)))){
      occupied.push(box);placements.set(c.id,{w,dx:left-x,dy:top-y});
    }
  }
  for(const c of [...shown].sort((a,b)=>Number(a===active)-Number(b===active))){
    const isActive=c===active,s=standard;
    const g=svg('g',{transform:'translate('+c.x+' '+(1000-c.y)+') scale('+s+')',class:'marker is-'+territoryState(c.id)+(isActive?' is-active':'')+(near?.has(c.id)?' marker-neighbor':''),'data-city':c.id,role:'button',tabindex:'0','aria-label':c.name+(c.lv<7?' · уровень '+c.lv:'')},layer);
    svg('title',{},g).textContent=c.name+(c.lv<7?' · уровень '+c.lv:'')+' · '+status(c.id);
    if(compact&&!isActive&&c.lv<7&&shown.length>5){
      svg('circle',{r:8.25,class:'city-mobile-marker'},g);
      svg('text',{x:0,y:3.6,'text-anchor':'middle','font-size':10.5,class:'city-mobile-rank'},g).textContent=c.lv;
      g.onclick=()=>pickCity(c);g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pickCity(c);}};
      continue;
    }
    if(c.lv<7)svg('use',{href:'#castle',x:0,y:-4,class:'city-icon'},g);
    else svg('text',{x:0,y:0,fill:'#b27a2f',class:'rank','font-size':19,'text-anchor':'middle'},g).textContent=c.id===7000?'♛':'♜';
    // Every ordinary city has a legible level badge even if its long name won't fit.
    if(c.lv<7){
      svg('rect',{x:-9,y:1,width:18,height:20,rx:4,fill:'#82542c',stroke:'#ffdfa7','stroke-width':1},g);
      svg('text',{x:0,y:15.5,fill:'#fff8eb','text-anchor':'middle','font-size':14,'font-weight':800,class:'rank'},g).textContent=c.lv;
    }
    const p=placements.get(c.id);
    if(p){
      const plaque=svg('g',{class:'city-label',transform:'translate('+p.dx+' '+p.dy+')'},g);
      svg('rect',{x:0,y:0,width:p.w,height:nameHeight,rx:4,fill:'#33465b',stroke:'#e9dac7','stroke-width':1,class:'city-sign'},plaque);
      const measured=metrics.measureText(c.name).width;
      const attrs={x:p.w/2,y:14,fill:'#fff8eb','text-anchor':'middle','font-size':nameFont,class:'city-name'};
      if(measured>p.w-2*namePad)Object.assign(attrs,{textLength:p.w-2*namePad,lengthAdjust:'spacingAndGlyphs'});
      svg('text',attrs,plaque).textContent=c.name;
    }
    g.onclick=()=>pickCity(c);g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pickCity(c);}};
  }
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
  const title=el('h2',c.name,pane);title.tabIndex=-1;
  const ownership=territoryState(c.id);
  const badge=el('span',({ours:'Наш',other:'Не отмечен нашим',past:'Брали раньше'})[ownership],pane);
  badge.className='ownership-badge';badge.dataset.ownership=ownership;
  el('p','X '+c.x+' · Y '+c.y+' · '+status(c.id),pane);
  const a=el('a','Открыть в игре ↗',pane);a.href='https://t.me/emberwing_emb_bot?startapp=map_'+c.x+'_'+c.y;a.target='_blank';a.rel='noopener noreferrer';
  const section=el('section',null,pane);section.className='city-neighbors';section.setAttribute('aria-labelledby','city-neighbors-heading');
  const heading=el('h3','Соседние города',section);heading.id='city-neighbors-heading';
  const near=neighbors.get(c.id);
  const cities=data.cities.filter(other=>near?.has(other.id)).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  if(cities.length){
    const row=el('div',null,section);row.className='city-neighbor-list';
    for(const other of cities){
      const b=el('button',other.name,row);b.type='button';b.dataset.neighborId=other.id;
      b.onclick=()=>{
        if(!match(other)){$('q').value='';$('lv').value='';}
        tab='map';pickCity(other);$('city').querySelector('h2')?.focus({preventScroll:true});
      };
    }
  }else{
    el('p',data.grid?'Общих границ с другими городами нет.':'Нет точных данных о границах.',section).className='dim';
  }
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
      if(shared&&existing?.updated)payload.expectedUpdated=existing.updated;
      if(shared)sharedWrites++;
      const r=await req(existing?'/api/events/'+existing.id:'/api/events',existing?'PUT':'POST',payload);
      data.events=(await r.json()).events;editing=null;render();
      const confirmation=existing?'Правка сохранена.':'Запись добавлена.';
      const feedback=$('citySheet').open?$('formError'):null;
      if(feedback){feedback.classList.add('saved-msg');feedback.textContent=confirmation;}
      else $('msg').textContent=confirmation;
    }catch(e){notice.textContent=e.message;b.disabled=false;}finally{if(shared)sharedWrites++;}};
  }
  el('h3','История города',pane);
  for(const e of hist(c.id)){
    const card=el('div',null,pane);card.className='history';
    el('strong',e.day+' · '+labels[e.kind],card);if(e.note)el('p',e.note,card);
    if(data.role!=='read'){const b=el('button','Править',card);b.onclick=()=>{editing=e.id;showCity();$('eventKind').focus();};}
  }
  if(!hist(c.id).length)el('p','Здесь пока нет записей.',pane).className='dim';
}
const touchLayout=window.matchMedia('(max-width:680px)');
const desktopCityHome=$('city').parentElement;
let sheetSerial=0,sheetHistory=null,sheetClosing=false,startedOnBackdrop=false;
function atlasTouchLayout(){return touchLayout.matches&&typeof $('citySheet').showModal==='function';}
function updateCityDock(){
  const show=atlasTouchLayout()&&Boolean(active);
  $('cityDock').hidden=!show;
  if(show)$('cityDockName').textContent=active.name;
}
function adaptCitySheet(){
  if(atlasTouchLayout()){
    if($('city').parentElement!==$('citySheetBody'))$('citySheetBody').append($('city'));
  }else{
    if($('citySheet').open)closeCitySheet();
    if($('city').parentElement!==desktopCityHome)desktopCityHome.append($('city'));
  }
  updateCityDock();
}
function openCitySheet(){
  const sheet=$('citySheet');
  if(!atlasTouchLayout()||!active||sheet.open)return;
  adaptCitySheet();
  sheet.showModal();
  document.documentElement.classList.add('atlas-sheet-open');
  $('citySheetBody').scrollTop=0;
  try{
    sheetHistory='atlas-city-'+Date.now()+'-'+(++sheetSerial);
    history.pushState({...history.state,atlasSheet:sheetHistory},'',location.href);
  }catch{sheetHistory=null;}
}
function finishCitySheet(){
  const sheet=$('citySheet');
  sheetHistory=null;sheetClosing=false;
  if(sheet.open)sheet.close();
  document.documentElement.classList.remove('atlas-sheet-open');
  if(!$('cityDock').hidden)$('openCitySheet').focus({preventScroll:true});
}
function closeCitySheet(){
  if(!$('citySheet').open||sheetClosing)return;
  if(sheetHistory&&history.state?.atlasSheet===sheetHistory){
    sheetClosing=true;
    history.back();
    setTimeout(()=>{
      if(!sheetClosing)return;
      if(history.state?.atlasSheet===sheetHistory){
        try{
          const state={...history.state};delete state.atlasSheet;
          history.replaceState(state,'',location.href);
        }catch{}
      }
      finishCitySheet();
    },500);
  }else finishCitySheet();
}
function backdropHit(e){
  const r=$('citySheet').getBoundingClientRect();
  return e.target===$('citySheet')&&(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right);
}
$('openCitySheet').onclick=openCitySheet;
$('closeCitySheet').onclick=closeCitySheet;
$('citySheet').addEventListener('cancel',e=>{e.preventDefault();closeCitySheet();});
$('citySheet').addEventListener('pointerdown',e=>{startedOnBackdrop=backdropHit(e);});
$('citySheet').addEventListener('click',e=>{if(startedOnBackdrop&&backdropHit(e))closeCitySheet();startedOnBackdrop=false;});
window.addEventListener('popstate',()=>{
  if($('citySheet').open&&history.state?.atlasSheet!==sheetHistory)finishCitySheet();
});
if(touchLayout.addEventListener)touchLayout.addEventListener('change',adaptCitySheet);
else touchLayout.addListener(adaptCitySheet);
adaptCitySheet();
function mobileTools(open){
  $('tabs').classList.toggle('tools-open',open);
  $('mobileTools').setAttribute('aria-expanded',String(open));
}
$('mobileTools').onclick=()=>mobileTools($('mobileTools').getAttribute('aria-expanded')!=='true');
$('atlasTools').addEventListener('click',e=>{
  if(!touchLayout.matches||!e.target.closest('button'))return;
  mobileTools(false);
  if(e.target.id!=='changePassword')$('mobileTools').focus({preventScroll:true});
});
$('mobileTab').onchange=()=>{
  const target=$('mobileTab').value;
  if(!target)return;
  tab=target;mobileTools(false);render();
};
function territoryCounts(){
  const counts={ours:0,other:0,past:0};
  for(const p of original)counts[territoryState(p.cityId)]++;
  for(const [id,state] of [['countOurs','ours'],['countOther','other'],['countPast','past']]){
    const n=$(id);if(n)n.textContent=data.grid?counts[state]:'';
  }
}
function render(){
  territoryCounts();
  document.querySelectorAll('[data-tab]').forEach(b=>{
    const current=b.dataset.tab===tab;b.classList.toggle('active',current);b.setAttribute('aria-pressed',String(current));
  });
  $('mobileTab').value=tab==='map'||tab==='list'?'':tab;
  $('map').hidden=tab!=='map';$('territoryLegend').hidden=tab!=='map';$('table').hidden=tab==='map';$('geo').hidden=tab!=='map';
  if(tab==='map')draw();else drawList();showCity();updateCityDock();
}
async function init(){
  try{
    data=await (await req('/api/map')).json();
    $('title').textContent=data.name;$('mode').textContent=({owner:'Владелец',edit:'Редактирование',read:'Только просмотр'})[data.role];
    $('links').hidden=true;$('logout').hidden=false;$('board').hidden=false;
    if(shared){$('refreshShared').hidden=false;$('bringArchive').hidden=false;$('changePassword').hidden=!data.canRotatePassword;}
    if(data.grid){
      original=originalScheme(data.cities,data.grid);
      neighbors=neighborIndex(data.grid,data.cities);
      $('verified').hidden=true;$('approxLegend').hidden=true;
    }else schematic=cityScheme(data.cities,data.polygons);
    const covered=new Set(data.polygons.map(p=>p.cityId)).size;
    $('geo').textContent=data.grid?'Границы из игры: '+original.length+' территорий. Цвета отражают только записи вашего клана.':'Сплошные границы: '+covered+' сверены с игрой. Пунктир: '+schematic.length+' построены по координатам городов и могут отличаться от игры.';
    render();
  }catch(e){if(token)$('msg').textContent=e.message;else{$('intro').hidden=false;$('name').focus();}}
}
let stage='name';
function setLoginStage(next,requireCode=false){
  stage=next;
  $('passStep').hidden=next==='name';$('confirmStep').hidden=next!=='register';
  if(next==='name')$('rememberLogin').checked=false;
  $('name').readOnly=next!=='name';$('back').hidden=next==='name';$('createKeyStep').hidden=!requireCode;
  $('password').required=next!=='name';$('confirmPass').required=next==='register';$('key').required=next==='register'&&requireCode;
  $('ownerCodeStep').hidden=!shared||next!=='register';
  $('password').autocomplete=next==='register'?'new-password':'current-password';
  $('loginTitle').textContent=next==='register'?'Создать карту клана':'Вход в атлас';
  $('passLabel').textContent=next==='register'?'Придумайте пароль (от 6 символов)':'Пароль клана';
  $('proceed').textContent=next==='register'?'Создать карту':next==='login'?'Войти':'Продолжить';
  $('loginError').textContent='';
  $(next==='name'?'name':'password').focus();
}
$('back').onclick=()=>{$('password').value='';$('confirmPass').value='';$('key').value='';$('ownerSetup').value='';setLoginStage('name');};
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
    const remember=$('rememberLogin').checked;
    const reply=await (await req('/api/clan/'+stage,'POST',{name,password,key:$('key').value,remember,...(shared&&stage==='register'&&$('ownerSetup').value?{ownerCode:$('ownerSetup').value}:{})})).json();
    $('password').value='';$('confirmPass').value='';$('key').value='';$('ownerSetup').value='';$('intro').hidden=true;await init();
    if(remember&&!reply.remembered)$('msg').textContent='Браузер не смог запомнить вход. Журнал открыт.';
  }catch(e){$('loginError').textContent=e.message;}finally{button.disabled=false;}
};
$('logout').onclick=async()=>{try{await req('/api/clan/logout','POST',{});location.reload();}catch(e){$('msg').textContent=e.message;}};
document.querySelectorAll('[data-renew],[data-revoke]').forEach(b=>b.onclick=async()=>{
  if(!confirm('Старая ссылка перестанет открывать карту. Продолжить?'))return;
  b.disabled=true;const scope=b.dataset.renew||b.dataset.revoke;
  try{const r=await (await req('/api/share','POST',{scope,mode:b.dataset.renew?'renew':'revoke'})).json();linkValues[scope]=r.token;links();$('msg').textContent=r.token?'Новая ссылка готова.':'Ссылка отозвана.';}catch(e){$('msg').textContent=e.message;}finally{b.disabled=false;}
});
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;mobileTools(false);render();});
$('q').oninput=()=>{const found=data.cities.filter(match);if(found.length===1){active=found[0];editing=null;}render();};
$('lv').onchange=render;
$('onlyVerified').onchange=draw;
window.addEventListener('resize',()=>{if(data&&tab==='map')draw();});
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
    await req('/api/clan/password','POST',{current,next,...(shared?{ownerCode:$('ownerRotate').value}:{})});
    passForm.reset();passForm.hidden=true;$('changePassword').setAttribute('aria-expanded','false');
    $('msg').textContent=shared?'Пароль изменён. Остальным участникам нужно войти заново.':'Пароль изменён. Скачайте новую резервную копию.';
    $('changePassword').focus();
  }catch(e){$('pwError').textContent=e.message;}finally{button.disabled=false;}
};
$('backup').onclick=()=>{
  try{
    if(shared){const a=el('a','');a.href='/api/export';a.download='emberwing-'+today()+'.csv';document.body.append(a);a.click();a.remove();return;}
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

if(shared){
  $('storageIntro').textContent='Один общий журнал для всех, кто входит с названием и паролем вашего клана. Данные вносятся вручную.';
  $('importBackup').hidden=true;$('backup').textContent='Скачать журнал CSV';
  $('ownerRotateStep').hidden=false;$('ownerRotate').required=true;
  $('passwordNote').textContent='После смены пароля остальные устройства должны войти заново.';
}
const sharedImport=$('sharedImportForm');
$('bringArchive').onclick=()=>{sharedImport.hidden=false;$('sharedArchive').focus();};
$('cancelSharedImport').onclick=()=>{sharedImport.reset();$('sharedImportStatus').textContent='';sharedImport.hidden=true;};
sharedImport.onsubmit=async e=>{
  e.preventDefault();if(!shared||!data)return;
  const b=e.submitter,out=$('sharedImportStatus');b.disabled=true;out.textContent='';
  try{
    const archive=await atlasVault.readArchive($('sharedArchive').files[0],$('sharedArchivePass').value);
    $('sharedArchivePass').value='';
    const norm=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
    if(norm(archive.clan)!==norm(data.name))throw Error('Это архив другого клана. Ничего не импортировано.');
    if(!archive.events.length){out.textContent='В архиве нет событий.';return;}
    if(!confirm('Перенести '+archive.events.length+' записей в общий журнал «'+data.name+'»? Их смогут увидеть все, кто входит в этот клан. Локальная копия останется на месте.')){out.textContent='Перенос отменён.';return;}
    sharedWrites++;
    try{
      const answer=await (await req('/api/import','POST',archive)).json();
      data.events=answer.events;editing=null;render();
      $('msg').textContent='Добавлено записей: '+answer.added+'. Уже было в журнале: '+answer.skipped+'.';
      sharedImport.reset();sharedImport.hidden=true;
    }finally{sharedWrites++;}
  }catch(error){out.textContent=error.message;}finally{b.disabled=false;$('sharedArchivePass').value='';}
};
async function refreshShared(manual=false){
  if(!shared||!data||sharedFetch||sharedWrites%2)return;
  if(!manual&&(!sharedImport.hidden||editing!==null||active||document.visibilityState!=='visible'))return;
  if(manual&&(editing!==null||$('eventNote')?.value.trim())&&!confirm('Обновить журнал и закрыть несохранённую правку?'))return;
  const old=sharedWrites;sharedFetch=true;
  try{
    const result=await (await req('/api/map')).json();
    if(old!==sharedWrites||!data)return;
    const changed=JSON.stringify(result.events)!==JSON.stringify(data.events);
    if(changed||manual){data.events=result.events;editing=null;render();}
    if(manual)$('msg').textContent='Журнал обновлён.';
  }catch(e){if(manual)$('msg').textContent=e.message;}finally{sharedFetch=false;}
}
$('refreshShared').onclick=()=>refreshShared(true);
if(shared){window.addEventListener('focus',()=>refreshShared());setInterval(()=>refreshShared(),25000);}

window.addEventListener('hashchange',()=>location.reload());
(async()=>{
  try{
    const reply=await (await req('/api/clan/restore','POST',{})).json();
    if(reply.restored){await init();return;}
  }catch{}
  finally{$('restoring').hidden=true;}
  $('intro').hidden=false;$('name').focus();
})();
