"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const ctx = canvas.getContext("2d");
const map = $("map");
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const catalog = [
  {id:"hermes", name:"Цитадель Hermes", short:"Hermes", glyph:"✦", state:"Работа", tone:"#e1ad62", target:[0,0], size:4, width:212, ranks:["III · координация","I · первичный разбор"], description:"Ядро Workbench связывает сбор публикаций, обработку истории и локальные модели."},
  {id:"archive", name:"Архив хроник", short:"Архив", glyph:"▤", state:"Работа", tone:"#e1ad62", target:[-1,7], size:3, width:137, ranks:["II · сводка истории"], description:"Хранит курсоры и сводки явно выбранных чатов. На карте показан демонстрационный запрос к его каталогу."},
  {id:"models", name:"Кузница моделей", short:"Кузница", glyph:"♢", state:"Работа", tone:"#e1ad62", target:[9,0], size:3, width:152, ranks:["II · анализ"], description:"Локальный маршрутизатор моделей. Сценарий обращается к опубликованному каталогу конфигураций."},
  {id:"drafts", name:"Врата черновиков", short:"Черновики", glyph:"⟡", state:"Остановка", tone:"#d07566", target:[-8,5], size:3, width:140, ranks:[], description:"Изолированные задачи Codex. В сценарии недоступность запроса показана пунктиром."},
  {id:"telegram", name:"Дозор Telegram", short:"Дозор", glyph:"⚑", state:"Запланировано", tone:"#bb9976", target:[3,-8], size:2, width:95, ranks:[], description:"Коллекции Telegram из выбранных оператором источников. Время следующего запуска в сценарии неизвестно."},
  {id:"feed", name:"Хранилище ленты", short:"Хранилище", glyph:"⁙", state:"Ожидание", tone:"#ab9d95", target:[5,7], size:3, width:140, ranks:[], description:"Подготовленные публикации, доступные через ленту Workbench."},
];
const contracts = [
  {id:"chats", receiver:"archive", endpoint:"GET /api/chats/state", flags:["transfer"]},
  {id:"model-catalog", receiver:"models", endpoint:"GET /api/models", flags:["transfer"], optional:true},
  {id:"draft-task", receiver:"drafts", endpoint:"GET /api/devils/tasks/{id}", flags:[], broken:true},
  {id:"telegram-news", receiver:"telegram", endpoint:"GET /api/news/collections", flags:[], optional:true},
  {id:"feed-page", receiver:"feed", endpoint:"GET /api/feed", flags:[], optional:true},
];
const assets = {};
const limits = {left:-576,top:-348,width:1152,height:768};
const ready = Promise.all(Object.entries(images).map(async ([name, url]) => {
  const image = new Image();
  image.src = url;
  await image.decode();
  assets[name] = image;
}));
const bits = new URLSearchParams(location.search).get("seed");
let seed = /^(0|[1-9]\d{0,9})$/.test(bits ?? "") ? Math.min(Number(bits), 2147483647) : 120;
const camera = {x:0,y:0,zoom:1};
let view = {width:0,height:0,scale:1,density:1,center:0};
let nodes = [];
let wires = [];
let masonry = [];
let selected = "hermes";
let selectedEdge = "";
let visibleLinks = "all";
let mode = "transfer";
let started = performance.now();
let hovered = "";
let frame = 0;
let signalTimers = [];
const block = ([u,v]) => u + "/" + v;
const steps = [[1,0],[0,1],[-1,0],[0,-1]];
let lowlands;

function random(a, b, offset = 0) {
  let x = Math.imul(a + 97, 0x30a7d11b) ^ Math.imul(b + 891, 0x15689a11) ^ Math.imul(seed + offset + 15, 0x5bd1e995);
  x = Math.imul(x ^ x >>> 16, 0x2c1b3c6d);
  return ((x ^ x >>> 13) >>> 0) / 4294967296;
}

