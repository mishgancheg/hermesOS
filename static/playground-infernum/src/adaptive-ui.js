(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const canvas = $("scene");
  const ctx = canvas.getContext("2d");
  const map = $("map");
  const session = new AdaptiveSession(ADAPTIVE_ALGORITHM);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const title = {
    A: "Функциональные районы",
    B: "Компактная застройка",
    C: "Органический рост",
  }[ADAPTIVE_ALGORITHM];
  const metricNames = {
    occ:"Окклюзии", cross:"Пересечения", overlap:"Наложения маршрутов", crowd:"Тесные участки",
    detour:"Избыточные обходы", space:"Пространственные дефекты",
  };
  const view = {width:0, height:0, dpr:1, x:0, y:0, zoom:1};
  const pictures = {};
  const terrainLayers = new WeakMap();
  const routeGeometry = new WeakMap();
  const pointers = new Map();
  const controls = [...document.querySelectorAll("[data-activity]")];
  const params = new URLSearchParams(location.search);
  const format = new Intl.NumberFormat("ru", {maximumFractionDigits:2});
  const statistics = value => value == null || !Number.isFinite(value) ? "—" : format.format(value);
  const topology = () => session.state.topologySnapshot;
  const edgeData = id => topology()?.edges.find(edge => edge.id === id);
  const service = id => topology()?.services.find(item => item.id === id);
  let visible;
  let displayAfter = true;
  let selected = "hermes";
  let selectedRoute = "";
  let layoutHistory;
  let scope = "";
  let lastMode;
  let movement = 0;
  let frame = 0;
  let messageTimer;
  let menuTrigger;
  let pressedAt;
  let swiped;
  let markerView;

  function node(tag, value) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    return element;
  }
  function showMessage(message) {
    $("message").textContent = message || "";
    clearTimeout(messageTimer);
    if (message) messageTimer = setTimeout(() => { $("message").textContent = ""; }, 6500);
  }
  async function perform(action) {
    try { await action(); }
    catch (error) { showMessage(error.message || "Операция завершилась ошибкой."); }
  }
  function send(text, collapsed = false) {
    $("details").append(node(collapsed ? "small" : "p", text));
  }
  function mode() {
    const current = session.state.runtimeState;
    return typeof current === "string" ? current : current?.mode || current?.activity || "transfer";
  }
  function transform(target, points) {
    target.beginPath();
    points.forEach(([x,y], index) => {
      if (index) target.lineTo(x,y);
      else target.moveTo(x,y);
    });
  }
  function shape(x,y,halfWidth,halfHeight=halfWidth) {
    return [[x-halfWidth,y-halfHeight],[x+halfWidth,y-halfHeight],
      [x+halfWidth,y+halfHeight],[x-halfWidth,y+halfHeight]].map(AdaptiveEngine.project);
  }
  function tileHash(x,y,salt) {
    let value = Math.imul(x + 97, 0x9e3779b1) ^ Math.imul(y - 71, 0x85ebca77) ^ salt;
    value ^= value >>> 16;
    return Math.imul(value, 0x7feb352d) >>> 0;
  }

  function stoneMaterial(paint) {
    if (!pictures.terrain?.naturalWidth) return null;
    const surface=document.createElement("canvas");
    surface.width=192;
    surface.height=132;
    const texture=surface.getContext("2d");
    const atlas=pictures.terrain;
    texture.drawImage(atlas,294,146,192,132,0,0,192,132);
    const pattern=paint.createPattern(surface,"repeat");
    pattern.setTransform(new DOMMatrix().scale(.82));
    return pattern;
  }
  function boundaryFog(chunks,chunkSize,x,y) {
    if (!chunks.size) return 0;
    const ox=Math.floor(x/chunkSize);
    const oy=Math.floor(y/chunkSize);
    const u=x-ox*chunkSize;
    const v=y-oy*chunkSize;
    const margin=Math.min(
      chunks.has([ox-1,oy].join(",")) ? 3 : u,
      chunks.has([ox+1,oy].join(",")) ? 3 : chunkSize-1-u,
      chunks.has([ox,oy-1].join(",")) ? 3 : v,
      chunks.has([ox,oy+1].join(",")) ? 3 : chunkSize-1-v,
    );
    return Math.max(0,.84-margin*.31);
  }
  function drawLava(paint,rows,mask) {
    if (rows.size<2) return;
    const entries=[...rows.entries()].sort(([a],[b])=>a-b);
    const points=entries.map(([y,columns])=>AdaptiveEngine.project([
      columns.reduce((a,b)=>a+b,0)/columns.length,y,
    ]));
    paint.save();
    paint.clip(mask);
    paint.lineJoin="round";
    paint.lineCap="round";
    for (const [width,color] of [[45,"#67201c"],[27,"#8d241f"],[16,"#ca3524"],[6,"#ef6140"]]) {
      paint.beginPath();
      paint.moveTo(...points[0]);
      for (let i=1;i<points.length;i++) {
        const [x,y]=points[i-1];
        const [nx,ny]=points[i];
        paint.quadraticCurveTo(x,y,(x+nx)/2,(y+ny)/2);
      }
      paint.lineWidth=width;
      paint.strokeStyle=color;
      paint.stroke();
    }
    paint.fillStyle="#fdb267a0";
    points.forEach(([x,y],i)=>{
      if (i%2===0) paint.fillRect(x-2,y-2,7+i%4,2);
    });
    paint.restore();
  }

  function terrainLayer(world) {
    const cached = terrainLayers.get(world);
    if (cached) return cached;
    const {minX,maxX,minY,maxY} = world.extent;
    const corners = [[minX,minY],[maxX,minY],[minX,maxY],[maxX,maxY]].map(AdaptiveEngine.project);
    const left = Math.min(...corners.map(([x]) => x)) - 40;
    const top = Math.min(...corners.map(([,y]) => y)) - 25;
    const width = Math.max(...corners.map(([x]) => x)) - left + 40;
    const height = Math.max(...corners.map(([,y]) => y)) - top + 50;
    const scale = Math.min(1, 2600 / Math.max(width,height));
    const ground = document.createElement("canvas");
    ground.width = Math.ceil(width * scale);
    ground.height = Math.ceil(height * scale);
    const paint = ground.getContext("2d");
    paint.setTransform(scale,0,0,scale,-left*scale,-top*scale);
    paint.imageSmoothingEnabled = false;
    const chunks = new Set((world.exploredChunks || []).map(([x,y]) => x+","+y));
    const chunkSize = world.chunkSize || 16;
    const seed = world.seed || 120;
    const material=stoneMaterial(paint);
    const lavaRows=new Map();
    const lavaMask=new Path2D();
    const tiles = [];
    for (let y=minY; y<=maxY; y++) {
      for (let x=minX; x<=maxX; x++) {
        if (chunks.size && !chunks.has(Math.floor(x/chunkSize)+","+Math.floor(y/chunkSize))) continue;
        const info = AdaptiveEngine.tile(world,x,y);
        if (!info || ["void","fog","unexplored"].includes(info.kind)) continue;
        tiles.push({x,y,info,bits:tileHash(x,y,seed)});
      }
    }
    tiles.sort((a,b) => a.x+a.y-b.x-b.y);
    for (const {x,y,info,bits} of tiles) {
      const [px,py] = AdaptiveEngine.project([x,y]);
      const outline = shape(x,y,.516);
      transform(paint,outline);
      paint.closePath();
      const elevation=Number(info.elevation || 0);
      const stone = 25 + Math.floor((bits % 10)*.4) + Math.round(14*elevation);
      const isLava = info.kind === "lava";
      if (isLava) {
        paint.fillStyle = "#512024";
        const row=lavaRows.get(y) || [];
        row.push(x);
        lavaRows.set(y,row);
        lavaMask.moveTo(...outline[0]);
        outline.slice(1).forEach(point=>lavaMask.lineTo(...point));
        lavaMask.closePath();
      } else if (info.kind === "bridge") {
        paint.fillStyle = "#50413b";
      } else {
        paint.fillStyle = `rgb(${stone+6},${stone},${stone+3})`;
      }
      paint.fill();
      paint.save();
      paint.clip();
      if (!isLava) {
        if (material) {
          paint.globalAlpha=info.kind==="bridge" ? .43 : .65 + elevation*.17;
          paint.fillStyle=material;
          paint.fillRect(px-26,py-15,52,30);
          paint.globalAlpha=1;
        }
        for (let i=0;i<7;i++) {
          const dx = ((bits >>> (i*3%24)) + i*11) % 46 - 23;
          const dy = ((bits >>> (i*2)) + i*7) % 21 - 10;
          paint.fillStyle = i%2 ? "#d2ab9326" : "#07040a53";
          paint.fillRect(px+dx,py+dy,2+(bits+i)%5,1+(i%3===0));
        }
      }
      paint.restore();
      if (info.kind === "rock") {
        const tip=5+bits%12;
        const breadth=8+bits%7;
        transform(paint,[[px-breadth,py+4],[px-6,py-tip],[px+5,py-tip-1],[px+breadth,py+2],[px+6,py+6]]);
        paint.fillStyle = "#3e3237";
        paint.fill();
        transform(paint,[[px-breadth,py+4],[px-6,py-tip],[px+5,py-tip-1],[px-2,py+2]]);
        paint.fillStyle = "#665152";
        paint.fill();
      }
    }
    drawLava(paint,lavaRows,lavaMask);
    for (const {x,y,bits} of tiles) {
      const opacity=boundaryFog(chunks,chunkSize,x,y);
      if (!opacity) continue;
      transform(paint,shape(x,y,.518));
      paint.globalAlpha=Math.min(.99,opacity+(bits%13)*.011);
      paint.fillStyle="#09070a";
      paint.fill();
    }
    paint.globalAlpha=1;
    const layer = {ground,left,top,width,height};
    terrainLayers.set(world,layer);
    return layer;
  }

  function routePoints(route) {
    return route.visualPoints?.length ? route.visualPoints : route.points.map(AdaptiveEngine.project);
  }
  function geometry(route) {
    let data=routeGeometry.get(route);
    if (data) return data;
    const points=routePoints(route);
    const segments=points.slice(1).map(([x,y],i)=>Math.hypot(x-points[i][0],y-points[i][1]));
    data={points,segments,length:segments.reduce((total,len)=>total+len,0)};
    routeGeometry.set(route,data);
    return data;
  }
  function activity(route) {
    const runtime = session.state.runtimeState;
    if (mode() === "idle") return "idle";
    if (mode() === "fault") {
      const faultId = topology()?.edges.find(edge => edge.fault)?.id || topology()?.edges[0]?.id;
      if (route.id === faultId) return "fault";
    }
    return mode()==="transfer" || mode()==="fault" ? "transfer" : runtime?.edges?.[route.id]?.status || "idle";
  }
  function progressPoint({points,segments,length},progress) {
    let distance=length*progress;
    for (let i=0;i<segments.length;i++) {
      if (distance>segments[i] && i<segments.length-1) {
        distance-=segments[i];
        continue;
      }
      const [x,y] = points[i];
      const [tx,ty] = points[i+1];
      const k = segments[i] ? Math.min(1,distance/segments[i]) : 0;
      return {x:x+(tx-x)*k,y:y+(ty-y)*k,angle:Math.atan2(ty-y,tx-x)};
    }
    return null;
  }
  function relevant(route) {
    return !scope || route.from===scope || route.to===scope || route.id===selectedRoute;
  }
  function paintWire(route,time) {
    if (!relevant(route)) return;
    const data=geometry(route);
    const {points}=data;
    if (points.length<2) return;
    const state = activity(route);
    const response = (route.type || edgeData(route.id)?.type)==="response";
    const fault = state==="fault" || state==="error";
    const idle = state==="idle" || state==="waiting";
    const color = fault ? "#de7d69" : response ? (idle ? "#5886a5" : "#79bee8")
      : (idle ? "#a77a44" : "#efbf66");
    ctx.save();
    transform(ctx,points);
    ctx.lineJoin="round";
    ctx.lineCap="round";
    ctx.lineWidth=route.id===selectedRoute ? 5.2 : 3.8;
    ctx.strokeStyle="#10090e";
    ctx.stroke();
    ctx.strokeStyle=color;
    ctx.lineWidth=route.id===selectedRoute ? 2.8 : 1.65;
    if (fault) ctx.setLineDash([5,4]);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [x,y] of route.bridges || []) {
      ctx.fillStyle="#221916";
      ctx.fillRect(x-2,y-2,4,4);
      ctx.strokeStyle=color;
      ctx.lineWidth=1;
      ctx.strokeRect(x-2,y-2,4,4);
    }
    const index = tileHash(route.id.length,route.from?.length || 0,route.id.codePointAt(0));
    const step = reduced.matches || fault || idle ? .63 : (time/3200+index%100/100)%1;
    const signal = progressPoint(data,step);
    if (signal && !idle) {
      ctx.translate(signal.x,signal.y);
      ctx.rotate(signal.angle);
      ctx.fillStyle = color;
      transform(ctx,[[5,0],[-3,-2.8],[-1,0],[-3,2.8]]);
      ctx.fill();
    }
    ctx.restore();
  }

  function paintPortal(x,y,width) {
    const s = width/100;
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(s,s);
    const wall=[
      [[-52,-3],[0,-25],[52,-3],[0,20]],"#18253c","#4d79a5",
      [[-40,-10],[-35,-66],[-17,-86],[16,-86],[36,-66],[42,-10],[24,-3],[-25,-3]],"#292736","#415e7e",
      [[-29,-15],[-25,-61],[-13,-74],[11,-74],[25,-61],[29,-15],[0,-7]],"#122745","#79ace9",
      [[-24,-18],[-18,-57],[-9,-68],[9,-68],[19,-57],[23,-18],[0,-11]],"#1b4572","#3c7db4",
    ];
    for (let i=0;i<wall.length;i+=3) {
      transform(ctx,wall[i]);
      ctx.closePath();
      ctx.fillStyle=wall[i+1];
      ctx.strokeStyle=wall[i+2];
      ctx.lineWidth=1.6;
      ctx.fill();
      ctx.stroke();
    }
    for (let i=0;i<29;i++) {
      const offset=tileHash(i,4,12)%36-18;
      ctx.fillStyle=i%6===0?"#a1ceff":i%2===0?"#65a5d9":"#3b70a8";
      ctx.fillRect(offset,-14-tileHash(i,5,12)%45,i%6===0?3:2,2);
    }
    for (const p of [-32,32]) {
      ctx.fillStyle="#141929";ctx.fillRect(p-4,-67,8,56);
      ctx.fillStyle="#4b71a3";ctx.fillRect(p-3,-60,2,45);
      ctx.fillStyle="#95c8ff";ctx.fillRect(p-3,-47,6,2);
    }
    ctx.restore();
  }
  function unitDots(x,y,units) {
    for (let i=0;i<Math.min(3, units?.length || 0);i++) {
      const shift=9+i*7;
      ctx.fillStyle="#08060a";
      ctx.fillRect(x+shift-1,y+3,6,9);
      ctx.fillStyle=i===0?"#c09a5e":"#a57154";
      ctx.fillRect(x+shift,y+4,3,2);
      ctx.fillRect(x+shift-1,y+7,5,4);
    }
  }
  function paintBuilding(b) {
    const data = service(b.id);
    const [x,y] = AdaptiveEngine.project([b.x,b.y]);
    const [footWidth,footHeight]=b.footprint || [b.size,b.size];
    const cap = shape(b.x,b.y,footWidth/2,footHeight/2);
    transform(ctx,cap);
    ctx.closePath();
    ctx.fillStyle="#100b11bd";
    ctx.fill();
    ctx.lineWidth=selected===b.id ? 2.3 : 1.3;
    ctx.strokeStyle=selected===b.id ? "#e9ab5d" : "#92714f";
    ctx.stroke();
    const base=y+b.size*3.4;
    const image=pictures[data?.asset];
    const width=b.width || data?.width || 100;
    if (image?.naturalWidth) {
      const height=b.height || data?.height || width*image.naturalHeight/image.naturalWidth;
      ctx.drawImage(image,Math.round(x-width/2),Math.round(base-height),Math.round(width),Math.round(height));
    } else if (b.id==="internet") {
      paintPortal(x,base,width);
    }
    unitDots(x,y+(b.size*10),data?.units);
  }

  function screen(x,y) { return [view.x+x*view.zoom,view.y+y*view.zoom]; }
  function worldPoint(x,y) {
    const bounds=map.getBoundingClientRect();
    return [(x-bounds.x-view.x)/view.zoom,(y-bounds.y-view.y)/view.zoom];
  }
  function markerPositions() {
    const signature=[view.x,view.y,view.zoom,view.width,view.height,selected].join(":");
    if (markerView===signature) return;
    markerView=signature;
    for (const b of visible?.layoutState?.buildings || []) {
      const marker=$("mark-"+b.id);
      const [x,y]=AdaptiveEngine.project([b.x,b.y]);
      const [sx,sy]=screen(x,y+b.size*10+12);
      marker.hidden=sx<24 || sx>view.width-24 || sy<85 || sy>view.height-26;
      marker.style.left=Math.round(sx)+"px";
      marker.style.top=Math.round(sy)+"px";
      marker.setAttribute("aria-pressed",String(selected===b.id));
    }
  }
  function draw(time=0) {
    frame=0;
    ctx.setTransform(view.dpr,0,0,view.dpr,0,0);
    ctx.fillStyle="#09070a";
    ctx.fillRect(0,0,view.width,view.height);
    if (!visible?.layoutState) return;
    ctx.translate(view.x,view.y);
    ctx.scale(view.zoom,view.zoom);
    ctx.imageSmoothingEnabled=false;
    const layer=terrainLayer(visible.worldState);
    ctx.drawImage(layer.ground,layer.left,layer.top,layer.width,layer.height);
    for (const route of visible.layoutState.routes) paintWire(route,time);
    const buildings=[...visible.layoutState.buildings].sort((a,b) => a.x+a.y-b.x-b.y);
    for (const b of buildings) paintBuilding(b);
    markerPositions();
    if (!reduced.matches && mode()!=="idle") frame=requestAnimationFrame(draw);
  }
  function drawSoon() {
    if (!frame) frame=requestAnimationFrame(draw);
  }
  function center() {
    const {draft,layoutState}=session.state;
    const buildings=draft ? [...layoutState.buildings,...draft.layoutState.buildings] : visible?.layoutState?.buildings || [];
    if (!buildings.length) return;
    const points=buildings.map(b => AdaptiveEngine.project([b.x,b.y]));
    const left=Math.min(...points.map(([x])=>x))-83;
    const right=Math.max(...points.map(([x])=>x))+83;
    const top=Math.min(...points.map(([,y])=>y))-128;
    const bottom=Math.max(...points.map(([,y])=>y))+40;
    const header= view.width<610 ? (draft ? 147 : 86) : 70;
    const usableY=Math.max(150,view.height-header-(view.width<820 ? 130 : 94));
    view.zoom=Math.min(1.48,(view.width-18)/(right-left),usableY/(bottom-top));
    view.x=view.width/2-(left+right)*view.zoom/2;
    view.y=header+usableY/2-(top+bottom)*view.zoom/2;
    drawSoon();
  }
  function resize() {
    view.width=canvas.clientWidth;
    view.height=canvas.clientHeight;
    view.dpr=Math.min(2,devicePixelRatio || 1);
    canvas.width=Math.round(view.width*view.dpr);
    canvas.height=Math.round(view.height*view.dpr);
    center();
    drawSoon();
  }
  function zoom(factor,x=view.width/2,y=view.height/2) {
    const next=Math.max(.2,Math.min(3.2,view.zoom*factor));
    view.x=x+(view.x-x)*next/view.zoom;
    view.y=y+(view.y-y)*next/view.zoom;
    view.zoom=next;
    drawSoon();
  }
  function pan(x,y) {
    view.x+=x;
    view.y+=y;
    drawSoon();
  }

  function details(expanded) {
    $("handle").setAttribute("aria-expanded",String(expanded));
    $("details").hidden=!expanded;
  }
  function refreshDetails() {
    $("details").replaceChildren();
    const route=selectedRoute ? edgeData(selectedRoute) : null;
    if (route) {
      $("kind").textContent=route.type==="response" ? "ОТВЕТ" : "ЗАПРОС";
      $("name").textContent=(service(route.from)?.short || service(route.from)?.name || route.from)+" → "+
        (service(route.to)?.short || service(route.to)?.name || route.to);
      $("sigil").textContent="➤";
      $("status").textContent = ({fault:"Сбой",idle:"Ожидание",transfer:"Передача"})[activity(route)] || "";
      send(route.endpoint || route.id);
      if (route.weight!==undefined) send("Вес связи "+statistics(route.weight),true);
      return;
    }
    const data=service(selected);
    if (!data) return;
    $("kind").textContent=selected==="hermes" ? "ЯДРО АГЕНТА" : selected==="internet" ? "ВНЕШНЯЯ СЕТЬ" : "СЛУЖБА";
    $("name").textContent=data.name;
    $("sigil").textContent=selected==="hermes" ? "✦" : selected==="internet" ? "✧" : "▣";
    $("status").textContent=session.state.runtimeState?.services?.[data.id]?.status || data.state || "";
    if (data.description) send(data.description);
    if (data.units?.length) {
      const names=data.units.map(unit => typeof unit==="string" ? unit
        : [unit.rank,unit.name || unit.id].filter(Boolean).join(" · "));
      send("Юниты: "+names.join(", "));
    }
    const edges=topology().edges.filter(item=>item.from===data.id || item.to===data.id);
    if (edges.length) {
      const filter=node("button",scope ? "Все связи" : "Связи выбранного сооружения");
      filter.className="carved";
      filter.onclick=() => {
        scope=scope ? "" : data.id;
        filter.textContent=scope ? "Все связи" : "Связи выбранного сооружения";
        drawSoon();
      };
      $("details").append(filter);
      const list=node("details");
      list.className="endpoint-list";
      list.append(node("summary","Ручки и каналы"));
      for (const edge of edges) {
        const link=node("button",edge.endpoint || edge.id);
        link.className="carved";
        link.onclick=()=>inspect(edge.id);
        list.append(link);
      }
      $("details").append(list);
    }
  }
  function select(id) {
    if (!service(id)) return;
    selected=id;
    selectedRoute="";
    if (scope) scope=id;
    refreshDetails();
    details(true);
    drawSoon();
  }
  function inspect(id) {
    if (!edgeData(id)) return;
    selectedRoute=id;
    refreshDetails();
    details(true);
    drawSoon();
  }
  function markers() {
    markerView=null;
    $("markers").replaceChildren(...visible.layoutState.buildings.map(item => {
      const data=service(item.id);
      const marker=node("button");
      marker.type="button";
      marker.className="mark";
      marker.id="mark-"+item.id;
      marker.setAttribute("aria-label",data?.name || item.id);
      marker.style.setProperty("--light",item.id==="internet" ? "#84b8e3" : "#dfb66e");
      const short={hermes:"Hermes",archive:"Архив",models:"Кузница",drafts:"Черновики",
        telegram:"Дозор",feed:"Лента",internet:"Интернет"}[item.id];
      marker.append(node("span",data?.short || short || data?.name || item.id));
      marker.onclick=()=>select(item.id);
      return marker;
    }));
  }
  function hitRoute(point) {
    let best;
    let distance = 9/view.zoom;
    for (const route of visible?.layoutState?.routes || []) {
      if (!relevant(route)) continue;
      const {points}=geometry(route);
      for (let i=1;i<points.length;i++) {
        const [ax,ay]=points[i-1];
        const [bx,by]=points[i];
        const dx=bx-ax;
        const dy=by-ay;
        const ratio=Math.max(0,Math.min(1,((point[0]-ax)*dx+(point[1]-ay)*dy)/(dx*dx+dy*dy || 1)));
        const separation=Math.hypot(point[0]-ax-dx*ratio,point[1]-ay-dy*ratio);
        if (separation>=distance) continue;
        distance=separation;
        best=route.id;
      }
    }
    return best;
  }

  function metricLine(label,value) {
    const row=node("div");
    row.append(node("dt",label),node("dd",value));
    return row;
  }
  function refreshSettings(state) {
    const quality=state.quality;
    $("metrics-q").textContent=statistics(quality?.q);
    $("metrics-d").textContent=statistics(state.disorder?.d);
    $("metrics-proof").textContent=state.disorder?.d==null ? "Оценка готовится"
      : state.disorder.proven ? "Минимум доказан" : "Лучшая найденная оценка";
    $("metrics-seed").textContent=String(state.worldState?.seed ?? "—");
    if (document.activeElement!==$("threshold")) $("threshold").value=state.threshold ?? 5;
    const rows = quality ? [
      ...Object.entries(metricNames).map(([key,label])=>metricLine(label,statistics(quality.counts?.[key]))),
      metricLine("Целевая функция J",statistics(quality.objective?.total ?? quality.objective?.j ?? quality.objective)),
      metricLine("Длина маршрутов",statistics(quality.length)),
      metricLine("Взвешенная длина",statistics(quality.weightedLength)),
      metricLine("Доля застройки",Number.isFinite(quality.density)?statistics(100*quality.density)+" %":"—"),
      metricLine("Доступные участки",statistics(quality.availableParcels)),
      metricLine("Время расчёта",state.timingMs==null?"—":statistics(state.timingMs)+" мс"),
    ] : [];
    if (state.comparison) {
      const {before,after,movement,timingMs}=state.comparison;
      const q = value => statistics(value?.q ?? value?.quality?.q);
      rows.push(metricLine("Q до → после",q(before)+" → "+q(after)),
        metricLine("D до → после",statistics(before?.disorder?.d)+" → "+statistics(after?.disorder?.d)),
        metricLine("Перемещённые здания",statistics(movement?.moved ?? movement?.count)),
        metricLine("Расчёт пересборки",timingMs==null?"—":statistics(timingMs)+" мс"));
    }
    $("metrics-detail").replaceChildren(...rows);
  }
  function showLayout(state) {
    const current=displayAfter && state.draft ? state.draft : state;
    const layout=current.layoutState;
    if (!layout) return;
    map.dataset.layout=current===state ? "current" : "draft";
    map.dataset.seed=String(current.worldState.seed);
    if (visible?.layoutState===layout && visible?.worldState===current.worldState) return;
    const first=!visible || lastMode!==state.mode;
    visible=current;
    if (!layout.buildings.some(item=>item.id===selected)) selected="hermes";
    if (!layout.routes.some(route=>route.id===selectedRoute)) selectedRoute="";
    markers();
    refreshDetails();
    if (first) center();
    drawSoon();
  }
  function render(state) {
    if (!state) return;
    const newDraft=!layoutHistory && state.draft;
    if (newDraft) displayAfter=true;
    layoutHistory=Boolean(state.draft);
    showLayout(state);
    if (newDraft) center();
    lastMode=state.mode;
    map.dataset.algorithm=ADAPTIVE_ALGORITHM;
    map.dataset.mode=state.mode || "";
    map.dataset.revision=String(state.revision ?? "");
    const busy=Boolean(state.busy);
    $("scenario-ordered").disabled=busy || Boolean(state.draft);
    $("scenario-overloaded").disabled=busy || Boolean(state.draft);
    $("scenario-ordered").setAttribute("aria-pressed",String(state.mode==="ordered"));
    $("scenario-overloaded").setAttribute("aria-pressed",String(state.mode==="overloaded"));
    $("offer").hidden=!state.offer || busy || Boolean(state.draft);
    $("layout-preview").hidden=!state.draft || busy;
    const failed=!busy && !state.layoutState && Boolean(state.message);
    $("job").hidden=!busy && !failed;
    $("job-status").textContent=failed ? state.message : ({
      load:"Разворачиваем город…",rebuild:"Проверяем новую раскладку…",growth:"Ищем участок для расширения…",
    })[state.busy] || "Выполняется расчёт…";
    $("cancel-job").hidden=!busy || state.busy==="growth" || (state.busy==="load" && !state.layoutState);
    $("retry-load").hidden=!failed;
    $("undo-layout").disabled=!state.canUndo || busy || Boolean(state.draft);
    $("reset-layout").disabled=busy || Boolean(state.draft);
    $("settings-preview").disabled=busy || Boolean(state.draft) || !state.layoutState;
    $("preview-before").setAttribute("aria-pressed",String(!displayAfter));
    $("preview-after").setAttribute("aria-pressed",String(displayAfter));
    if (state.draft) {
      $("preview-result").textContent=`Q ${statistics(state.quality?.q)} → ${statistics(state.draft.quality?.q)} · `+
        `D ${statistics(state.disorder?.d)} → ${statistics(state.draft.disorder?.d)}`;
    }
    refreshSettings(state);
    controls.forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.activity===mode())));
    $("traffic").textContent=({transfer:"Запрос и ответ",idle:"Ожидание сигнала",fault:"Связь прервана"})[mode()] || "";
    if (state.message && state.message!==messageShown && !failed) showMessage(state.message);
    messageShown=state.message;
    drawSoon();
  }
  let messageShown;
  session.onChange=()=>render(session.state);

  function menu(open) {
    $("menu").hidden=!open;
    $("menu-button").setAttribute("aria-expanded",String(open));
    (open ? $("generation-settings") : $("menu-button")).focus();
  }
  function closeSettings() {
    $("settings").close();
    menuTrigger?.focus();
    menuTrigger=null;
  }
  function preview(source) {
    displayAfter=true;
    return perform(async () => {
      await session.preview(source);
      if (session.state.draft) $("preview-apply").focus();
    });
  }
  function reset(next) {
    requestedMode=next;
    selected="hermes";
    selectedRoute="";
    scope="";
    displayAfter=true;
    details(false);
    return perform(async () => {
      await session.reset(next);
      center();
    });
  }

  $("map-title").textContent=title;
  $("generator-name").textContent=title;
  let requestedMode=["overloaded","degraded"].includes(params.get("mode")) ? "overloaded" : "ordered";
  $("scenario-ordered").onclick=()=> {
    if (session.state.mode!=="ordered" || !session.state.layoutState) void reset("ordered");
  };
  $("scenario-overloaded").onclick=()=> {
    if (session.state.mode!=="overloaded") void reset("overloaded");
  };
  $("menu-button").onclick=()=>menu($("menu").hidden);
  $("generation-settings").onclick=()=>{
    menu(false);
    menuTrigger=$("menu-button");
    $("threshold-status").textContent="";
    refreshSettings(session.state);
    $("settings").showModal();
  };
  $("close-settings").onclick=closeSettings;
  $("settings").addEventListener("close",()=> {
    menuTrigger?.focus();
    menuTrigger=null;
  });
  function saveThreshold() {
    const input=$("threshold");
    if (!input.reportValidity()) return;
    void perform(async () => {
      await session.setThreshold(input.valueAsNumber);
      $("threshold-status").textContent="Порог сохранён.";
    });
  }
  $("save-threshold").onclick=saveThreshold;
  $("threshold").addEventListener("keydown",event=>{
    if (event.key!=="Enter") return;
    event.preventDefault();
    saveThreshold();
  });
  $("settings-preview").onclick=()=>{
    closeSettings();
    void preview("settings");
  };
  $("reset-layout").onclick=()=>{
    menu(false);
    void reset(session.state.mode || "ordered");
  };
  $("undo-layout").onclick=()=>{
    menu(false);
    void perform(()=>session.undo());
  };
  $("offer-preview").onclick=()=>void preview("offer");
  $("offer-rebuild").onclick=()=>void preview("rebuild");
  $("offer-later").onclick=()=>{
    void perform(()=>session.defer());
    $("menu-button").focus();
  };
  $("preview-before").onclick=()=>{
    displayAfter=false;
    render(session.state);
  };
  $("preview-after").onclick=()=>{
    displayAfter=true;
    render(session.state);
  };
  $("preview-apply").onclick=()=>{
    void perform(async ()=>{
      await session.apply();
      $("menu-button").focus();
    });
  };
  const cancel=()=>{
    void perform(async ()=>{
      await session.cancel();
      $("menu-button").focus();
    });
  };
  $("preview-cancel").onclick=cancel;
  $("cancel-job").onclick=cancel;
  $("retry-load").onclick=()=>void reset(requestedMode);
  $("zoom-in").onclick=()=>zoom(1.24);
  $("zoom-out").onclick=()=>zoom(1/1.24);
  $("center").onclick=center;
  for (const button of controls) button.onclick=()=>void perform(()=>session.setActivity(button.dataset.activity));
  $("handle").addEventListener("pointerdown",event=>{
    pressedAt=event.clientY;
    swiped=false;
    $("handle").setPointerCapture(event.pointerId);
  });
  $("handle").addEventListener("pointerup",event=>{
    const delta=event.clientY-pressedAt;
    swiped=Math.abs(delta)>19;
    if (swiped) details(delta<0);
  });
  $("handle").onclick=()=>{
    if (!swiped) details($("details").hidden);
    swiped=false;
  };
  map.addEventListener("pointerdown",event=>{
    if (!pointers.size) movement=0;
    pointers.set(event.pointerId,[event.clientX,event.clientY]);
    map.setPointerCapture(event.pointerId);
  });
  map.addEventListener("pointermove",event=>{
    const previous=pointers.get(event.pointerId);
    if (!previous) return;
    const [x,y]=previous;
    const next=[event.clientX,event.clientY];
    movement+=Math.hypot(next[0]-x,next[1]-y);
    pointers.set(event.pointerId,next);
    if (pointers.size===1) {
      pan(next[0]-x,next[1]-y);
      return;
    }
    const other=[...pointers].find(([id])=>id!==event.pointerId)?.[1];
    const last=Math.hypot(x-other[0],y-other[1]);
    if (last>4) zoom(Math.hypot(next[0]-other[0],next[1]-other[1])/last,
      (next[0]+other[0])/2,(next[1]+other[1])/2);
  });
  map.addEventListener("pointerup",event=>{
    pointers.delete(event.pointerId);
    if (movement>7 || pointers.size || !visible) return;
    const point=worldPoint(event.clientX,event.clientY);
    const [px,py]=point;
    const x=(px/23+py/11.5)/2;
    const y=(py/11.5-px/23)/2;
    const building=visible.layoutState.buildings.find(b=>{
      const [width,height]=b.footprint || [b.size,b.size];
      return Math.abs(x-b.x)<=width/2 && Math.abs(y-b.y)<=height/2;
    });
    if (building) select(building.id);
    else {
      const route=hitRoute(point);
      if (route) inspect(route);
    }
  });
  map.addEventListener("pointercancel",event=>pointers.delete(event.pointerId));
  map.addEventListener("wheel",event=>{
    event.preventDefault();
    zoom(Math.exp(-event.deltaY*.0017),event.clientX,event.clientY);
  },{passive:false});
  map.addEventListener("keydown",event=>{
    const offsets={ArrowLeft:[33,0],ArrowRight:[-33,0],ArrowUp:[0,33],ArrowDown:[0,-33]};
    if (offsets[event.key]) pan(...offsets[event.key]);
    else if (event.key==="+" || event.key==="=") zoom(1.2);
    else if (event.key==="-") zoom(1/1.2);
    else return;
    event.preventDefault();
  });
  window.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || $("settings").open) return;
    if (!$("menu").hidden) menu(false);
    else if (session.state?.draft) cancel();
    else details(false);
  });
  window.addEventListener("message",event=>{
    if (window.parent===window || event.source!==window.parent || !event.data) return;
    const {type,requestId,value}=event.data;
    if (type==="playground.capture" && typeof requestId==="string" && requestId.length<160)
      window.parent.postMessage({type:"playground.capture.result",requestId,dataURL:canvas.toDataURL("image/png")},
        event.origin==="null"?"*":event.origin);
    if (type==="playground.select" && typeof value==="string") select(value);
  });
  window.addEventListener("resize",resize);
  reduced.addEventListener("change",drawSoon);
  resize();
  render(session.state);
  Promise.all(Object.entries(images).map(async ([name,url])=>{
    const sprite=new Image();
    sprite.src=url;
    await sprite.decode();
    pictures[name]=sprite;
  })).then(()=>params.has("mode") ? reset(requestedMode) : perform(()=>session.start()))
    .catch(()=>showMessage("Не удалось открыть оригинальные игровые спрайты."));
})();
