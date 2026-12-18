import {makePreviewFrame} from './infernum-host.js';

const districts = [
  {id:'sloboda', name:'Чёртова слобода', short:'Слобода', ground:'#87935e', grass:'#718459', light:'#a9a56d', deep:'#4e654e'},
  {id:'marsh', name:'Шепчущие топи', short:'Топи', ground:'#718877', grass:'#5c796a', light:'#94a58a', deep:'#3e625e'},
  {id:'ridge', name:'Медный кряж', short:'Кряж', ground:'#ad906a', grass:'#938359', light:'#c3a475', deep:'#726a50'}
];
const gridW = 480, gridH = 258;
const tones = {
  workshop:['#944b39','#c67149','#dfa358'], friends:['#68526a','#976579','#c68c83'],
  scout:['#6d653c','#9a8b48','#c0ab66'], observatory:['#426a73','#598c8c','#9ab7a0']
};
const states = {
  active:'В работе', running:'В работе', queued:'В очереди', starting:'Запуск', done:'Готово',
  completed:'Готово', succeeded:'Готово', success:'Готово', idle:'Дежурит', ready:'Готово',
  healthy:'В порядке', ok:'В порядке', review:'На проверке', awaiting_review:'На проверке',
  repair:'Нужен ремонт', error:'Ошибка', failed:'Сбой', blocked:'Приостановлено',
  offline:'Отключён', unknown:'Нет данных', available:'На связи', disabled:'Отключён',
  draft:'Черновик', stopped:'Остановлен', paused:'На паузе', pending:'В ожидании',
  needs_repair:'Нужен ремонт', unavailable:'Недоступен', waiting:'В ожидании', canceled:'Отменено', cancelled:'Отменено'
};
const activeState = value => ['active','running','starting'].includes(value);
const badState = value => ['failed','error','repair','needs_repair','blocked','offline','unavailable'].includes(value);
const stateText = value => states[value] || value || 'Нет данных';
const stateTone = value => badState(value) ? 'bad' : activeState(value) ? 'live' : 'calm';
const stamp = raw => {
  if (!raw) return 'Ещё не запускался';
  const date = new Date(raw);
  return Number.isNaN(date.valueOf()) ? String(raw) : date.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
};
function random(seed) {
  return () => {seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed / 4294967296;};
}
function brush(ctx) {
  const box = (x,y,w,h,c) => {ctx.fillStyle=c; ctx.fillRect(Math.round(x),Math.round(y),w,h);};
  function shape(points,color) {
    ctx.fillStyle=color;
    for (let y=Math.ceil(Math.min(...points.map(p=>p[1]))); y<Math.max(...points.map(p=>p[1])); y++) {
      const crossings=[];
      for (let i=0;i<points.length;i++) {
        const a=points[i], b=points[(i+1)%points.length];
        if ((a[1]<=y && b[1]>y)||(b[1]<=y && a[1]>y)) crossings.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));
      }
      crossings.sort((a,b)=>a-b);
      for (let i=0;i+1<crossings.length;i+=2) ctx.fillRect(Math.round(crossings[i]),y,Math.max(1,Math.round(crossings[i+1])-Math.round(crossings[i])),1);
    }
  }
  return {box,shape};
}
const environmentImages = new Map();
async function loadScenery() {
  await Promise.all(['trees','rocks','lantern','peppers'].map(async name=>{
    if(environmentImages.has(name))return;
    const image=new Image();image.src='assets/devils-art/'+name+'.png';
    try{await image.decode();environmentImages.set(name,image);}catch{/* Painted fallback stays available. */}
  }));
}
function riverLine(index,y) {
  return (index===1?290:62) + Math.sin(y/38+index)*18 + Math.sin(y/71)*17 + (y-100)*.14;
}
function roadLine(index,x){return 146+Math.sin(x/55+index)*13+(x-230)*.08;}
function terrain(canvas, index, buildings) {
  canvas.width=gridW; canvas.height=gridH;
  const ctx=canvas.getContext('2d'), {box,shape}=brush(ctx), rng=random(8421+index*6167);
  const district=districts[index], occupied=buildings.map(n=>[n.x*gridW/100,n.y*gridH/100]);
  const pick = arr=>arr[Math.floor(rng()*arr.length)];
  const river=y=>riverLine(index,y);
  const lane=x=>roadLine(index,x);
  const wetWidth=index===1?26:14;
  box(0,0,gridW,gridH,district.ground);
  // Large patches give each meadow a readable silhouette at world scale.
  for(let i=0;i<150;i++){
    const x=rng()*500-10,y=rng()*270,w=12+rng()*37,h=4+rng()*11;
    ctx.globalAlpha=.18+rng()*.16;
    shape([[x-w,y],[x-w*.6,y-h*.7],[x+w*.1,y-h],[x+w,y-2],[x+w*.8,y+h*.54],[x-w*.2,y+h]],pick([district.light,district.grass]));
  }
  ctx.globalAlpha=1;
  for(let i=0;i<2300;i++) {
    const x=Math.floor(rng()*gridW), y=Math.floor(rng()*gridH);
    box(x,y,pick([1,1,2,3]),1,pick([district.grass,district.light]));
    if(i%6===0){box(x+1,y-1,1,2,district.grass);box(x+3,y-2,1,2,district.light);}
  }
  // Raster scanlines preserve crisp banks through bends.
  for(let y=0;y<gridH;y++){
    const x=river(y), w=wetWidth+Math.sin(y/17)*2.5;
    box(x-w-4,y,Math.round(w*2)+8,1,district.grass);
    box(x-w-2,y,Math.round(w*2)+4,1,'#c4b389');
    box(x-w,y,Math.round(w*2),1,'#456c6c');
    box(x-w+2,y,Math.round(w*2)-4,1,'#679292');
    box(x-w+4,y,Math.round(w*1.35),1,'#547e81');
    if(rng()<.72) box(x+(rng()-.5)*w*1.65,y,2+Math.floor(rng()*6),1,pick(['#91b0a1','#749c98']));
  }
  function road(points,width) {
    for(let i=1;i<points.length;i++){
      const [x0,y0]=points[i-1],[x1,y1]=points[i];
      const steps=Math.max(1,Math.ceil(Math.hypot(x1-x0,y1-y0)));
      for(let j=0;j<=steps;j++){
        const f=j/steps,x=Math.round(x0+(x1-x0)*f),y=Math.round(y0+(y1-y0)*f);
        if(Math.abs(x-river(y))<wetWidth+1) continue;
        box(x-width/2,y-width/3,width,Math.round(width*.7),'#ab956a');
        box(x-width/2+1,y-width/3+1,width-2,Math.max(1,Math.round(width*.7)-2),'#c3ac79');
        if(rng()<.26)box(x,y+(rng()-.5)*width*.5,2,1,'#a89269');
      }
    }
  }
  road(Array.from({length:50},(_,i)=>[i*10-5,lane(i*10-5)]),15);
  for(const [x,y] of occupied) {
    const start=lane(x-14);
    road([[x-18,start],[x-8,(start+y)/2],[x,y+3]],8);
  }
  let bridgeX=river(lane(70));
  for(let i=0;i<4;i++) bridgeX=river(lane(bridgeX));
  const bridgeY=Math.round(lane(bridgeX)), left=Math.round(bridgeX-wetWidth-8), length=wetWidth*2+16;
  box(left+2,bridgeY-3,length,13,'#506659');
  box(left,bridgeY-5,length,12,'#694d3d');
  for(let x=left+1;x<left+length-1;x+=4){
    box(x,bridgeY-5,3,11,pick(['#b79465','#c9a477','#b89770']));
  }
  for(const y of [bridgeY-8,bridgeY+4]){
    box(left,y,length,2,'#765c45');
    for(let x=left;x<left+length;x+=8){box(x,y-2,2,5,'#654c3d');box(x,y-2,2,1,'#d0b886');}
  }
  const nearNode=(x,y)=>occupied.some(([a,b])=>Math.abs(a-x)<22 && Math.abs(b-y)<18);
  const clear=(x,y)=>Math.abs(x-river(y))>wetWidth+4 && Math.abs(y-lane(x))>9 && !nearNode(x,y);
  ctx.imageSmoothingEnabled=false;
  function paintAsset(key,x,y,size){
    const pic=environmentImages.get(key);if(!pic)return false;
    ctx.drawImage(pic,Math.round(x-size/2),Math.round(y-size*.93),Math.round(size),Math.round(size));
    return true;
  }
  function pine(x,y,s) {
    if(paintAsset('trees',x,y,17+12*s))return;
    ctx.save();ctx.translate(x,y);ctx.scale(s,s);
    box(-6,0,15,2,district.grass);box(-1,-5,3,7,'#67533e');
    shape([[-10,-3],[-7,-9],[-8,-10],[-5,-15],[-6,-15],[-1,-26],[2,-22],[5,-15],[4,-15],[9,-8],[7,-8],[11,-3],[3,0]],'#3c5649');
    shape([[-8,-5],[-5,-10],[-6,-10],[-3,-15],[-4,-15],[0,-24],[1,-17],[4,-14],[1,-14],[6,-8],[3,-8],[7,-4],[0,-3]],'#5a7853');
    box(-4,-10,3,1,'#79905f');box(-2,-17,2,1,'#90a16b');box(-5,-6,3,1,'#79905f');
    ctx.restore();
  }
  function stone(x,y){
    if(paintAsset('rocks',x,y,13))return;
    shape([[x-5,y],[x-5,y-3],[x-2,y-6],[x+2,y-5],[x+5,y-1],[x+3,y+1]],'#69756a');
    box(x-3,y-4,5,2,'#a8ac90');box(x-4,y-2,4,1,'#bfc1a3');
  }
  const scenery=[];
  for(let i=0;i<146;i++){
    let x,y;
    if(i<86){x=rng()*gridW;y=(rng()<.54?rng()*33:gridH-rng()*21);}
    else {const cx=pick([18,134,283,438]),cy=pick([46,192,226]);x=cx+(rng()-.5)*53;y=cy+(rng()-.5)*27;}
    if(clear(x,y)) scenery.push([Math.round(x),Math.round(y),rng()]);
  }
  scenery.sort((a,b)=>a[1]-b[1]).forEach(([x,y,r])=>{
    if(r<.71) pine(x,y,.62+r*.8);
    else if(r<.87) stone(x,y);
    else {box(x-3,y,6,2,district.deep);box(x-1,y-3,3,3,'#e4ce9d');box(x-3,y-5,6,3,'#b7614c');box(x-1,y-5,2,1,'#eeb78c');}
  });
  for(let i=0;i<9;i++){
    const x=27+i*53+(index*7)%21,y=lane(x)-6;
    if(clear(x,y-8)&&!nearNode(x,y))paintAsset('lantern',x,y,12);
  }
  for(const [x,y] of occupied){
    if(Math.abs(x+17-river(y+3))>wetWidth+2)paintAsset('lantern',x+17,y+3,14);
  }
  const gardenX=index===1?65:index===2?365:310, gardenY=175;
  if(clear(gardenX,gardenY) && !nearNode(gardenX+18,gardenY+9)){
    for(let i=0;i<4;i++){
      const y=gardenY+i*4;
      box(gardenX,y,29,3,'#86704e');
      for(let j=0;j<6;j++){const x=gardenX+2+j*5;box(x,y-1,3,2,'#567251');box(x,y-2,2,1,'#b6ad68');}
    }
    for(let i=0;i<3;i++)paintAsset('peppers',gardenX+3+i*11,gardenY+11,14);
    for(let i=0;i<6;i++)box(gardenX-2+i*6,gardenY-6,2,6,'#80684a');
    box(gardenX-2,gardenY-4,32,1,'#a68b60');
  }
}
function fallbackSprite(kind) {
  const c=document.createElement('canvas');c.width=56;c.height=57;
  const {box,shape}=brush(c.getContext('2d'));
  const [shade,roof,shine]=tones[kind] || tones.friends;
  const edge='#493f3a', wall='#c7aa7b', side='#988264';
  shape([[2,49],[11,45],[39,44],[55,49],[49,53],[17,54]],'#686747');
  function hut(x,y,w,h){
    box(x,y,w,h,edge);box(x+1,y+1,w-2,h-2,wall);box(x+w-7,y+1,6,h-2,side);
    for(let a=x+4;a<x+w-3;a+=8)box(a,y+1,2,h-2,'#7f674f');
    box(x+1,y+h-4,w-2,2,'#8e7757');
    shape([[x-4,y+1],[x+4,y-12],[x+w-7,y-14],[x+w+3,y],[x+w-2,y+3]],edge);
    shape([[x-2,y],[x+5,y-11],[x+w-9,y-12],[x+w-3,y]],roof);
    box(x+5,y-11,w-15,2,shine);
    for(let i=0;i<3;i++)box(x+3-i,y-7+i*3,w-12+i*2,1,shade);
    box(x+5,y+4,6,7,edge);box(x+6,y+5,3,4,'#e7b666');
  }
  if(kind==='scout'){
    box(15,18,4,31,edge);box(36,18,4,31,edge);
    for(let i=0;i<18;i++){box(17+i,30+i,3,2,'#8b704f');box(35-i,30+i,3,2,'#a1875d');}
    hut(11,19,33,12);box(12,30,33,3,edge);box(26,34,2,18,'#8a7052');box(32,34,2,18,'#8a7052');
    for(let i=0;i<5;i++)box(26,35+i*3,8,1,'#ae966b');
  } else if(kind==='observatory'){
    hut(9,36,37,14);box(16,23,24,14,side);
    shape([[11,26],[13,17],[20,10],[28,7],[34,10],[42,16],[45,26]],edge);
    shape([[13,24],[16,17],[22,11],[29,9],[38,16],[42,24]],roof);
    box(27,11,2,12,shine);box(19,15,2,8,shade);box(13,25,30,3,shine);
    box(29,6,3,3,'#d9b16c');box(32,4,5,3,edge);
  } else if(kind==='workshop'){
    hut(7,31,38,19);box(36,10,7,23,edge);box(37,12,5,17,'#a16a53');box(35,9,10,3,edge);
    box(26,36,10,13,edge);box(28,39,6,7,'#c16642');box(30,40,3,6,'#f1bb67');
  } else {
    hut(4,36,20,13);hut(19,27,28,23);box(30,37,8,13,edge);box(32,38,5,10,'#745647');
    box(26,10,3,7,edge);box(26,9,6,2,shade);box(40,13,4,7,edge);
  }
  return c;
}
const impPixels = [
 '.k......k.', '.ok....ko.', '..rrrrrr..','..rorrro..','.rrkrrkrr.',
 '.rrrffrrr.', '..rrrrrr..','...kkkk..r','..rrrrrkr.','..k.kk.k..','..kk..kk..'
];
function imp() {
  const sprite=document.createElement('canvas');sprite.width=10;sprite.height=11;
  sprite.setAttribute('aria-hidden','true');
  const colors={k:'#4d3936',o:'#efbd80',r:'#bd6349',f:'#f4d0a1'};
  const ctx=sprite.getContext('2d');
  impPixels.forEach((row,y)=>[...row].forEach((p,x)=>{if(colors[p]){ctx.fillStyle=colors[p];ctx.fillRect(x,y,1,1);}}));
  return sprite;
}
const encode = encodeURIComponent;
const dateOnlyTime = date=>date.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
const zoneIndex = id=>Math.max(0,districts.findIndex(z=>z.id===id));
function storageGet(key) {try{return localStorage.getItem('devils.'+key)||'';}catch{return '';}}
function storageSet(key,value){try{localStorage.setItem('devils.'+key,value);}catch{/* Browser storage is optional. */}}
function workerArt(name) {
  const box=document.createElement('span');box.className='dv-imp-art';box.append(imp());
  const img=new Image();img.alt='';img.src='assets/devils-art/'+name+'.png';
  img.onload=()=>box.replaceChildren(img);return box;
}
function portrait(kind) {
  const wrap=document.createElement('span');wrap.className='dv-sprite';
  wrap.append(fallbackSprite(kind));
  if(Object.hasOwn(tones,kind)){
    const img=new Image();img.alt='';img.decoding='async';
    img.onload=()=>wrap.replaceChildren(img);
    img.src='assets/devils-art/'+kind+'.png';
  }
  return wrap;
}