function iso([u,v]) { return [(u-v)*23, (u+v)*11.5] }
function cells(x,y) { return [(x/23+y/11.5)/2, (y/11.5-x/23)/2] }
function shape(x,y,size) {
  const half = size / 2;
  return [[x-half,y-half],[x+half,y-half],[x+half,y+half],[x-half,y+half]].map(iso);
}
function terrainRead() {
  const image = assets.terrain;
  const probe = document.createElement("canvas");
  probe.width = image.width;
  probe.height = image.height;
  const sampler = probe.getContext("2d");
  sampler.drawImage(image, 0, 0);
  return sampler.getImageData(0,0,probe.width,probe.height);
}
function walkable([u,v]) {
  const [x,y] = iso([u,v]);
  if ((x/438)**2 + ((y-25)/238)**2 > 1 || y < -169) return false;
  const ix = Math.floor((x-limits.left) * lowlands.width / limits.width);
  const iy = Math.floor((y-limits.top) * lowlands.height / limits.height);
  const pixel = (iy * lowlands.width + ix) * 4;
  const [red,green,blue] = lowlands.data.subarray(pixel,pixel+3);
  return red + green + blue > 36 && red < 75 + Math.max(green,blue)*2;
}
function putBuildings() {
  const occupied = [];
  for (const spec of catalog) {
    const [tu,tv] = spec.target;
    const options = [];
    for (let u = tu - 3; u <= tu + 3; u++) {
      for (let v = tv - 3; v <= tv + 3; v++) {
        const dist = Math.abs(u-tu) + Math.abs(v-tv);
        const [x,y] = iso([u,v]);
        const half = spec.size / 2;
        const valid = [u-half,u,u+half].every((cu) =>
          [v-half,v,v+half].every((cv) => walkable([cu,cv])));
        const spaced = occupied.every((n) => {
          const gap = (n.size+spec.size)/2;
          const [sx,sy] = iso([n.u,n.v]);
          const separated = Math.abs(n.u-u) >= gap+1.5 || Math.abs(n.v-v) >= gap+1.5;
          const clear = Math.abs(sx-x) > (spec.width+n.width)*.41 || Math.abs(sy-y) > 85;
          return separated && clear;
        });
        if (valid && spaced) {
          const score = dist + Math.hypot(u,v)*.035 + random(u,v,37)*1.8;
          options.push({u,v,score});
        }
      }
    }
    const choice = options.sort((a,b) => a.score-b.score)[0];
    if (choice) occupied.push({...spec,...choice});
  }
  return occupied.sort((a,b) => a.u+a.v-b.u-b.v);
}
function cutRoad(start, end, closed, used) {
  const best = new Map();
  const frontier = [{point:start, g:0, h:0, previous:null, direction:-1}];
  while (frontier.length) {
    frontier.sort((a,b) => b.g+b.h-a.g-a.h);
    const state = frontier.pop();
    const at = block(state.point);
    if (at === block(end)) {
      const points = [];
      for (let cursor = state; cursor; cursor = cursor.previous) points.unshift(cursor.point);
      return points;
    }
    const k = at + "/" + state.direction;
    if (best.has(k) && best.get(k) <= state.g) continue;
    best.set(k,state.g);
    for (const [direction,[du,dv]] of steps.entries()) {
      const point = [state.point[0]+du,state.point[1]+dv];
      if (!walkable(point) || closed(point)) continue;
      const penalized = (used.get(block(point)) || 0) * 2.7;
      const turn = state.direction !== -1 && direction !== state.direction ? .75 : 0;
      const h = Math.abs(point[0]-end[0]) + Math.abs(point[1]-end[1]);
      frontier.push({point,g:state.g+1+turn+penalized,h,previous:state,direction});
    }
  }
  return [];
}
function ports(n) {
  const outer = Math.floor(n.size / 2) + 1;
  return steps.map(([u,v]) => [n.u+u*outer,n.v+v*outer]);
}
function makeWires() {
  const core = nodes.find((n) => n.id === "hermes");
  const touchpoints = new Map();
  const used = new Map();
  const occupied = ([u,v]) => nodes.some((n) =>
    Math.abs(n.u-u) <= n.size/2 && Math.abs(n.v-v) <= n.size/2);
  const links = [];
  for (const contract of contracts) {
    const other = nodes.find((n) => n.id === contract.receiver);
    if (!other || !core) continue;
    const options = ports(core).flatMap((start) => ports(other).map((end) => ({
      start,end,distance:Math.hypot(start[0]-end[0],start[1]-end[1]) + (touchpoints.get(block(start)) || 0)*5,
    }))).filter(({start,end}) => walkable(start) && walkable(end) && !occupied(start) && !occupied(end));
    options.sort((a,b) => a.distance-b.distance);
    let path = [];
    for (const {start,end} of options) {
      path = cutRoad(start,end,occupied,used);
      if (path.length) break;
    }
    if (!path.length) continue;
    touchpoints.set(block(path[0]),(touchpoints.get(block(path[0])) || 0)+1);
    path.forEach((point) => used.set(block(point),(used.get(block(point)) || 0)+1));
    const base = path.map(iso);
    for (const response of contract.broken ? [false] : [false,true]) {
      const offset = (response ? 3.8 : -3.8);
      const points = base.map(([x,y]) => [x,y + offset]);
      const from = response ? other : core;
      const to = response ? core : other;
      links.push({...contract, key:contract.id+(response?":response":":request"),
        type:response?"Ответ":"Запрос",from,to,response,points:response ? points.reverse() : points});
    }
  }
  return links;
}
function scatter() {
  const points = [];
  for (let i=0; i<270 && points.length<38; i++) {
    const x = Math.round(random(i,2,8)*820-410);
    const y = Math.round(random(i,3,8)*350-129);
    const [u,v] = cells(x,y);
    if (!walkable([u,v]) || points.some((p) => Math.hypot(p.x-x,p.y-y)<27)) continue;
    if (nodes.some((n) => Math.abs(n.u-u)<n.size/2+1 && Math.abs(n.v-v)<n.size/2+1)) continue;
    points.push({x,y,tone:random(i,4,8)<.4?"#c099704f":"#b0654a41",kind:i%3});
  }
  return points;
}
function world() {
  nodes = putBuildings();
  wires = makeWires();
  masonry = scatter();
  markers();
  refreshDetails();
  refreshGraph();
  drawSoon();
}

