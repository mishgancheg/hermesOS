"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("scene");
const ctx = canvas.getContext("2d");
const map = $("map");
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
// Every sector owns its nodes and contracts. `sector` is an explicit drill-down link;
// an `external` contract crosses the demo Internet boundary only on the city map.
const tower = (id, asset, name, short, description, options={}) => ({
  id, asset, name, short, description, size:2, width:111,
  glyph:"▣", state:"Ожидание", tone:"#b8a296", ranks:[], ...options,
});
const route = (id, from, to, endpoint, options={}) => ({id, from, to, endpoint, ...options});
const sectors = {
  city:{name:"Районы цитадели", nodes:[
    tower("hermes","hermes","Цитадель Hermes","Hermes","Ядро Workbench координирует напрямую подключённые районы.",
      {size:4,width:212,glyph:"✦",state:"Работа",tone:"#e1ad62",ranks:["III · координация","I · первичный разбор"]}),
    tower("archive","archive","Архив хроник","Архив","Обработка истории явно выбранных чатов.",
      {sector:"archive",size:3,width:137,glyph:"▤",state:"Работа",tone:"#e1ad62"}),
    tower("models","models","Кузница моделей","Кузница","Маршрутизация вызовов к локальным моделям и правилам принятия решений.",
      {sector:"models",size:3,width:152,glyph:"♢",state:"Работа",tone:"#e1ad62"}),
    tower("drafts","drafts","Врата черновиков","Черновики","Изолированное выполнение задач Codex. Внешний канал показан для сценария с удалённым исполнителем.",
      {sector:"drafts",size:3,width:140,glyph:"⟡",state:"Остановка",tone:"#d07566"}),
    tower("telegram","telegram","Дозор Telegram","Дозор","Коллекции публикаций из явно выбранных оператором источников.",
      {sector:"telegram",width:102,glyph:"⚑",state:"Запланировано",tone:"#bb9976"}),
    tower("feed","feed","Хранилище ленты","Лента","Подготовленные публикации и ссылки на исходные материалы.",
      {sector:"feed",size:3,width:140,glyph:"▤"}),
    tower("internet",null,"Портал Интернет","Интернет","Единственная внешняя граница города. Провода показывают, какие службы используют внешний канал в демонстрации.",
      {portal:true,width:118,glyph:"✧",state:"Внешняя сеть",tone:"#79b9f4"}),
  ], contracts:[
    route("chats","hermes","archive","GET /api/chats/state",{active:true,fault:true}),
    route("model-catalog","hermes","models","GET /api/models",{active:true}),
    route("draft-task","hermes","drafts","GET /api/devils/tasks/{id}",{broken:true}),
    route("telegram-news","hermes","telegram","GET /api/news/collections"),
    route("feed-page","hermes","feed","GET /api/feed"),
    route("telegram-internet","telegram","internet","Telegram API · получение выбранных публикаций",{external:true,active:true}),
    route("draft-internet","drafts","internet","Канал удалённого исполнителя · условие сценария",{external:true}),
    route("source-internet","feed","internet","Исходная ссылка публикации · переход к источнику",{external:true}),
  ]},
  archive:{name:"Архив хроник",nodes:[
    tower("chat-summary","archive","Архив сводок","Сводки","Хранит раздельные сводки выбранных чатов.",{size:3,width:150,state:"Работа"}),
    tower("chat-catalog","feed","Каталог чатов","Каталог","Показывает чаты, доступные для явного выбора."),
    tower("chat-history","drafts","Проверка истории","История","Читает историю выбранного чата с отдельным курсором.",{ranks:["II · сводка истории"]}),
  ], contracts:[
    route("chat-catalog","chat-summary","chat-catalog","GET /api/chats/catalog",{active:true}),
    route("chat-history","chat-summary","chat-history","GET /api/chats/history/{chat_id}",{fault:true}),
  ]},
  models:{name:"Кузница моделей",nodes:[
    tower("model-router","models","Маршрутизатор моделей","Маршрутизатор","Выбирает локальную модель по приложению, шагу и уровню.",{size:3,width:150,state:"Работа"}),
    tower("model-config","archive","Каталог моделей","Каталог","Хранит настройки выбора модели."),
    tower("model-local","drafts","Локальный вывод","Вывод","Ограниченный loopback-вызов модели.",{ranks:["II · редакционный анализ"]}),
    tower("model-decision","feed","Правило решения","Решение","Проверяет решение о важности сообщения."),
  ], contracts:[
    route("model-settings","model-router","model-config","GET /api/models",{active:true}),
    route("model-inference","model-router","model-local","Локальный контракт вывода",{active:true,fault:true}),
    route("model-gate","model-router","model-decision","Правило оценки · локальный вызов"),
  ]},
  drafts:{name:"Врата черновиков",nodes:[
    tower("draft-queue","drafts","Очередь задач","Очередь","Регистрирует только разрешённые задачи владельца.",{size:3,width:146}),
    tower("draft-runner","models","Исполнитель черновика","Исполнитель","Готовит отдельную рабочую копию для задачи.",{ranks:["III · разработка"]}),
    tower("draft-log","archive","Журнал задач","Журнал","Хранит статусы и сообщения изолированного прогона."),
  ], contracts:[
    route("draft-run","draft-queue","draft-runner","POST /api/devils/tasks",{active:true,fault:true}),
    route("draft-read","draft-queue","draft-log","GET /api/devils/tasks/{id}"),
  ]},
  telegram:{name:"Дозор Telegram",nodes:[
    tower("news-collections","telegram","Коллекции Telegram","Коллекции","Координирует сбор по коллекциям.",{size:3,width:138,state:"Работа"}),
    tower("news-catalog","archive","Каталог источников","Источники","Показывает каналы и папки для явного выбора оператором."),
    tower("collector","drafts","Сбор коллекции","Сборщик","Собирает публикации для выбранной коллекции.",{sector:"collector",size:3,width:128,glyph:"▦"}),
  ], contracts:[
    route("news-catalog","news-collections","news-catalog","GET /api/news/catalog",{active:true}),
    route("news-collect","news-collections","collector","Сбор коллекции · локальная задача",{active:true,fault:true}),
  ]},
  collector:{name:"Сбор коллекции",nodes:[
    tower("collector-worker","drafts","Рабочий сборщик","Сборщик","Ведёт работу по одному разрешённому набору источников.",{size:3,width:146}),
    tower("collector-cursor","archive","Хранилище курсоров","Курсоры","Хранит независимые курсоры нового и исторического сбора."),
    tower("collector-posts","feed","Очередь публикаций","Публикации","Передаёт сохранённые публикации на редакционную обработку."),
  ], contracts:[
    route("collector-checkpoint","collector-worker","collector-cursor","Чтение и запись курсоров · локальный контракт",{active:true,fault:true}),
    route("collector-posts","collector-worker","collector-posts","Передача сохранённых публикаций · локальный контракт",{active:true}),
  ]},
  feed:{name:"Хранилище ленты",nodes:[
    tower("feed-store","feed","Лента публикаций","Лента","Отдаёт подборку подготовленных публикаций.",{size:3,width:145}),
    tower("feed-editorial","drafts","Редакторский проход","Редактор","Применяет настройки рейтинга и предпочтений.",{ranks:["II · редактура"]}),
    tower("feed-feedback","archive","Оценки владельца","Оценки","Хранит обратимые оценки публикаций."),
  ], contracts:[
    route("feed-archive","feed-store","feed-editorial","GET /api/feed",{active:true,fault:true}),
    route("feed-score","feed-store","feed-feedback","POST /api/story/{story_id}/feedback"),
  ]},
};
const positions = {
  city:[[0,0],[-1,8],[8,-1],[-8,4],[4,-8],[6,7],[-2,-15]],
  district:[[0,0],[-6,2],[5,-5],[4,7]],
};
const assets = {};
const cityLimits = {left:-576,top:-348,width:1152,height:768};
let limits = cityLimits;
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
const trail = ["city"];
let terrain;
const currentSector = () => trail.at(-1);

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
function walkable(tile) { return terrain.walkable(tile) }
function expandedPositions(count,scale) {
  return [[0,0], ...Array.from({length:count-1},(_,i) => {
    const angle=(i/(count-1)-.25)*2*Math.PI;
    return cells(318*scale*Math.cos(angle),163*scale*Math.sin(angle)).map(Math.round);
  })];
}
function positionedNodes(sector) {
  const defs = sectors[sector].nodes;
  const authored = positions[sector === "city" ? "city" : "district"];
  const anchors = defs.length <= authored.length ? authored : expandedPositions(defs.length,limits.width/cityLimits.width);
  const count = defs.filter((item) => !item.portal).length - 1;
  const shift = Math.floor(random(sector.length,9,47)*count);
  const ordinary = anchors.slice(1,1+count);
  let index=0;
  return defs.map((spec, i) => ({...spec,
    target:!i ? anchors[0] : spec.portal ? anchors[count+1] : ordinary[(index++ + shift)%count],
  }));
}
function putBuildings(catalog) {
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
          const clear = Math.abs(sx-x) > (spec.width+n.width)*.41 || Math.abs(sy-y) > (spec.portal?154:85);
          return separated && clear;
        });
        if (valid && spaced) {
          const score = dist + Math.hypot(u,v)*.035 + random(u,v,37)*(spec.id==="hermes" ? 0 : 1.8);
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
function makeWires(contracts) {
  const touchpoints = new Map();
  const used = new Map();
  const occupied = ([u,v]) => nodes.some((n) =>
    Math.abs(n.u-u) <= n.size/2 && Math.abs(n.v-v) <= n.size/2);
  const links = [];
  for (const contract of contracts) {
    const source = nodes.find((n) => n.id === contract.from);
    const destination = nodes.find((n) => n.id === contract.to);
    if (!source || !destination) continue;
    const options = ports(source).flatMap((start) => ports(destination).map((end) => ({
      start,end,distance:Math.hypot(start[0]-end[0],start[1]-end[1]) +
        ((touchpoints.get(block(start)) || 0)+(touchpoints.get(block(end)) || 0))*5,
    }))).filter(({start,end}) => walkable(start) && walkable(end) && !occupied(start) && !occupied(end));
    options.sort((a,b) => a.distance-b.distance);
    let path = [];
    for (const {start,end} of options) {
      path = cutRoad(start,end,occupied,used);
      if (path.length) break;
    }
    if (!path.length) continue;
    for (const point of [path[0],path.at(-1)]) touchpoints.set(block(point),(touchpoints.get(block(point)) || 0)+1);
    path.forEach((point) => used.set(block(point),(used.get(block(point)) || 0)+1));
    const base = path.map(iso);
    for (const response of contract.broken ? [false] : [false,true]) {
      const offset = (response ? 3.8 : -3.8);
      const points = base.map(([x,y]) => [x,y + offset]);
      const from = response ? destination : source;
      const to = response ? source : destination;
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
const worlds = new Map();
function world(focusId) {
  const sector = currentSector();
  if (!worlds.has(sector)) {
    const scale=Math.max(1,sectors[sector].nodes.length/10);
    limits=Object.fromEntries(Object.entries(cityLimits).map(([key,value]) => [key,Math.round(value*scale)]));
    const targets = positionedNodes(sector);
    terrain = createDistrictTerrain({seed,sector,limits,assets,iso,targets});
    nodes = putBuildings(targets);
    wires = makeWires(sectors[sector].contracts);
    masonry = scatter();
    worlds.set(sector,{terrain,nodes,wires,masonry,limits});
  }
  const viewState=worlds.get(sector);
  worlds.delete(sector);
  worlds.set(sector,viewState);
  if (worlds.size>8) worlds.delete(worlds.keys().next().value);
  ({terrain,nodes,wires,masonry,limits} = viewState);
  selected = nodes.find((node) => node.id === focusId)?.id ?? sectors[sector].nodes[0].id;
  selectedEdge = hovered = "";
  visibleLinks = "all";
  $("hover").hidden = true;
  center();
  markers();
  breadcrumb();
  scenario(mode);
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
  return visibleLinks === "all" || wire.from.id === visibleLinks || wire.to.id === visibleLinks;
}
function wireStatus(wire) {
  if (wire.broken || mode === "fault" && wire.fault) return "Ошибка";
  if (mode !== "transfer" || !wire.active || performance.now()-started > 9400) return "Ожидание";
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
  ctx.globalAlpha = focus ? 1 : status === "Ожидание" ? (wire.external ? .72 : .5) : .94;
  if (status === "Ошибка") ctx.setLineDash([6,5]);
  stroke(path,color,focus?2.7:1.55);
  ctx.setLineDash([]);
  const tip = travel(path,.82);
  const behind = travel(path,.77);
  const length = Math.hypot(tip[0]-behind[0],tip[1]-behind[1]) || 1;
  const dx = (tip[0]-behind[0])/length;
  const dy = (tip[1]-behind[1])/length;
  stroke([[tip[0]-5*dx+3*dy,tip[1]-5*dy-3*dx],tip,[tip[0]-5*dx-3*dy,tip[1]-5*dy+3*dx]],color,1.3);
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
function paintPortal(x,y) {
  ctx.save();
  ctx.translate(Math.round(x),Math.round(y));
  diamond([[-52,-3],[0,-25],[52,-3],[0,20]],"#18253c","#4d79a5");
  diamond([[-42,-5],[0,-22],[42,-5],[0,13]],"#202137","#274f71");
  diamond([[-40,-10],[-35,-66],[-17,-86],[16,-86],[36,-66],[42,-10],[24,-3],[-25,-3]],"#292736","#415e7e");
  diamond([[-29,-15],[-25,-61],[-13,-74],[11,-74],[25,-61],[29,-15],[0,-7]],"#122745","#79ace9");
  diamond([[-24,-18],[-18,-57],[-9,-68],[9,-68],[19,-57],[23,-18],[0,-11]],"#1b4572","#3c7db4");
  for (let i=0;i<42;i++) {
    const px=Math.round(random(i,31,42)*40-20);
    const py=Math.round(random(i,32,42)*44-58);
    ctx.fillStyle=i%6===0?"#a1ceff":i%2===0?"#65a5d9":"#3b70a8";
    ctx.fillRect(px,py,i%6===0?3:2,2);
  }
  for (const x of [-32,32]) {
    ctx.fillStyle="#141929";ctx.fillRect(x-4,-67,8,56);
    ctx.fillStyle="#4b71a3";ctx.fillRect(x-3,-60,2,45);
    ctx.fillStyle="#95c8ff";ctx.fillRect(x-3,-47,6,2);
    ctx.fillRect(x-1,-50,2,8);
  }
  ctx.restore();
}
function paintNode(node) {
  const [x,y] = iso([node.u,node.v]);
  const outline = shape(node.u,node.v,node.size);
  diamond(outline,"#170e1396",node.id===selected?"#f2c371":"#795843");
  if (node.portal) paintPortal(x,y);
  else {
    const image = assets[node.asset];
    const width = node.width;
    const height = width * image.height / image.width;
    ctx.drawImage(image,Math.round(x-width/2),Math.round(y-height+node.size*3.4),width,height);
  }
  if (node.id === selected) {
    const [,right,bottom,left] = outline;
    stroke([right,bottom,left],"#f2c371",1.5);
  }
  const status = node.portal ? "#8fc5ff" : node.state !== "Работа" ? "#8c796d" : "#e9c37a";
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
  ctx.drawImage(terrain.image,limits.left,limits.top,limits.width,limits.height);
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
  if (!frame && terrain && nodes.length) frame=requestAnimationFrame(render);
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
  const fitWidth=view.width<600?(currentSector()==="city"?810:720):1120;
  view.scale=Math.min(view.width/fitWidth,view.height/730)*camera.zoom*cityLimits.width/limits.width;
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
    if (node.sector) control.dataset.district=node.sector;
    if (node.portal) control.dataset.portal="internet";
    control.style.setProperty("--light",node.tone);
    const label=document.createElement("span"); label.textContent=node.short;
    control.append(label);
    control.addEventListener("click",() => select(node.id));
    return control;
  }));
}
function breadcrumb() {
  const sector = currentSector();
  const location = $("district-path");
  $("map-title").textContent=sectors[sector].name;
  $("district-up").hidden=trail.length === 1;
  map.dataset.sector=sector;
  map.dataset.seed=seed;
  if ($("active-seed")) $("active-seed").textContent=String(seed);
  location.replaceChildren(...trail.map((id,index) => {
    if (index===trail.length-1) {
      const current=document.createElement("span");
      current.textContent=id==="city"?"Цитадель":sectors[id].name;
      current.setAttribute("aria-current","location");
      return current;
    }
    const ancestor=document.createElement("button");
    ancestor.type="button";
    ancestor.textContent=id==="city"?"Цитадель":sectors[id].name;
    ancestor.addEventListener("click",() => ascend(index));
    return ancestor;
  }));
}
function openSector() {
  const entry=nodes.find((item) => item.id===selected && item.sector);
  if (!entry || !sectors[entry.sector] || trail.includes(entry.sector)) return;
  trail.push(entry.sector);
  world();
  details(false);
  map.focus();
}
function ascend(index) {
  if (index<0 || index>=trail.length-1) return;
  const child=trail[index+1];
  trail.splice(index+1);
  world(child);
  details(false);
  $("mark-"+selected)?.focus();
}
function positionMarkers() {
  for (const node of nodes) {
    const [x,y] = iso([node.u,node.v]);
    const [sx,sy] = screen(x,y+(node.size===4?33:26));
    const mark = $("mark-"+node.id);
    mark.hidden=sx<21||sx>view.width-21||sy<75||sy>view.height-23;
    const inset=node.portal?mark.offsetWidth/2+5:0;
    mark.style.left=Math.round(Math.max(inset,Math.min(view.width-inset,sx)))+"px";
    mark.style.top=Math.round(sy)+"px";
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
  const enter=$("enter-district");
  enter.hidden=true;
  const wire=wires.find((entry) => entry.key===selectedEdge);
  if (wire) {
    $("sigil").textContent=wire.response?"◂":"▸";$("kind").textContent=wire.type.toUpperCase();
    $("name").textContent=wire.from.short+" → "+wire.to.short;$("status").textContent=wireStatus(wire);
    addLine(panel,wire.endpoint);
    addLine(panel,wire.key+" · "+wireStatus(wire)+" · демонстрационный обмен",true);
    if (wire.external) addLine(panel,"Внешний канал · "+(wire.response ? wire.to.name : wire.from.name),true);
    return;
  }
  const node=nodes.find((entry) => entry.id===selected) || nodes[0];
  if (!node) return;
  const kind=node.portal?"ПОРТАЛ":node.sector?"РАЙОН":node.id==="hermes"?"ЯДРО АГЕНТА":"ПРОЦЕСС";
  $("sigil").textContent=node.glyph;$("kind").textContent=kind;
  $("name").textContent=node.name;$("status").textContent=node.state;
  enter.hidden=!node.sector;
  if (node.sector) enter.setAttribute("aria-label","Открыть район «"+node.name+"»");
  addLine(panel,node.description);
  if (node.ranks.length) addLine(panel,"Экземпляры LLM: "+node.ranks.join(" · "),true);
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
  if (!nodes.some((node) => node.id===id)) return;
  selected=id;selectedEdge="";
  if (visibleLinks !== "all") visibleLinks=id;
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
  const scale=cityLimits.width/limits.width;
  const cellsInView=nodes.map((node) => [node.id,iso([node.u,node.v])]);
  const ground=nodes.map((node) => iso([node.u,node.v])[1]);
  const top=Math.min(-135/scale,...ground);
  const bottom=Math.max(143/scale,...ground);
  const graphPositions=Object.fromEntries(cellsInView.map(([id,[x,y]]) => [id,[150+x*.335*scale,23+153*(y-top)/(bottom-top)]]));
  $("graph-title").textContent="Связи · "+sectors[currentSector()].name;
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
    if (node.portal) button.dataset.portal="internet";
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
  const fallback=wires.find((wire) => wire.fault && !wire.response);
  $("traffic").value={transfer:"Запрос и обратный сигнал",idle:"Линии без трафика",
    fault:fallback?"Сбой: "+fallback.from.short+" → "+fallback.to.short:"Сбой связи"}[mode];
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
  else if (event.key==="Backspace" && trail.length>1) ascend(trail.length-2);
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
function applySeed(next) {
  if (!Number.isInteger(next) || next<0 || next>2147483647) return;
  if (next!==seed) {
    seed=next;
    worlds.clear();
    world(selected);
  }
  $("seed").value=seed;
  menu(false);
}
$("seed-form").addEventListener("submit",(event) => {
  event.preventDefault();
  applySeed($("seed").valueAsNumber);
});
for (const button of document.querySelectorAll("[data-seed]")) {
  button.addEventListener("click",() => applySeed(Number(button.dataset.seed)));
}
$("reroll-seed").addEventListener("click",() => {
  const next=crypto.getRandomValues(new Uint32Array(1))[0] & 2147483647;
  applySeed(next === seed ? (seed + 1) & 2147483647 : next);
});
$("district-up").addEventListener("click",() => ascend(trail.length-2));
$("enter-district").addEventListener("click",openSector);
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
  resize();
  world();
}).catch((error) => {
  console.error(error);
  $("traffic").value="Не удалось загрузить карту цитадели";
});
