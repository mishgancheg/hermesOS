(() => {
  "use strict";

  const $=id=>document.getElementById(id);
  const params=new URLSearchParams(location.search);
  const raw=params.get("seed");
  const numeric=Number(raw);
  const seed=raw && Number.isSafeInteger(numeric) && numeric>=0 && numeric<=0xffffffff ? numeric : 120;
  const session=new TerrainSession(seed);
  const map=$("map");
  const number=new Intl.NumberFormat("ru",{maximumFractionDigits:2});
  const format=value=>Number.isFinite(value)?number.format(value):"—";
  const assets={};
  const pointers=new Map();
  const labels={steppe:"Инфернальная степь",forest:"Фиолетовый лес",mountain:"Горы"};
  const layerText={
    height:"Светлое — выше, тёмное — ниже. Высота измеряется в пикселях проекции.",
    biome:"Фиолетовый — лес, охра — степь, серо-синий — горы. Цвета смешиваются в переходах.",
    flow:"Яркое русло и стрелки показывают направление лавы. Охра отмечает берег.",
    buildable:"Зелёный — пригодная клетка, охра — проходимая, красный — непроходимая. Участок проверяется целиком.",
  };
  let renderer;
  let frame=0;
  let viewportTimer;
  let wanted=new Set();
  let overlay="";
  let selected="hermes";
  let routeId="";
  let scoped="";
  let measuring;
  let lastWorld;
  let lastLayout;
  let lastCity;
  let activeLandmark="overview";
  let displayAfter=true;
  let moved=0;
  let swipe;
  let lastStatus;
  let statusTimer;
  let pendingFocus;
  let catalogReturn;
  let requestedSeed=seed;

  function node(tag,text) {
    const element=document.createElement(tag);
    if (text!==undefined) element.textContent=text;
    return element;
  }
  function control(label,action) {
    const button=node("button",label);
    button.type="button";
    button.className="carved";
    button.onclick=action;
    return button;
  }
  function status(text,transient=false) {
    const output=$("lab-status");
    const key=text+"|"+transient;
    if (lastStatus===key) return;
    lastStatus=key;
    clearTimeout(statusTimer);
    output.textContent=text;
    if (text && transient) statusTimer=setTimeout(()=>{output.textContent="";},4300);
  }
  async function act(work) {
    try { await work(); }
    catch (error) {status(error.message || "Операция завершилась ошибкой.");}
  }
  function menu(open) {
    $("menu").hidden=!open;
    $("menu-button").setAttribute("aria-expanded",String(open));
    if (open) $("seed").focus();
    else $("menu-button").focus();
  }
  function inspect(open) {
    $("inspector").hidden=!open;
    $("inspector-button").setAttribute("aria-expanded",String(open));
    (open?$("close-inspector"):$("inspector-button")).focus();
    if (open) metrics();
  }
  function setExpanded(open) {
    $("details").hidden=!open;
    $("handle").setAttribute("aria-expanded",String(open));
  }

  function locate(name,focusMap=false) {
    const current=session.state;
    if (!renderer || !current.world) return;
    const point=current.features.find(feature=>feature.id===name);
    if (!point) return;
    activeLandmark=name;
    const small=renderer.view.width<640;
    const size=current.world.chunkSize;
    const u=Math.round(point.x),v=Math.round(point.y);
    const cx=Math.floor(u/size),cy=Math.floor(v/size);
    const chunk=current.chunks.get(cx+","+cy);
    const cell=chunk?.tiles[(v-cy*size)*size+u-cx*size];
    const height=point.height ?? cell?.height ?? 0;
    const zoom=point.zoom ?? (name==="overview" ? (small ? .31 : .54) : name==="city" ? (small ? .57 : .94)
      : name==="waterfall" ? (small ? 1.53 : 1.72) : (small ? .77 : 1.04));
    pendingFocus=cell ? null : {u,v,cx,cy,point,zoom};
    renderer.focus(point.x,point.y,height,zoom);
    $("landmark").value=name;
    map.dataset.landmark=name;
    stream(true);
    repaint();
    if (focusMap) map.focus();
  }
  function requestVisible() {
    viewportTimer=null;
    if (!renderer || !session.state.world) return;
    const pairs=renderer.chunkList(session.state.world.chunkSize);
    wanted=new Set(pairs.map(pair=>pair.join(",")));
    map.dataset.targetChunks=String(wanted.size);
    map.dataset.chunks=String(visibleChunks().length);
    map.dataset.pendingBands="1";
    map.dataset.renderReady="false";
    session.setViewport(pairs);
    repaint();
  }
  function stream(immediate=false) {
    if (immediate) {
      clearTimeout(viewportTimer);
      requestVisible();
    } else if (!viewportTimer) {
      viewportTimer=setTimeout(requestVisible,66);
    }
  }
  function visibleChunks() {
    return [...session.state.chunks.entries()].filter(([id])=>!wanted.size || wanted.has(id)).map(([,chunk])=>chunk);
  }
  function shownCity() {
    const {cityVisible,city}=session.state;
    if (!cityVisible || !city) return {};
    return {city,layout:displayAfter && city.draft ? city.draft.layoutState : city.layoutState};
  }
  function repaint() {
    if (frame || !renderer) return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const state=session.state;
      const chunks=visibleChunks();
      const {city,layout}=shownCity();
      renderer.render(chunks,{city,layout,selected,overlay,scope:scoped});
      reposition(layout);
      map.dataset.seed=String(state.seed);
      map.dataset.city=String(state.cityVisible);
      map.dataset.layout=layout ? (layout===city?.layoutState?"current":"draft") : "";
      map.dataset.chunks=String(chunks.length);
      map.dataset.targetChunks=String(wanted.size);
      map.dataset.pendingBands=String(renderer.statistics.pendingBands);
      map.dataset.renderReady=String(chunks.length===wanted.size && wanted.size>0 && !renderer.statistics.pendingBands);
      map.dataset.explored=String(state.statistics.exploredChunks);
      map.dataset.overlay=overlay;
      map.dataset.frameMs=renderer.statistics.paintMs.toFixed(2);
      metrics();
      if (renderer.statistics.pendingBands) repaint();
    });
  }
  const cityService=id=>session.state.city?.topologySnapshot?.services.find(item=>item.id===id);
  const cityEdge=id=>session.state.city?.topologySnapshot?.edges.find(item=>item.id===id);
  function updateMarkers(layout) {
    if (lastLayout===layout) return;
    lastLayout=layout;
    $("markers").replaceChildren(...(layout?.buildings || []).map(building=>{
      const data=cityService(building.id);
      const mark=control("",()=>selectBuilding(building.id));
      mark.id="mark-"+building.id;
      mark.className="mark";
      mark.setAttribute("aria-label",data?.name || building.id);
      mark.style.setProperty("--light",building.id==="internet"?"#83c1e9":"#f2bd66");
      mark.append(node("span",data?.short || data?.name || building.id));
      return mark;
    }));
  }
  function reposition(layout) {
    updateMarkers(layout);
    for (const building of layout?.buildings || []) {
      const [x,y]=renderer.toScreen(building.x,building.y,building.elevationPx || 0);
      if (!Number.isFinite(x+y)) continue;
      const marker=$("mark-"+building.id);
      const baseline=y+building.size*11.5*renderer.view.zoom+5;
      marker.hidden=x<29 || x>renderer.view.width-29 || baseline<88 || baseline>renderer.view.height-33;
      marker.style.left=Math.round(x)+"px";
      marker.style.top=Math.round(baseline)+"px";
      marker.setAttribute("aria-pressed",String(selected===building.id));
    }
  }
  function fillInfo(city) {
    $("details").replaceChildren();
    const data=cityService(selected);
    if (!data) return;
    const route=cityEdge(routeId);
    const statusMap=city.runtimeState?.services;
    $("kind").textContent=route ? (route.type==="response"?"ОТВЕТ":"ЗАПРОС")
      : selected==="hermes"?"ЯДРО АГЕНТА":selected==="internet"?"ВНЕШНЯЯ СЕТЬ":"СЛУЖБА";
    $("name").textContent=route ? (cityService(route.from)?.name || route.from)+" → "+
      (cityService(route.to)?.name || route.to) : data.name;
    $("sigil").textContent=route?"➤":selected==="hermes"?"✦":selected==="internet"?"✧":"▣";
    $("status").textContent=route ? ({transfer:"Передача",fault:"Сценарий сбоя",idle:"Ожидание"})[city.runtimeState?.mode || "idle"]
      : statusMap?.[data.id]?.status || "";
    if (route) {
      $("details").append(node("p",route.endpoint || route.id));
      $("details").append(control("К сооружению",()=>selectBuilding(selected)));
      return;
    }
    const units=(data.units || []).map(unit=>typeof unit==="string"?unit:[unit.rank,unit.name].filter(Boolean).join(" · "));
    if (units.length) $("details").append(node("p","Юниты: "+units.join(", ")));
    const endpoints=city.topologySnapshot.edges.filter(edge=>edge.from===selected || edge.to===selected);
    if (!endpoints.length) return;
    $("details").append(control(scoped?"Все связи":"Связи сооружения",()=>{
      scoped=scoped?"":selected;
      fillInfo(city);
      repaint();
    }));
    const list=node("details");
    const actions=node("div");
    list.append(node("summary","Ручки и каналы"));
    actions.className="fixture-links";
    for (const edge of endpoints) {
      actions.append(control(edge.endpoint || edge.id,()=>{
        routeId=edge.id;
        fillInfo(city);
      }));
    }
    list.append(actions);
    $("details").append(list);
  }
  function selectBuilding(id) {
    if (!cityService(id)) return;
    selected=id;
    routeId="";
    if (scoped) scoped=id;
    fillInfo(session.state.city);
    setExpanded(true);
    repaint();
  }
  function selectWire(point,layout) {
    let best;
    let limit=8/renderer.view.zoom;
    for (const route of layout?.routes || []) {
      if (scoped && scoped!==route.from && scoped!==route.to) continue;
      const points=route.visualPoints;
      if (!points) continue;
      for (let i=1;i<points.length;i++) {
        const [ax,ay]=points[i-1];
        const [bx,by]=points[i];
        const dx=bx-ax,dy=by-ay;
        const ratio=Math.min(1,Math.max(0,((point[0]-ax)*dx+(point[1]-ay)*dy)/(dx*dx+dy*dy || 1)));
        const distance=Math.hypot(point[0]-ax-dx*ratio,point[1]-ay-dy*ratio);
        if (distance<limit) {best=route;limit=distance;}
      }
    }
    if (!best) return false;
    routeId=best.id;
    selected=best.from;
    fillInfo(session.state.city);
    setExpanded(true);
    repaint();
    return true;
  }
  function metric(label,value) {
    const row=node("div");
    row.append(node("dt",label),node("dd",value));
    return row;
  }
  function metrics() {
    if ($("inspector").hidden || !renderer) return;
    const {statistics,world,city}=session.state;
    const {statistics:paint}=renderer;
    $("world-metrics").replaceChildren(
      metric("Seed / версия",String(world?.seed ?? session.state.seed)+" / "+String(world?.version ?? "—")),
      metric("Начало мира",session.state.worldOrigin?.join(", ") || "—"),
      metric("Основание города",session.state.cityAnchor?.join(", ") || "—"),
      metric("Макроплан",format(statistics.planMs)+" мс"),
      metric("Чанк · расчёт",format(statistics.chunkMs)+" мс"),
      metric("В обработке / в кэше",format(statistics.activeChunks)+" / "+format(statistics.residentChunks)),
      metric("Исследовано чанков",format(statistics.exploredChunks)),
      metric("Видимые тайлы / объекты",format(paint.drawnTiles)+" / "+format(paint.drawnProps)),
      metric("Отрисовка вида",format(paint.paintMs)+" мс"),
      metric("Анимация · кадр/с",format(paint.animationFPS)),
      metric("Растровые полосы кадра",format(paint.rasterBytes/1048576)+" МиБ"),
      metric("Данные чанка · сериализация",format(statistics.chunkBytes/1024)+" КиБ"),
      ...(world?.reserve?.footprints ? Object.entries(world.reserve.footprints)
        .map(([size,count])=>metric("Резерв "+size,format(count))) : []),
    );
    if (city) {
      $("city-metrics").replaceChildren(metric("Дефекты Q",format(city.quality?.q)),metric("Беспорядок D",format(city.disorder?.d)),
        metric("Сравнение",city.disorder?.proven?"Граница доказана":"Оценка"),
        metric("Маршруты",format(city.layoutState?.routes?.length)),
        metric("Строений",format(city.layoutState?.buildings?.length)));
    }
  }
  function publish(state) {
    if (state.world && lastWorld!==state.world && renderer) {
      lastWorld=state.world;
      $("landmark").replaceChildren(...state.features.map(feature=>{
        const option=node("option",feature.label);
        option.value=feature.id;
        return option;
      }));
      locate("overview");
    }
    if (pendingFocus && state.world) {
      const {u,v,cx,cy,point,zoom}=pendingFocus;
      const size=state.world.chunkSize;
      const chunk=state.chunks.get(cx+","+cy);
      const tile=chunk?.tiles[(v-cy*size)*size+u-cx*size];
      if (tile) {
        pendingFocus=null;
        renderer.focus(point.x,point.y,point.height ?? tile.height,zoom);
        stream(true);
      }
    }
    if (!state.world) {
      lastWorld=null;
      wanted.clear();
    }
    const {cityVisible,city}=state;
    $("terrain-only").setAttribute("aria-pressed",String(!cityVisible));
    $("with-city").setAttribute("aria-pressed",String(cityVisible));
    $("seed-restart").disabled=Boolean(state.busy);
    $("city-scroll").hidden=!cityVisible || !city?.layoutState;
    $("city-ops").hidden=!cityVisible || !city;
    $("city-offer").hidden=!cityVisible || !city?.offer;
    $("city-draft").hidden=!cityVisible || !city?.draft;
    $("preview-city").disabled=!city?.layoutState || Boolean(city?.busy || city?.draft);
    $("undo-city").disabled=!city?.canUndo || Boolean(city?.busy || city?.draft);
    for (const id of ["city-overloaded","city-ordered"]) $(id).disabled=Boolean(city?.busy || city?.draft);
    if (document.activeElement!==$("city-threshold")) $("city-threshold").value=city?.threshold ?? 5;
    if (city && lastCity!==city) {
      fillInfo(city);
      lastCity=city;
    }
    if (city?.draft) {
      const draft=city.draft;
      $("draft-metrics").textContent="Q "+format(draft.before?.q)+" → "+format(draft.after?.q);
    }
    $("city-before").setAttribute("aria-pressed",String(!displayAfter));
    $("city-after").setAttribute("aria-pressed",String(displayAfter));
    const mode=city?.runtimeState?.mode || "idle";
    for (const choice of document.querySelectorAll("[data-activity]"))
      choice.setAttribute("aria-pressed",String(mode===choice.dataset.activity));
    if (state.busy) status("Готовим ландшафт…");
    else if (state.error) status(state.error);
    else if (cityVisible && city?.busy) status(city.busy==="rebuild"?"Сравниваем раскладки…":"Ищем пригодную раскладку…");
    else if (state.world && !state.chunks.size) status("Загружаем видимый участок…");
    else status(cityVisible ? (city?.message || "") : "",true);
    repaint();
  }
  function reset(next) {
    requestedSeed=next;
    $("seed").value=next;
    selected="hermes";routeId="";scoped="";displayAfter=true;
    setExpanded(false);
    return act(()=>session.reset(next));
  }
  function seedAction() {
    if (!$("seed").reportValidity()) return;
    const value=$("seed").valueAsNumber;
    if (!Number.isSafeInteger(value)) return;
    menu(false);
    void reset(value);
  }
  function thresholdAction() {
    const input=$("city-threshold");
    if (!input.reportValidity()) return;
    void act(()=>session.setCityThreshold(input.valueAsNumber));
  }
  function contactSheet() {
    const grid=$("asset-contact-sheet");
    if (grid.childNodes.length || !renderer) return;
    function entry(label,image,details) {
      const figure=node("figure");
      const display=node("div");
      display.className="asset-preview";
      display.append(image);
      const caption=node("figcaption",label);
      caption.append(node("small",details));
      figure.append(display,caption);
      grid.append(figure);
    }
    for (const asset of TERRAIN_CATALOG.entries) {
      const canvas=renderer.cropped(asset.id);
      if (canvas) entry(asset.label,canvas,[asset.id, asset.blocking?"Занимает площадку":""].filter(Boolean).join(" · "));
    }
    for (const [from,to] of [["forest","steppe"],["steppe","mountain"],["mountain","forest"]]) {
      const canvas=node("canvas");
      canvas.width=128;canvas.height=70;
      const ctx=canvas.getContext("2d");
      const a=renderer.cropped(TERRAIN_CATALOG.materials[from]?.[0]);
      const b=renderer.cropped(TERRAIN_CATALOG.materials[to]?.[0]);
      if (!a || !b) continue;
      ctx.imageSmoothingEnabled=false;
      for (let x=0;x<128;x++) {
        ctx.globalAlpha=1;
        ctx.drawImage(a,x%a.width,0,1,a.height,x,0,1,70);
        ctx.globalAlpha=Math.max(0,Math.min(1,(x+Math.sin(x*.15)*12)/128));
        ctx.drawImage(b,x%b.width,0,1,b.height,x,0,1,70);
      }
      entry(labels[from]+" ↔ "+labels[to],canvas,"Смешение материалов по весам биомов");
    }
  }

  $("menu-button").onclick=()=>menu($("menu").hidden);
  $("inspector-button").onclick=()=>inspect($("inspector").hidden);
  $("close-inspector").onclick=()=>inspect(false);
  $("terrain-only").onclick=()=>session.setCityVisible(false);
  $("with-city").onclick=()=>session.setCityVisible(true);
  $("seed-restart").onclick=seedAction;
  $("seed").onkeydown=event=>{
    if (event.key!=="Enter") return;
    event.preventDefault();
    seedAction();
  };
  $("save-city-threshold").onclick=thresholdAction;
  $("city-threshold").onkeydown=event=>{
    if (event.key!=="Enter") return;
    event.preventDefault();
    thresholdAction();
  };
  document.querySelectorAll("[data-seed]").forEach(button=>button.onclick=()=>{
    menu(false);
    void reset(Number(button.dataset.seed));
  });
  $("terrain-overlays").onchange=event=>{
    overlay=event.target.value;
    $("overlay-legend").textContent=layerText[overlay] || "";
    $("tile-readout").hidden=true;
    repaint();
  };
  $("preview-city").onclick=()=>{displayAfter=true;void act(()=>session.previewCity());};
  $("offer-city-preview").onclick=$("preview-city").onclick;
  $("undo-city").onclick=()=>void act(()=>session.undoCity());
  $("defer-city").onclick=()=>void act(()=>session.deferCity());
  $("apply-city").onclick=()=>void act(()=>session.applyCity());
  $("cancel-city").onclick=()=>void act(()=>session.cancelCity());
  $("city-overloaded").onclick=()=>void act(()=>session.resetCity("overloaded"));
  $("city-ordered").onclick=()=>void act(()=>session.resetCity("ordered"));
  $("city-before").onclick=()=>{displayAfter=false;publish(session.state);};
  $("city-after").onclick=()=>{displayAfter=true;publish(session.state);};
  document.querySelectorAll("[data-activity]").forEach(button=>button.onclick=()=>{
    void act(()=>session.setCityActivity(button.dataset.activity));
  });
  $("catalog-button").onclick=()=>{
    catalogReturn=$("menu-button");
    menu(false);
    contactSheet();
    $("catalog").showModal();
  };
  $("close-catalog").onclick=()=>$("catalog").close();
  $("catalog").addEventListener("close",()=>catalogReturn?.focus());
  $("landmark").onchange=event=>locate(event.target.value,true);
  $("overview").onclick=()=>locate("overview",true);
  $("center").onclick=()=>locate("city",true);
  function move(dx,dy) { if (renderer) { pendingFocus=null;renderer.pan(dx,dy);stream();repaint(); } }
  function zoom(factor,x,y) { if (renderer) { pendingFocus=null;renderer.zoom(factor,x,y);stream();repaint(); } }
  $("zoom-in").onclick=()=>zoom(1.23);
  $("zoom-out").onclick=()=>zoom(1/1.23);
  $("handle").addEventListener("pointerdown",event=>{
    swipe={y:event.clientY,moved:false};
    $("handle").setPointerCapture(event.pointerId);
  });
  $("handle").addEventListener("pointerup",event=>{
    if (!swipe) return;
    const distance=event.clientY-swipe.y;
    swipe.moved=Math.abs(distance)>18;
    if (swipe.moved) setExpanded(distance<0);
  });
  $("handle").onclick=()=>{if (!swipe?.moved) setExpanded($("details").hidden);swipe=null;};
  map.addEventListener("pointerdown",event=>{
    if (!pointers.size) moved=0;
    pointers.set(event.pointerId,[event.clientX,event.clientY]);
    map.setPointerCapture(event.pointerId);
  });
  map.addEventListener("pointermove",event=>{
    const previous=pointers.get(event.pointerId);
    if (!previous) return;
    const [x,y]=previous;
    const next=[event.clientX,event.clientY];
    moved+=Math.hypot(next[0]-x,next[1]-y);
    pointers.set(event.pointerId,next);
    if (pointers.size===1) {move(next[0]-x,next[1]-y);return;}
    const other=[...pointers].find(([id])=>id!==event.pointerId)?.[1];
    const last=Math.hypot(x-other[0],y-other[1]);
    if (last>4) zoom(Math.hypot(next[0]-other[0],next[1]-other[1])/last,
      (next[0]+other[0])/2,(next[1]+other[1])/2);
  });
  map.addEventListener("pointerup",event=>{
    pointers.delete(event.pointerId);
    if (moved>7 || pointers.size || !renderer) return;
    const [x,y]=[event.offsetX,event.offsetY];
    const point=renderer.downscreen(x,y);
    const {layout}=shownCity();
    const building=layout?.buildings.find(item=>TerrainProjection.contains(renderer.footprintOf(item),point));
    if (building) selectBuilding(building.id);
    else if (!overlay && selectWire(point,layout)) return;
    else if (overlay) {
      const tile=renderer.tileAt(x,y,visibleChunks());
      if (!tile) return;
      $("tile-readout").textContent=`(${tile.x}, ${tile.y}) · ${labels[tile.biome] || tile.biome} · высота ${format(tile.height)} · `+
        (tile.buildable?"пригодно":tile.walkable?"проходимо":"непроходимо")+
        (tile.hydrologyId?" · "+tile.hydrologyId:"");
      $("tile-readout").hidden=false;
    }
  });
  map.addEventListener("pointercancel",event=>pointers.delete(event.pointerId));
  map.addEventListener("wheel",event=>{
    event.preventDefault();
    zoom(Math.exp(-event.deltaY*.0017),event.offsetX,event.offsetY);
  },{passive:false});
  map.addEventListener("keydown",event=>{
    const offsets={ArrowLeft:[33,0],ArrowRight:[-33,0],ArrowUp:[0,33],ArrowDown:[0,-33]};
    if (offsets[event.key]) move(...offsets[event.key]);
    else if (event.key==="+" || event.key==="=") zoom(1.2);
    else if (event.key==="-") zoom(1/1.2);
    else return;
    event.preventDefault();
  });
  window.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || $("catalog").open) return;
    if (!$("menu").hidden) menu(false);
    else if (!$("inspector").hidden) inspect(false);
    else setExpanded(false);
  });
  window.addEventListener("resize",()=>{
    if (!renderer) return;
    renderer.resize();
    locate(activeLandmark);
  });
  window.addEventListener("message",event=>{
    if (window.parent===window || event.source!==window.parent || !event.data) return;
    const {type,requestId,value}=event.data;
    if (type==="playground.select" && typeof value==="string" && session.state.cityVisible) selectBuilding(value);
    if (type!=="playground.capture" || typeof requestId!=="string" || requestId.length>160 || !renderer) return;
    const shot=node("canvas");
    let dataURL;
    for (const scale of [1,.8,.65,.5]) {
      shot.width=Math.round(renderer.view.width*scale);
      shot.height=Math.round(renderer.view.height*scale);
      const ctx=shot.getContext("2d");
      for (const layer of [$("scene"),$("effects")]) ctx.drawImage(layer,0,0,shot.width,shot.height);
      dataURL=shot.toDataURL("image/png");
      if (dataURL.length<1350000) break;
    }
    window.parent.postMessage({type:"playground.capture.result",requestId,dataURL},event.origin==="null"?"*":event.origin);
  });
  window.addEventListener("pagehide",()=>{
    session.destroy();
    clearTimeout(viewportTimer);
    clearInterval(measuring);
  });
  session.onChange=publish;
  $("seed").value=requestedSeed;
  status("Загружаем игровые материалы…");
  Promise.all(Object.entries(images).map(async ([name,url])=>{
    const picture=new Image();
    picture.src=url;
    await picture.decode();
    assets[name]=picture;
  })).then(()=>{
    renderer=new TerrainRenderer($("scene"),$("effects"),TERRAIN_CATALOG,assets.terrainAtlas,assets);
    renderer.resize();
    measuring=setInterval(metrics,1100);
    return reset(requestedSeed);
  }).catch(error=>status("Игровые материалы не загружены. "+error.message));
})();