function points(ctx, line) {
  ctx.beginPath();
  ctx.moveTo(...line[0]);
  for (const item of line.slice(1)) ctx.lineTo(...item);
}
function stroke(line, color, size) {
  points(ctx,line);
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  ctx.stroke();
}
function diamond(line, fill, border) {
  points(ctx,line);
  ctx.closePath();
  if (fill) {ctx.fillStyle=fill;ctx.fill()}
  if (border) {ctx.strokeStyle=border;ctx.lineWidth=1.35;ctx.stroke()}
}
function isShown(wire) {
  return visibleLinks === "all" || wire.from.id === selected || wire.to.id === selected;
}
function wireStatus(wire) {
  if (wire.broken || mode === "fault" && wire.id === "chats") return "Ошибка";
  if (!wire.flags.includes(mode) || performance.now()-started > 9400) return "Ожидание";
  return "Передача";
}
function travel(line, progress) {
  const lengths = line.slice(1).map(([x,y],i) => Math.hypot(x-line[i][0],y-line[i][1]));
  let distance = lengths.reduce((a,b) => a+b,0) * progress;
  for (let index=0; index<lengths.length; index++) {
    if (distance <= lengths[index] && lengths[index]) {
      const fraction = distance / lengths[index];
      const [x,y] = line[index];
      const [tx,ty] = line[index+1];
      return [x+(tx-x)*fraction,y+(ty-y)*fraction];
    }
    distance -= lengths[index];
  }
  return line.at(-1);
}
function citizen(x,y,rank) {
  x = Math.round(x); y = Math.round(y);
  const sprite = [
    "000112000","001222100","012443210","012333210","011333110",
    "001222100","011222110","012222210","112222211","112252211",
    "112252211","012222210","012121210","011010110",
  ];
  const inks = ["","#1b1115",rank==="III"?"#775049":"#604048","#caaf8c","#e9bc6c","#74383d"];
  for (const [row,rowPixels] of sprite.entries()) {
    for (const [col,index] of [...rowPixels].entries()) {
      if (index==="0") continue;
      ctx.fillStyle=inks[Number(index)];
      ctx.fillRect(x+col-4,y+row-14,1,1);
    }
  }
}
function wireColor(wire) {
  if (wireStatus(wire) === "Ошибка") return "#cb7766";
  return wire.response ? "#79ace9" : "#e6b554";
}
function paintWire(wire,time) {
  if (!isShown(wire)) return;
  const path = wire.points;
  const status = wireStatus(wire);
  const focus = wire.key=== selectedEdge || wire.key===hovered;
  const color = wireColor(wire);
  ctx.save();
  stroke(path,"#100c11",focus?6.6:4.3);
  ctx.globalAlpha = focus ? 1 : status === "Ожидание" ? .5 : .94;
  if (status === "Ошибка") ctx.setLineDash([6,5]);
  stroke(path,color,focus?2.7:1.55);
  ctx.setLineDash([]);
  for (const [x,y] of [path[0],path.at(-1)]) {
    ctx.fillStyle = "#1d1218"; ctx.fillRect(x-3,y-3,6,6);
    ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(x-3,y-3,6,6);
  }
  if (status === "Передача") {
    const lag = wire.response?3000:0;
    const value = Math.max(0,time-started-lag);
    if (value > 0) {
      const phase = reduce.matches ? .66 : (value % 4800)/4800;
      const [x,y] = travel(path,phase);
      ctx.fillStyle = color; ctx.fillRect(x-3,y-2,7,5);
      ctx.fillStyle = "#fff1bd"; ctx.fillRect(x-1,y-1,3,2);
      if (!wire.response) citizen(x+10,y-2,"II");
    }
  }
  ctx.restore();
}
function paintNode(node) {
  const [x,y] = iso([node.u,node.v]);
  const image = assets[node.id];
  const outline = shape(node.u,node.v,node.size);
  const width = node.width;
  const height = width * image.height / image.width;
  diamond(outline,"#170e1396",node.id===selected?"#f2c371":"#795843");
  ctx.drawImage(image,Math.round(x-width/2),Math.round(y-height+node.size*3.4),width,height);
  if (node.id === selected) {
    const [,right,bottom,left] = outline;
    stroke([right,bottom,left],"#f2c371",1.5);
  }
  const status = node.state !== "Работа" ? "#8c796d" : "#e9c37a";
  ctx.fillStyle = "#201014"; ctx.fillRect(x+9,y+8,7,7);
  ctx.fillStyle = status; ctx.fillRect(x+11,y+10,3,3);
}
function render(time) {
  frame=0;
  const {density,scale,width,height,center} = view;
  ctx.setTransform(density,0,0,density,0,0);
  ctx.fillStyle="#080609";
  ctx.fillRect(0,0,width,height);
  ctx.translate(Math.round(width/2+camera.x),Math.round(center+camera.y));
  ctx.scale(scale,scale);
  ctx.drawImage(assets.terrain,limits.left,limits.top,limits.width,limits.height);
  for (const item of masonry) {
    ctx.fillStyle=item.tone;
    ctx.fillRect(item.x,item.y,2+item.kind,1);
    ctx.fillRect(item.x+1,item.y-1,1+item.kind,1);
  }
  for (const wire of wires) paintWire(wire,time);
  for (const node of nodes) paintNode(node);
  const core = nodes.find((node) => node.id==="hermes");
  if (core) {
    const [x,y] = iso([core.u,core.v]);
    citizen(x+22,y+21,"III");
    citizen(x+43,y+13,"I");
  }
  positionMarkers();
  if (mode==="transfer" && time-started<9500 && !reduce.matches) drawSoon();
  if (mode==="transfer" && time-started>=9400 && $("traffic").value !== "Передача завершена") {
    $("traffic").value = "Передача завершена";
    refreshGraph();
    if (selectedEdge) refreshDetails();
  }
}
function drawSoon() {
  if (!frame && assets.terrain && nodes.length) frame=requestAnimationFrame(render);
}
function screen(x,y) {
  return [view.width/2+camera.x+x*view.scale,view.center+camera.y+y*view.scale];
}
function worldAt(x,y) {
  return [(x-view.width/2-camera.x)/view.scale,(y-view.center-camera.y)/view.scale];
}
function resize() {
  view.width=innerWidth;view.height=innerHeight;
  view.density=innerWidth>=850?.67:1;
  view.center=innerHeight*(innerWidth<600?.43:.54);
  canvas.width=Math.round(view.width*view.density);
  canvas.height=Math.round(view.height*view.density);
  ctx.imageSmoothingEnabled=false;
  calcScale();
  drawSoon();
}
function calcScale() {
  view.scale=Math.min(view.width/(view.width<600?720:1120),view.height/730)*camera.zoom;
}
function zoom(factor,x=view.width/2,y=view.center) {
  const [wx,wy]=worldAt(x,y);
  camera.zoom=Math.max(.65,Math.min(3.1,camera.zoom*factor));
  calcScale();
  camera.x=x-view.width/2-wx*view.scale;
  camera.y=y-view.center-wy*view.scale;
  drawSoon();
}
function pan(dx,dy) {
  camera.x=Math.max(-view.width,Math.min(view.width,camera.x+dx));
  camera.y=Math.max(-view.height,Math.min(view.height,camera.y+dy));
  drawSoon();
}
function center() {
  Object.assign(camera,{x:0,y:0,zoom:1});
  calcScale();
  drawSoon();
}