function mountGameMenu(game, el, nav, exitTitle) {
  const exit=el('a',{class:'dv-menu-exit',href:'?app=home'},exitTitle);
  const menu=el('div',{id:'devils-menu',class:'dv-game-menu',role:'region','aria-label':'Меню игры'},exit,nav);
  menu.hidden=true;
  const control=el('button',{type:'button',class:'dv-menu-toggle','aria-expanded':'false',
    'aria-controls':menu.id,'aria-label':'Меню игры'},'☰');
  const toggle=()=>{
    menu.hidden=!menu.hidden;
    control.setAttribute('aria-expanded',String(!menu.hidden));
    if(menu.hidden) control.focus(); else exit.focus();
  };
  control.onclick=toggle;
  game.append(control,menu);
  return toggle;
}

export function drawCitadel({main,el,nav}) {
  const game=el('section',{id:'devils-citadel',class:'dv-game dv-citadel','aria-labelledby':'devils-citadel-title'});
  const estate=el('a',{id:'devils-estate-link',class:'button dv-citadel-switch',href:'?app=devils&view=estate'},
    'Узлы и поручения');
  const heading=el('header',{class:'dv-citadel-head'},el('h1',{id:'devils-citadel-title'},'INFERNUM'),estate);
  const status=el('p',{class:'dv-error dv-citadel-status',role:'status'});
  const timeout=setTimeout(()=>{
    if(status.isConnected) status.textContent='Цитадель не отвечает. Рабочие узлы доступны по ссылке «Узлы и поручения».';
  },10000);
  const frame=makePreviewFrame({title:'Карта цитадели INFERNUM',src:'api/devils/citadel/map',
    className:'dv-citadel-frame',profile:'infernum-operations',onConnect:()=>{
      clearTimeout(timeout);
      status.textContent='';
    }});
  frame.id='devils-citadel-frame';
  const toggle=mountGameMenu(game,el,nav,'← Выйти из игры');
  game.addEventListener('keydown',event=>{
    if(event.key!=='Escape') return;
    toggle();
    event.preventDefault();
  });
  game.append(heading,el('div',{class:'dv-citadel-map'},frame,status));
  main.replaceChildren(game);
}