function markers() {
  $("markers").replaceChildren(...nodes.map((node) => {
    const control = document.createElement("button");
    control.id="mark-"+node.id;control.className="mark";
    control.setAttribute("aria-label",node.name);
    control.style.setProperty("--light",node.tone);
    const label=document.createElement("span"); label.textContent=node.short;
    control.append(label);
    control.addEventListener("click",() => select(node.id));
    return control;
  }));
}
function positionMarkers() {
  for (const node of nodes) {
    const [x,y] = iso([node.u,node.v]);
    const [sx,sy] = screen(x,y+(node.size===4?33:26));
    const mark = $("mark-"+node.id);
    mark.hidden=sx<21||sx>view.width-21||sy<75||sy>view.height-23;
    mark.style.left=Math.round(sx)+"px";mark.style.top=Math.round(sy)+"px";
    mark.setAttribute("aria-pressed",String(node.id===selected));
  }
}
function details(open) {
  $("details").hidden=!open;
  $("handle").setAttribute("aria-expanded",String(open));
}
function addLine(parent,text,small=false) {
  const p=document.createElement("p");
  if (small) {const sub=document.createElement("small");sub.textContent=text;p.append(sub)}
  else p.textContent=text;
  parent.append(p);
}
function refreshDetails() {
  const panel=$("details");
  panel.replaceChildren();
  const wire=wires.find((entry) => entry.key===selectedEdge);
  if (wire) {
    $("sigil").textContent=wire.response?"◂":"▸";$("kind").textContent=wire.type.toUpperCase();
    $("name").textContent=wire.from.short+" → "+wire.to.short;$("status").textContent=wireStatus(wire);
    addLine(panel,wire.endpoint);
    addLine(panel,wire.key+" · "+wireStatus(wire)+" · демонстрационный обмен",true);
    return;
  }
  const node=nodes.find((entry) => entry.id===selected) || nodes.find((entry) => entry.id==="hermes");
  if (!node) return;
  $("sigil").textContent=node.glyph;$("kind").textContent="СЛУЖБА";
  $("name").textContent=node.name;$("status").textContent=node.state;
  addLine(panel,node.description);
  addLine(panel,"Экземпляры LLM: "+node.ranks.length+(node.ranks.length?" · "+node.ranks.join(" · "):""),true);
  const filter=document.createElement("button");
  filter.textContent=visibleLinks==="all"?"Показать связи службы":"Показать все связи";
  filter.addEventListener("click",() => {
    visibleLinks=visibleLinks==="all"?node.id:"all";
    refreshDetails();
    $("details").lastElementChild.focus();
    drawSoon();
  });
  panel.append(filter);
}
function select(id) {
  selected=id;selectedEdge="";
  refreshDetails();
  details(true);
  drawSoon();
}
function inspect(wire) {
  selectedEdge=wire.key;
  refreshDetails();
  details(true);
  drawSoon();
}
function refreshGraph() {
  const graphPositions={hermes:[150,92],archive:[45,150],models:[251,150],drafts:[44,42],telegram:[251,42],feed:[150,177]};
  const graph=$("diagram");
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 300 200");
  svg.setAttribute("preserveAspectRatio","none");
  svg.setAttribute("aria-hidden","true");
  for (const wire of wires) {
    const [x,y]=graphPositions[wire.from.id];
    const [dx,dy]=graphPositions[wire.to.id];
    const distance=Math.hypot(dx-x,dy-y);
    const ux=(dx-x)/distance,uy=(dy-y)/distance;
    const sx=x+ux*18-uy*4,sy=y+uy*18+ux*4;
    const ex=dx-ux*24-uy*4,ey=dy-uy*24+ux*4;
    const color=wireColor(wire);
    const line=document.createElementNS(ns,"path");
    const arrow=" M "+(ex-ux*7-uy*3)+" "+(ey-uy*7+ux*3)+" L "+ex+" "+ey+" L "+(ex-ux*7+uy*3)+" "+(ey-uy*7-ux*3);
    line.setAttribute("d","M "+sx+" "+sy+" L "+ex+" "+ey+arrow);
    line.setAttribute("stroke",color);
    line.setAttribute("fill","none");
    line.setAttribute("stroke-width",wireStatus(wire)==="Передача"?"2.2":"1.4");
    if (wireStatus(wire)==="Ошибка") line.setAttribute("stroke-dasharray","4 3");
    svg.append(line);
  }
  graph.replaceChildren(svg,...nodes.map((node) => {
    const button=document.createElement("button");
    const [x,y]=graphPositions[node.id];
    button.style.left=x/3+"%";button.style.top=y/2+"%";button.textContent=node.short;
    button.addEventListener("click",() => {
      $("graph").hidden=true;
      select(node.id);
      $("handle").focus();
    });
    return button;
  }));
  $("edges").replaceChildren(...wires.map((wire) => {
    const button=document.createElement("button");
    button.textContent=wire.from.short+" → "+wire.to.short+" · "+wire.type+" · "+wireStatus(wire);
    button.addEventListener("click",() => {
      $("graph").hidden=true;
      inspect(wire);
      $("handle").focus();
    });
    return button;
  }));
}
function menu(open) {
  $("menu").hidden=!open;
  $("menu-button").setAttribute("aria-expanded",String(open));
  (open?$("open-map"):$("menu-button")).focus();
}
function scenario(next) {
  for (const timer of signalTimers) clearTimeout(timer);
  signalTimers=[];
  mode=next;
  started=performance.now();
  for (const button of document.querySelectorAll("[data-mode]")) button.setAttribute("aria-pressed",String(button.dataset.mode===mode));
  $("traffic").value={transfer:"Запрос и обратный сигнал",idle:"Линии без трафика",fault:"Канал архива недоступен"}[mode];
  refreshDetails();
  refreshGraph();
  drawSoon();
  if (mode==="transfer" && reduce.matches) signalTimers=[40,3100,9500].map((delay) => setTimeout(drawSoon,delay));
}