export async function drawDevils({main,api,el,notify,nav,citadelActive=false}) {
  const make=(tag,cls,...children)=>el(tag,cls?{class:cls}:{},...children);
  const btn=(label,cls,action,attrs={})=>{
    const button=el('button',{type:'button',class:cls,...attrs},label);
    button.onclick=action;return button;
  };
  const badge=status=>make('span','dv-badge '+stateTone(status),make('i'),stateText(status));
  const game=make('section','dv-game');
  main.replaceChildren(game);
  const toggleMenu=mountGameMenu(game,el,nav,'← Выйти из усадьбы');
  game.tabIndex=-1;
  game.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    if(modal?.open){modal.close();e.preventDefault();return;}
    if(placing){cancelPlace();e.preventDefault();return;}
    toggleMenu();
    e.preventDefault();
  });
  let snapshot, selected='', district=zoneIndex(storageGet('district')), tab='node', zoom=1;
  let placing=null, modal=null, busy=false, scrollTimer, width=0, mapKey='', panelKey='', pollTimer;
  let scrollTarget=null;
  const ghosts=[];
  const title=make('div','dv-title',make('div','dv-emblem',imp()),make('div','',
    make('h1','', 'Черти'),make('p','', 'Усадьба процессов')));
  const stats=make('div','dv-stats');
  const top=make('div','dv-heading',title,stats);
  const gameError=el('p',{class:'dv-error',role:'status',hidden:true});
  const refresh=btn('↻','dv-tool dv-refresh',()=>load(false),{'aria-label':'Обновить состояние',title:'Обновить состояние'});
  const connection=make('span','dv-sync','Связь с усадьбой…');
  const districtName=make('h2','',districts[district].name);
  const bigger=btn('＋','dv-tool',()=>setZoom(zoom===1?1.45:1),{'aria-label':'Приблизить карту','aria-pressed':'false'});
  const census=make('small','dv-census');
  const hud=make('div','dv-map-head',make('div','dv-map-name',make('span','dv-rose','✥'),make('div','',districtName,census)),
    make('div','dv-map-tools',bigger,refresh));
  const viewport=el('div',{class:'dv-viewport',tabindex:'0',role:'region','aria-label':'Карта усадьбы. Стрелки перемещают карту, Tab выбирает постройки.'});
  const strip=make('div','dv-world');viewport.append(strip);
  const worldSheets=districts.map((z,i)=>{
    const sheet=make('div','dv-zone');
    const land=el('canvas',{'aria-hidden':'true',class:'dv-land'});
    const nodes=make('div','dv-nodes'), workers=el('div',{class:'dv-workers'});
    sheet.append(land,workers,nodes);strip.append(sheet);
    return {sheet,land,nodes,workers};
  });
  const previous=btn('‹','dv-tool dv-prev',()=>go(district-1),{'aria-label':'Предыдущая местность'});
  const next=btn('›','dv-tool dv-next',()=>go(district+1),{'aria-label':'Следующая местность'});
  const switches=districts.map((z,i)=>btn(z.short,'dv-zone-tab',()=>go(i)));
  const mapFoot=make('div','dv-map-foot',make('nav','dv-zone-nav',previous,...switches,next));
  mapFoot.firstChild.setAttribute('aria-label','Местности усадьбы');
  const build=btn('＋ Построить','dv-build',()=>buildingModal());
  if(citadelActive) {
    mapFoot.classList.add('dv-map-foot-citadel');
    mapFoot.append(el('a',{class:'button dv-citadel-switch',href:'?app=devils'},'Цитадель INFERNUM'));
  }
  mapFoot.append(build);
  const placeText=make('span',''), placement=make('div','dv-placement',placeText,
    btn('Выбрать центр','dv-mini',()=>placeAtCenter()),btn('Отмена','dv-mini',()=>cancelPlace()));
  placement.hidden=true;
  const mapFrame=make('div','dv-map-frame',hud,viewport,placement,mapFoot);
  const tabs=make('nav','dv-panel-tabs');
  tabs.setAttribute('aria-label','Сведения об усадьбе');
  const pane=make('section','dv-pane'), panel=make('aside','dv-panel',tabs,pane);
  const tabsData=[['node','Постройка'],['agents','Черти'],['tasks','Поручения']];
  const panelButtons=tabsData.map(([id,text])=>btn(text,'dv-p-tab',()=>{tab=id;renderPanel(true);}));
  tabs.append(...panelButtons);
  game.append(top,gameError,make('div','dv-layout',mapFrame,panel),make('div','dv-bottom',connection));
  function selectedNode(){return snapshot?.nodes.find(n=>String(n.id)===selected);}
  function boundaries() {
    previous.disabled=district===0;next.disabled=district===districts.length-1;
    switches.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===district)));
    districtName.textContent=districts[district].name;storageSet('district',districts[district].id);
    const local=snapshot?.nodes.filter(n=>zoneIndex(n.zone)===district);
    census.textContent=local?'Построек · '+local.length:'';
  }
  function resizeMap(){
    if(!viewport.clientWidth)return;
    const prev=width, old=prev?(viewport.scrollLeft+viewport.clientWidth/2)/prev:district+.5;
    width=Math.round(Math.max(viewport.clientWidth,550)*zoom);
    strip.style.setProperty('--dv-zone-width',width+'px');
    strip.style.setProperty('--dv-zone-height',Math.round(width*gridH/gridW)+'px');
    viewport.scrollLeft=Math.max(0,(prev?old:district+.5)*width-viewport.clientWidth/2);
    viewport.scrollTop=Math.max(0,(strip.offsetHeight-viewport.clientHeight)/2);
  }
  function go(index,x=50,y=50){
    district=Math.max(0,Math.min(districts.length-1,index));boundaries();
    const left=Math.round(district*width+width*x/100-viewport.clientWidth/2);
    const target=Math.max(district*width,Math.min((district+1)*width-viewport.clientWidth,left));
    // Keep the requested district current while native scrolling settles.
    scrollTarget=target;
    viewport.scrollTo({left:target,top:Math.max(0,strip.clientHeight*y/100-viewport.clientHeight/2),behavior:'instant'});
  }
  function setZoom(value){
    const center=(viewport.scrollLeft+viewport.clientWidth/2)/width;
    zoom=value;resizeMap();viewport.scrollLeft=center*width-viewport.clientWidth/2;
    bigger.textContent=zoom===1?'＋':'−';bigger.setAttribute('aria-pressed',String(zoom!==1));
    bigger.setAttribute('aria-label',zoom===1?'Приблизить карту':'Отдалить карту');
  }
  viewport.onscroll=()=>{
    clearTimeout(scrollTimer);
    scrollTimer=setTimeout(()=>{
      if(scrollTarget!==null && Math.abs(scrollTarget-viewport.scrollLeft)<2){scrollTarget=null;return;}
      scrollTarget=null;
      district=Math.min(2,Math.max(0,Math.floor((viewport.scrollLeft+viewport.clientWidth/2)/Math.max(1,width))));
      boundaries();
    },60);
  };
  viewport.onkeydown=e=>{
    if(e.target!==viewport)return;
    if(e.key==='Enter'&&placing){placeAtCenter();e.preventDefault();return;}
    const direction={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-55],ArrowDown:[0,55]}[e.key];
    if(direction){e.preventDefault();viewport.scrollBy(...direction);}
  };
  let drag=null, ignoreClick=false;
  viewport.addEventListener('pointerdown',e=>{
    ignoreClick=false;
    if(e.pointerType!=='mouse'||e.button!==0)return;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
  });
  viewport.addEventListener('pointermove',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!ignoreClick && Math.hypot(dx,dy)<5)return;
    if(!ignoreClick){ignoreClick=true;viewport.setPointerCapture(e.pointerId);viewport.classList.add('panning');}
    viewport.scrollLeft=drag.left-dx;viewport.scrollTop=drag.top-dy;
  });
  function drop(){drag=null;viewport.classList.remove('panning');}
  viewport.onpointerup=drop;viewport.onpointercancel=drop;
  viewport.onpointerleave=()=>{if(!ignoreClick)drop();};
  viewport.addEventListener('click',e=>{
    if(ignoreClick){e.stopPropagation();ignoreClick=false;return;}
    if(!placing)return;
    e.stopPropagation();
    const zone=worldSheets.findIndex(z=>z.sheet.contains(e.target));
    if(zone<0)return;
    const rect=worldSheets[zone].sheet.getBoundingClientRect();
    savePlacement(zone,(e.clientX-rect.left)*100/rect.width,(e.clientY-rect.top)*100/rect.height);
  },true);
  function paintMap(force=false){
    const key=JSON.stringify([snapshot.nodes,snapshot.agents.map(a=>[a.name,a.status])]);
    if(force||mapKey!==key){
      mapKey=key;
      worldSheets.forEach((view,index)=>{
        const local=snapshot.nodes.filter(n=>zoneIndex(n.zone)===index);
        terrain(view.land,index,local);view.nodes.replaceChildren();view.workers.replaceChildren();
        local.forEach(n=>{
          const sprite=portrait(n.kind);
          const marker=btn('', 'dv-marker',()=>choose(n,false),{'aria-label':n.name,'data-node':String(n.id)});
          marker.append(sprite,make('span','dv-marker-label',make('i',stateTone(n.status)),n.name));
          marker.style.left=Number(n.x)+'%';marker.style.top=Number(n.y)+'%';marker.style.zIndex=String(2+Math.round(n.y));
          view.nodes.append(marker);
        });
      });
      // Each visible imp represents one process reported by the server.
      snapshot.agents.forEach((a,i)=>{
        const home=snapshot.nodes.find(n=>String(n.id)===String(a.node_id)) || snapshot.nodes.find(n=>n.kind==='friends');
        const idx=home?zoneIndex(home.zone):0;
        const x=home?home.x:50,y=home?home.y:50;
        const worker=btn('','dv-worker'+(activeState(a.status)?' walking':''),()=>{
          tab='agents';renderPanel(true);
          const target=[...pane.querySelectorAll('.dv-agent')].find(v=>v.querySelector('strong').textContent===a.name);
          if(target){target.open=true;target.querySelector('summary').focus({preventScroll:true});target.scrollIntoView({block:'nearest'});}
        },{'aria-label':'Чёрт · '+a.name,title:a.name});
        worker.append(workerArt(i%2?'imp-scout':'imp-work'));
        worker.style.left=Math.max(4,Math.min(96,Number(x)+((i%5)-2)*3.1))+'%';
        worker.style.top=Math.max(7,Math.min(95,Number(y)+6+Math.floor(i/5)*3))+'%';
        worker.style.animationDelay=(-i*1.7)+'s';worldSheets[idx].workers.append(worker);
      });
    }
    strip.querySelectorAll('.dv-marker').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.node===selected)));
  }
  function choose(node,pan){
    selected=String(node.id);tab='node';storageSet('node',selected);
    if(pan)go(zoneIndex(node.zone),node.x,node.y);
    paintMap();renderPanel(true);
    if(matchMedia('(max-width:760px)').matches && !pan)panel.scrollIntoView({block:'nearest'});
  }
  function updateStats(){
    stats.replaceChildren(...[['В работе',snapshot.stats.active,'live'],['Всего чертей',snapshot.stats.total,''],['В ремонте',snapshot.stats.repair,'bad']].map(([label,num,cls])=>
      make('div','dv-stat '+cls,make('strong','',String(num??'—')),make('span','',label))));
  }
  function kindName(id){return snapshot.kinds.find(k=>k.id===id)?.name||id;}
  function taskRow(t){
    const row=btn('','dv-task-row',()=>taskModal(t));
    row.append(make('span','',make('strong','',t.title),make('small','',stamp(t.updated_at||t.created_at))),badge(t.status));
    return row;
  }
  function roster(agents){
    if(!agents.length)return make('p','dv-empty','Усадьба ещё не получила сведений о процессах.');
    return make('div','dv-list',...agents.map(a=>{
      const row=el('details',{class:'dv-agent'});
      const settings=['news','chats'].includes(a.application)
        ?el('a',{href:'?app='+a.application+'&tab=schedule'},'Настроить автозапуск'):null;
      row.append(make('summary','',make('span','dv-agent-face',workerArt('imp-work')),make('strong','',a.name),badge(a.status)),
        make('div','dv-agent-more',make('p','',a.detail||'Нет описания процесса.'),
          make('small','','Последний запуск · '+stamp(a.last_run)),settings));
      return row;
    }));
  }
  function renderPanel(force=false){
    const node=selectedNode(), tasks=snapshot.tasks, agents=snapshot.agents;
    const data=tab==='node' ? [node,tasks.filter(t=>String(t.node_id)===selected),snapshot.codex,agents,snapshot.nodes.map(n=>[n.id,n.name])]
      : tab==='agents'?agents:tasks;
    const key=JSON.stringify([tab,data]);
    if(!force&&key===panelKey)return;panelKey=key;
    const expanded=new Set([...pane.querySelectorAll('.dv-agent[open]')].map(e=>e.querySelector('strong').textContent));
    panelButtons.forEach((b,i)=>b.setAttribute('aria-pressed',String(tabsData[i][0]===tab)));
    if(tab==='agents'){
      pane.replaceChildren(make('h2','','Чертова смена'),make('p','dv-sub','Процессы и время последнего запуска'),roster(agents));
    }else if(tab==='tasks'){
      pane.replaceChildren(make('h2','','Книга поручений'),make('p','dv-sub','История работ во всех постройках'),
        tasks.length?make('div','dv-list',...tasks.map(taskRow)):make('p','dv-empty','Поручений пока нет. Открой постройку, чтобы поставить задачу.'));
    }else if(!node){
      pane.replaceChildren(make('h2','','Свободная земля'),make('p','dv-sub','Выбери участок на карте для первой постройки.'),btn('＋ Построить','dv-primary',()=>buildingModal()));
    }else{
      const selector=el('select',{'aria-label':'Выбрать постройку',class:'dv-node-select'},
        snapshot.nodes.map(n=>el('option',{value:n.id},n.name)));
      selector.value=selected;selector.onchange=()=>{const n=snapshot.nodes.find(v=>String(v.id)===selector.value);if(n)choose(n,true);};
      const meta=make('div','dv-node-title',make('div','dv-portrait',portrait(node.kind)),
        make('div','',make('small','dv-location',districts[zoneIndex(node.zone)].short),make('h2','',node.name)));
      const localTasks=tasks.filter(t=>String(t.node_id)===selected);
      const activity=make('section','dv-local-history',make('h3','','Последние поручения'),
        ...(localTasks.length?localTasks.slice(0,3).map(taskRow):[make('p','dv-empty','В книге пока нет записей.')]));
      const kind=snapshot.kinds.find(k=>k.id===node.kind);
      const services={friends:['Смены и источники','?app=chats&tab=sources'],workshop:['Журнал процессов','?app=console'],
        scout:['Глубина поиска новостей','?app=news&tab=depth'],observatory:['Управление моделями','?app=settings']};
      const route=services[node.kind]||services.workshop;
      const station=el('a',{class:'dv-service',href:route[1]},route[0]+' ↗');
      const edit=btn('Изменить постройку','dv-text-button',()=>buildingModal(node));
      const remove=btn('Удалить постройку','dv-text-button dv-remove',()=>confirmRemoval(node,remove));
      pane.replaceChildren(selector,meta,make('div','dv-node-status',badge(node.status),make('span','',node.name===kindName(node.kind)?'':kindName(node.kind))),
        kind?.description?make('p','dv-node-copy',kind.description):make('span'),
        make('small','dv-last','Последний запуск · '+stamp(node.last_run)),
        btn('✎  Поручение Codex','dv-primary',()=>composeModal(node)),station,edit,remove,activity);
    }
    for(const a of pane.querySelectorAll('.dv-agent'))a.open=expanded.has(a.querySelector('strong').textContent);
  }
  function dialog(titleText){
    if(modal)modal.close();
    const d=el('dialog',{class:'dv-dialog','aria-label':titleText});
    const body=make('div','dv-dialog-body');
    const close=btn('×','dv-tool',()=>d.close(),{'aria-label':'Закрыть окно'});
    d.append(make('header','dv-dialog-head',make('h2','',titleText),close),body);
    game.append(d);modal=d;
    d.addEventListener('close',()=>{if(d===modal)modal=null;d.remove();});
    d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}});
    d.showModal();return {d,body};
  }
  function field(text,input){return make('label','dv-field',make('span','',text),input);}
  function formError(){return el('p',{class:'dv-form-error',role:'status'});}
  function confirmRemoval(node, opener){
    if(busy)return;
    const {d,body}=dialog('Удалить постройку');
    const error=formError();
    const cancel=btn('Отмена','dv-secondary',()=>d.close());
    const confirm=btn('Удалить','dv-secondary dv-remove',async()=>{
      if(confirm.disabled)return;
      confirm.disabled=true;
      cancel.disabled=true;
      try{
        await api('devils/nodes/'+encode(node.id),'DELETE');
        d.close();
        notify('Постройка удалена');
        await load(false);
        (pane.querySelector('.dv-node-select')||build).focus({preventScroll:true});
      }catch(err){
        error.textContent=err.message;
      }finally{
        confirm.disabled=false;
        cancel.disabled=false;
      }
    });
    body.append(make('p','dv-sub','Убрать «'+node.name+'» с карты? Поручения останутся в книге.'),
      error,make('div','dv-form',cancel,confirm));
    d.addEventListener('close',()=>{if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
    cancel.focus();
  }
  function buildingModal(node=null){
    if(!snapshot||busy)return;
    const {d,body}=dialog(node?'Изменить постройку':'Новая постройка');
    let kind=node?.kind||snapshot.kinds[0]?.id;
    const selection=make('div','dv-kinds');
    const name=el('input',{required:'',maxlength:'80',autocomplete:'off',value:node?.name||kindName(kind)||''});
    const desc=make('p','dv-sub','');
    function displayKind(){
      selection.replaceChildren(...snapshot.kinds.map(k=>{
        const option=btn('','dv-kind',()=>{
          const rename=!name.value.trim()||name.value===kindName(kind);kind=k.id;
          if(rename)name.value=k.name;displayKind();
        },{'aria-pressed':String(k.id===kind)});
        option.append(portrait(k.id),make('strong','',k.name));return option;
      }));
      desc.textContent=snapshot.kinds.find(k=>k.id===kind)?.description||'';
    }
    const error=formError(), form=el('form',{class:'dv-form'});
    const submit=el('button',{type:'submit',class:'dv-primary'},node?'Сохранить имя':'Выбрать место на карте');
    const move=btn('Перенести на карте','dv-secondary',()=>beginPlacement());
    function beginPlacement(){
      if(!form.reportValidity()||!name.value.trim())return;
      placing={node,kind,name:name.value.trim()};
      d.close();
      for(const {sheet} of worldSheets){
        const ghost=make('div','dv-ghost',portrait(kind));ghost.hidden=true;sheet.append(ghost);ghosts.push(ghost);
      }
      placement.hidden=false;viewport.classList.add('placing');
      placeText.textContent='Выбери участок для «'+placing.name+'»';build.disabled=true;
      if(node)go(zoneIndex(node.zone),node.x,node.y);
      viewport.scrollIntoView({block:'nearest'});viewport.focus({preventScroll:true});
    }
    form.onsubmit=async e=>{
      e.preventDefault();
      if(!node){beginPlacement();return;}
      if(!name.value.trim()){error.textContent='Введи название постройки.';return;}
      submit.disabled=true;move.disabled=true;
      try{
        await api('devils/nodes/'+encode(node.id),'PATCH',{name:name.value.trim()});
        d.close();notify('Название постройки сохранено');await load(false);
      }catch(err){error.textContent=err.message;}finally{submit.disabled=false;move.disabled=false;}
    };
    if(!node){displayKind();form.append(selection,desc);}
    if(node)form.append(make('div','dv-edit-preview',portrait(kind),make('strong','',kindName(kind))));
    form.append(field('Название постройки',name),error,submit);
    if(node)form.append(move);
    body.append(form);
  }
  viewport.addEventListener('pointermove',e=>{
    if(!placing||busy||e.pointerType!=='mouse')return;
    for(const [i,view] of worldSheets.entries()){
      const ghost=ghosts[i],r=view.sheet.getBoundingClientRect();
      if(!ghost)continue;
      ghost.hidden=e.clientX<r.left||e.clientX>r.right;
      if(ghost.hidden)continue;
      const x=(e.clientX-r.left)*100/r.width,y=(e.clientY-r.top)*100/r.height;
      ghost.style.left=x+'%';ghost.style.top=y+'%';
      ghost.classList.toggle('blocked',Boolean(placementProblem(i,x,y)));
    }
  });
  function placementProblem(index,x,y){
    const width=index===1?26:14;
    if(Math.abs(x*gridW/100-riverLine(index,y*gridH/100)) < width+1)return 'Здесь русло реки. Выбери сухой участок.';
    if(snapshot.nodes.some(n=>n.zone===districts[index].id && n.id!==placing.node?.id &&
      Math.abs(n.x-x)<5 && Math.abs(n.y-y)<7))return 'Место занято. Выбери соседний участок.';
    return '';
  }
  function cancelPlace(){
    if(busy)return;
    placing=null;for(const ghost of ghosts.splice(0))ghost.remove();placement.hidden=true;viewport.classList.remove('placing');build.disabled=false;
  }
  function placeAtCenter(){
    if(!placing)return;
    const x=(viewport.scrollLeft+viewport.clientWidth/2)/width;
    savePlacement(district,(x-district)*100,(viewport.scrollTop+viewport.clientHeight/2)/strip.clientHeight*100);
  }
  async function savePlacement(index,x,y){
    if(!placing||busy)return;
    const bound=v=>Math.max(5,Math.min(95,Math.round(v)));
    const point={x:bound(x),y:bound(y),zone:districts[index].id};
    const former=placing.node;
    const problem=placementProblem(index,point.x,point.y);
    if(problem){placeText.textContent=problem;return;}
    busy=true;placeText.textContent='Сохраняем постройку…';
    try{
      const answer=await api(former?'devils/nodes/'+encode(former.id):'devils/nodes',former?'PATCH':'POST',
        {...point,name:placing.name,...(former?{}:{kind:placing.kind})});
      selected=String((answer.node||answer).id??former?.id??'');storageSet('node',selected);tab='node';
      busy=false;cancelPlace();notify(former?'Постройка перенесена':'Постройка возведена');
      await load(false);go(index,point.x,point.y);
    }catch(err){placeText.textContent=err.message;}finally{busy=false;}
  }
  function composeModal(node){
    const {d,body}=dialog('Поручение Codex');
    const key='draft.'+node.id;
    let draft={};try{draft=JSON.parse(storageGet(key))||{};}catch{/* Empty draft. */}
    const title=el('input',{required:'',maxlength:'120',placeholder:'Какую работу поручить?',value:draft.title||''});
    const description=el('textarea',{required:'',maxlength:'8000',rows:'5',placeholder:'Опиши модуль, желаемое поведение и результат.'},draft.description||'');
    const form=el('form',{class:'dv-form'}),error=formError();
    const saveDraft=()=>storageSet(key,JSON.stringify({title:title.value,description:description.value}));
    form.addEventListener('input',saveDraft);
    const submit=el('button',{type:'submit',class:'dv-primary'},'Передать Codex');
    const local=btn('Сохранить черновик','dv-secondary',()=>{saveDraft();d.close();notify('Черновик сохранён в этом браузере');});
    submit.disabled=!snapshot.codex.available;
    form.append(make('div','dv-edit-preview',portrait(node.kind),make('strong','',node.name)),
      field('Название задачи',title),field('Что нужно сделать',description),
      make('p','dv-codex-state',make('i',snapshot.codex.available?'live':'bad'),
        snapshot.codex.detail || (snapshot.codex.available?'Codex на связи':'Codex сейчас недоступен. Черновик можно сохранить.')),
      error,submit,local);
    form.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled)return;
      if(!title.value.trim()||!description.value.trim()){error.textContent='Заполни название и описание задачи.';return;}
      submit.disabled=true;submit.textContent='Передаём…';local.disabled=true;error.textContent='';
      try{
        const result=await api('devils/tasks','POST',{node_id:node.id,title:title.value.trim(),description:description.value.trim()});
        storageSet(key,'');d.close();notify('Поручение записано');await load(false);
        const task=result.task||result;if(task.id!=null)taskModal(snapshot.tasks.find(t=>t.id===task.id)||task);
      }catch(err){error.textContent=err.message;}finally{submit.disabled=false;local.disabled=false;submit.textContent='Передать Codex';}
    };
    body.append(form);title.focus();
  }
  async function taskModal(item){
    const {d,body}=dialog('Запись в книге поручений');
    const status=make('div','dv-task-status'),thread=make('div','dv-thread'),error=formError();
    const node=snapshot.nodes.find(n=>String(n.id)===String(item.node_id));
    const text=el('textarea',{required:'',rows:'3',maxlength:'8000',placeholder:'Уточнение к задаче'});
    const submit=el('button',{type:'submit',class:'dv-primary'},'Передать уточнение');
    const messageForm=el('form',{class:'dv-form'},field('Продолжение поручения',text),submit);
    let sending=false, sequence=0;
    function display(task){
      status.replaceChildren(badge(task.status),make('small','',stamp(task.updated_at||task.created_at)));
      const messages=Array.isArray(task.messages)?task.messages:[];
      thread.replaceChildren();
      for(const m of messages){
        const txt=m.text||m.content||m.message;
        if(typeof txt==='string' && txt.trim())thread.append(make('article','dv-message',make('strong','',m.role==='assistant'?'Codex':m.role==='user'?'Вы':m.author||'Запись'),make('p','',txt)));
      }
      if(task.reply&&!messages.some(m=>[m.text,m.content,m.message].includes(task.reply)))
        thread.append(make('article','dv-message',make('strong','','Codex'),make('p','',task.reply)));
      if(task.files?.length)thread.append(el('details',{class:'dv-changes'},make('summary','','Изменённые файлы · '+task.files.length),
        ...task.files.map(f=>make('code','',f.status+'  '+f.path))));
      if(task.thread_id && /^[a-zA-Z0-9_-]+$/.test(task.thread_id)){
        const command='codex resume '+task.thread_id;
        const copy=btn('Скопировать команду','dv-secondary',async()=>{
          try{await navigator.clipboard.writeText(command);notify('Команда скопирована');}
          catch{const range=document.createRange();range.selectNodeContents(code);getSelection().removeAllRanges();getSelection().addRange(range);notify('Команда выделена для копирования');}
        });
        const code=make('code','dv-resume',command);
        thread.append(el('a',{href:'codex://threads/'+encode(task.thread_id),class:'dv-thread-link'},'Открыть ветку в Codex ↗'),code,copy);
      }
      submit.disabled=sending||!snapshot.codex.available||['queued','running','starting'].includes(task.status);
    }
    async function read(){
      const seq=++sequence;
      try{
        const response=await api('devils/tasks/'+encode(item.id));if(!d.open||seq!==sequence)return;
        const task=response.task||response;
        display({...task,messages:response.messages||task.messages});error.textContent='';
      }catch(err){if(d.open)error.textContent=err.message;}
    }
    const poll=setInterval(()=>{if(!document.hidden&&!sending)read();},8000);
    d.addEventListener('close',()=>clearInterval(poll),{once:true});
    messageForm.onsubmit=async e=>{
      e.preventDefault();if(sending||submit.disabled||!text.value.trim())return;
      sending=true;submit.disabled=true;submit.textContent='Передаём…';
      try{
        await api('devils/tasks/'+encode(item.id)+'/messages','POST',{text:text.value.trim()});text.value='';notify('Уточнение записано');
        sending=false;await Promise.all([read(),load(false)]);
      }catch(err){error.textContent=err.message;submit.disabled=false;}finally{sending=false;submit.textContent='Передать уточнение';}
    };
    body.append(make('small','dv-location',node?.name||'Поручение'),make('h3','dv-task-title',item.title),
      status,make('p','dv-description',item.description),make('small','dv-last','Изменения хранятся в отдельной рабочей копии. Для продолжения в личном чате Hermes напиши «Черти '+item.id+': …».'),thread,messageForm,error);
    display(item);await read();
  }
  let loadId=0;
  async function load(first){
    const request=++loadId;refresh.disabled=true;
    try{
      const data=await api('devils');if(request!==loadId||!game.isConnected)return;
      snapshot={...data,nodes:data.nodes||[],agents:data.agents||[],tasks:data.tasks||[],kinds:data.kinds||[],
        stats:data.stats||{},codex:data.codex||{}};
      const saved=selected||storageGet('node');
      const current=snapshot.nodes.find(n=>String(n.id)===saved)||snapshot.nodes.find(n=>zoneIndex(n.zone)===district)||snapshot.nodes[0];
      selected=current?String(current.id):'';
      if(first&&!storageGet('district')&&current)district=zoneIndex(current.zone);
      build.disabled=!!placing||!snapshot.kinds.length;
      updateStats();paintMap();renderPanel();boundaries();if(first)go(district);
      gameError.hidden=true;
      connection.textContent='Состояние усадьбы · '+dateOnlyTime(new Date());
    }catch(err){
      if(request!==loadId||!game.isConnected)return;
      gameError.hidden=false;gameError.textContent='Не удалось обновить усадьбу. '+err.message;
      connection.textContent=snapshot?'Показано последнее полученное состояние':'Нет связи с усадьбой';
    }finally{if(request===loadId)refresh.disabled=false;}
  }
  build.disabled=true;boundaries();resizeMap();
  const observer=new ResizeObserver(()=>{if(game.isConnected)resizeMap();});observer.observe(viewport);
  const cleanup=()=>{observer.disconnect();clearInterval(pollTimer);clearTimeout(scrollTimer);if(modal?.open)modal.close();};
  const removed=new MutationObserver(()=>{if(!game.isConnected){cleanup();removed.disconnect();}});
  removed.observe(main,{childList:true});
  await Promise.all([load(true),loadScenery()]);
  if(snapshot&&game.isConnected)paintMap(true);
  const taskId=new URLSearchParams(location.search).get('task');
  if(snapshot&&game.isConnected&&taskId&&/^[1-9]\d*$/.test(taskId)){
    try { await taskModal(await api('devils/tasks/'+encode(taskId))); }
    catch(error) { notify(error.message); }
  }
  if(game.isConnected)pollTimer=setInterval(()=>{if(!document.hidden&&!busy)load(false);},15000);
}