function distance(x,y,[[ax,ay],[bx,by]]) {
  const dx=bx-ax,dy=by-ay;
  const t=Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(x-ax-t*dx,y-ay-t*dy);
}
function nearWire(x,y) {
  let pair=null;
  let min=8/view.scale;
  for (const wire of wires.filter(isShown)) {
    for (let i=1;i<wire.points.length;i++) {
      const offset=distance(x,y,[wire.points[i-1],wire.points[i]]);
      if (offset<min) {min=offset;pair=wire}
    }
  }
  return pair;
}
function hover(event) {
  const [x,y]=worldAt(event.clientX,event.clientY);
  const wire=nearWire(x,y);
  const hint=$("hover");
  hovered=wire?.key ?? "";
  hint.hidden=!wire;
  if (wire) {
    hint.style.left=Math.max(5,Math.min(view.width-249,event.clientX+12))+"px";
    hint.style.top=Math.min(view.height-62,event.clientY+12)+"px";
    hint.textContent=wire.from.short+" → "+wire.to.short+" · "+wire.endpoint+" · "+wireStatus(wire);
  }
  drawSoon();
}

const pointers=new Map();
let travelDistance=0;
map.addEventListener("pointerdown",(event) => {
  if (event.button>0) return;
  travelDistance=pointers.size?80:0;
  pointers.set(event.pointerId,[event.clientX,event.clientY]);
  map.setPointerCapture(event.pointerId);
  $("hover").hidden=true;
});
map.addEventListener("pointermove",(event) => {
  const point=pointers.get(event.pointerId);
  if (!point) {if(event.pointerType==="mouse") hover(event);return}
  const current=[event.clientX,event.clientY];
  const [x,y]=current;
  travelDistance+=Math.hypot(x-point[0],y-point[1]);
  pointers.set(event.pointerId,current);
  if (pointers.size===1) {pan(x-point[0],y-point[1]);return}
  const other=[...pointers].find(([id]) => id!==event.pointerId)?.[1];
  if (!other) return;
  const last=Math.hypot(point[0]-other[0],point[1]-other[1]);
  if (last>3) zoom(Math.hypot(x-other[0],y-other[1])/last,(x+other[0])/2,(y+other[1])/2);
});
map.addEventListener("pointerup",(event) => {
  pointers.delete(event.pointerId);
  if(travelDistance>8||pointers.size) return;
  const pos=worldAt(event.clientX,event.clientY);
  const [u,v]=cells(...pos);
  const building=nodes.find((n) => Math.abs(u-n.u)<=n.size/2 && Math.abs(v-n.v)<=n.size/2);
  if (building) {select(building.id);return}
  const wire=nearWire(...pos);
  if (wire) inspect(wire);
});
map.addEventListener("pointercancel",(event) => pointers.delete(event.pointerId));
map.addEventListener("pointerleave",() => {$("hover").hidden=true;hovered="";drawSoon()});
map.addEventListener("wheel",(event) => {
  event.preventDefault();zoom(Math.exp(-event.deltaY*.0017),event.clientX,event.clientY);
},{passive:false});
map.addEventListener("keydown",(event) => {
  const deltas={ArrowLeft:[30,0],ArrowRight:[-30,0],ArrowUp:[0,30],ArrowDown:[0,-30]};
  if (event.key in deltas) pan(...deltas[event.key]);
  else if (event.key==="+" || event.key==="=") zoom(1.2);
  else if (event.key==="-") zoom(1/1.2);
  else return;
  event.preventDefault();
});
$("menu-button").addEventListener("click",() => menu($("menu").hidden));
$("open-map").addEventListener("click",() => menu(false));
$("open-graph").addEventListener("click",() => {
  menu(false);$("graph").hidden=false;$("close-graph").focus();refreshGraph();
});
$("close-graph").addEventListener("click",() => {$("graph").hidden=true;$("menu-button").focus()});
$("seed").value=seed;
$("seed-form").addEventListener("submit",(event) => {
  event.preventDefault();
  const next=$("seed").valueAsNumber;
  if (!Number.isInteger(next) || next<0 || next>2147483647) return;
  seed=next;selected="hermes";selectedEdge="";center();world();menu(false);
});
let down=0, swiped=false;
$("handle").addEventListener("pointerdown",(event) => {
  down=event.clientY;swiped=false;$("handle").setPointerCapture(event.pointerId);
});
$("handle").addEventListener("pointerup",(event) => {
  const diff=event.clientY-down;if(Math.abs(diff)>20) {swiped=true;details(diff<0)}
});
$("handle").addEventListener("click",() => {if(!swiped) details($("details").hidden);swiped=false});
$("zoom-in").addEventListener("click",() => zoom(1.22));
$("zoom-out").addEventListener("click",() => zoom(1/1.22));
$("center").addEventListener("click",center);
for (const button of document.querySelectorAll("[data-mode]")) button.addEventListener("click",() => scenario(button.dataset.mode));
window.addEventListener("keydown",(event) => {
  if(event.key!=="Escape") return;
  if(!$("graph").hidden) {$("graph").hidden=true;$("menu-button").focus()}
  else if(!$("menu").hidden) menu(false);
  else details(false);
});
window.addEventListener("resize",resize);
window.addEventListener("message",(event) => {
  if(window.parent===window || event.source!==window.parent || !event.data) return;
  const {type,requestId,value}=event.data;
  if(type==="playground.capture" && typeof requestId==="string" && requestId.length<160)
    window.parent.postMessage({type:"playground.capture.result",requestId,dataURL:canvas.toDataURL("image/png")},event.origin==="null"?"*":event.origin);
  if(type==="playground.select" && nodes.some((node) => node.id===value)) select(value);
  if(type==="playground.activity" && nodes.some((node) => node.id===value)) scenario("transfer");
});
ready.then(() => {
  lowlands=terrainRead();
  world();
  resize();
  scenario("transfer");
}).catch(() => {$("traffic").value="Не удалось загрузить игровой атлас"});
