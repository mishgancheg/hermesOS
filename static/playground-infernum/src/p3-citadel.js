(() => {
  "use strict";

  const $=id=>document.getElementById("p3-"+id);
  const params=new URLSearchParams(location.search);
  const parsed=Number(params.get("seed"));
  const seed=params.get("seed") && Number.isSafeInteger(parsed) && parsed>=0 && parsed<=0xffffffff ? parsed : 120;
  const prefs=new P3Preferences();
  const camera=adaptiveLayouts("p3:camera:"+seed);
  const city=new AdaptiveSession("A",{
    seed,layouts:key=>adaptiveLayouts("p3:"+key),
    preference:update=>adaptivePreference(update,"workbench.infernum.citadel.threshold"),
  });
  const browserMotion=matchMedia("(prefers-reduced-motion: reduce)");
  const map=$("map");
  const labelRoot=$("labels");
  const imagesForArt=new Map();
  const renderers=new Map();
  const pointers=new Map();
  const trail=[];
  const markers=new Map();
  const world=new P3WorldSession(seed,worldChanged);
  let renderer, focused=false, paused=false, frame, streamTimer, cameraTimer, artRequest=0;
  let selected="hermes",wire="",scoped=false,fromDraft=true,district=null;
  let placement=null,pointerDistance=0,thresholdNote="",loadCamera,siteTimer,lastPointer;
  let ease=null, statusTimer=0;
  let layoutRenderCache={};
  let previousCityDraft=null;
  let continuation=null;
  const number=new Intl.NumberFormat("ru",{maximumFractionDigits:2});
  const project=TerrainProjection.project;
  const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));

  function node(tag,text) {
    const item=document.createElement(tag);
    if (text!==undefined) item.textContent=text;
    return item;
  }

  function status(text="",brief=false) {
    clearTimeout(statusTimer);
    $("status").textContent=text;
    if (brief) statusTimer=setTimeout(()=>{$("status").textContent="";},4100);
  }

  function readEffective() {
    return {...prefs.state,animations:prefs.state.animations && !browserMotion.matches};
  }

  function worldChanged() {
    if (world.error) status("Карта недоступна. "+world.error);
    if (!world.world || !renderer) return;
    if (!focused) {
      focused=true;
      const {x,y,zoom}=loadCamera || {};
      if ([x,y,zoom].every(Number.isFinite) && zoom>=.34 && zoom<=2.4) {
        Object.assign(renderer.view,{x:renderer.view.width/2+x*zoom,y:renderer.view.height/2+y*zoom,zoom});
      } else {
        focusHermes(false);
      }
      updateViewport();
      syncBook();
    }
    repaint();
  }

  function coords(event) {
    const bounds=map.getBoundingClientRect();
    return [event.clientX-bounds.left,event.clientY-bounds.top];
  }

  function updateViewport() {
    clearTimeout(streamTimer);
    streamTimer=null;
    if (renderer && !district && world.world) world.setViewport(renderer.chunkList(world.world.chunkSize));
  }

  function queueViewport() {
    if (!streamTimer) streamTimer=setTimeout(updateViewport,75);
  }

  function recordCamera() {
    if (!renderer || !focused || district) return;
    const {x,y,zoom,width,height}=renderer.view;
    camera.save(JSON.stringify({version:1,x:(x-width/2)/zoom,y:(y-height/2)/zoom,zoom}));
  }

  function cameraChanged() {
    queueViewport();
    repaint();
    clearTimeout(cameraTimer);
    cameraTimer=setTimeout(recordCamera,220);
  }

  function focusHermes(announce=true) {
    const center=world.world?.cityAnchor;
    if (!center || !renderer || district) return;
    const [x,y]=center;
    const height=city.state.layoutState?.buildings.find(item=>item.id==="hermes")?.elevationPx || 0;
    const zoom=renderer.view.width<620 ? .68 : 1.03;
    renderer.focus(x,y,height,zoom);
    if (announce) select("hermes",false);
    cameraChanged();
  }

  function saveGeometry() {
    if (!renderer) return null;
    return {...renderer.view};
  }

  function restoreGeometry(view) {
    if (!renderer || !view) return;
    const {width,height}=renderer.view;
    Object.assign(renderer.view,{x:view.x+(width-view.width)/2,y:view.y+(height-view.height)/2,zoom:view.zoom});
  }

  function resize() {
    if (!renderer) return;
    const before=saveGeometry();
    renderer.resize();
    restoreGeometry(before);
    updateViewport();
    repaint();
  }

  async function picture(url) {
    const image=new Image();
    image.src=url;
    await image.decode();
    return image;
  }

  async function loadArt(kind) {
    if (!imagesForArt.has(kind)) {
      const bundle=P3_IMAGES[kind];
      const pending=Promise.all(Object.entries(bundle).map(async ([name,url])=>[name,await picture(url)]))
        .then(Object.fromEntries);
      imagesForArt.set(kind,pending);
      pending.catch(()=>imagesForArt.delete(kind));
    }
    return imagesForArt.get(kind);
  }

  async function setArt(kind) {
    const request=++artRequest;
    try {
      const art=await loadArt(kind);
      if (request!==artRequest) return;
      const view=saveGeometry();
      const next=$(kind);
      if (!renderers.has(kind)) renderers.set(kind,new P3MapRenderer(next,TERRAIN_CATALOG,art.terrainAtlas,art));
      renderer?.deactivate();
      $("classic").hidden=kind!=="classic";
      $("renewed").hidden=kind!=="renewed";
      renderer=renderers.get(kind);
      renderer.resize();
      restoreGeometry(view);
      map.dataset.art=kind;
      worldChanged();
      repaint();
    } catch (error) {
      status("Графика недоступна. "+error.message);
    }
  }

  function activeLayout() {
    if (district) return district.layout;
    const live=city.state.layoutState;
    const layout=fromDraft && city.state.draft ? city.state.draft.layoutState : live;
    const frontier=world.frontier;
    if (!layout || !frontier?.placements.length) return layout;
    if (layoutRenderCache.layout!==layout || layoutRenderCache.frontier!==frontier) {
      layoutRenderCache={layout,frontier,result:{...layout,buildings:[...layout.buildings,...frontier.placements.map(item=>({
        ...item,elevationPx:item.elevationPx ?? item.elevation,
      }))]}};
    }
    return layoutRenderCache.result;
  }

  const activeCity=()=>district?.city || continuation?.displayCity(city.state) || city.state;
  function service(id) {
    const definition=activeCity().topologySnapshot?.services.find(item=>item.id===id);
    if (definition) return definition;
    return world.frontier?.placements.find(item=>item.id===id);
  }

  function updateMarkers(layout) {
    const buildings=layout?.buildings || [];
    for (const [id,label] of markers) {
      if (buildings.some(item=>item.id===id)) continue;
      label.remove();
      markers.delete(id);
    }
    for (const item of buildings) {
      const {id}=item;
      const data=service(id);
      let label=markers.get(id);
      if (!label) {
        label=node("button",data?.short || data?.name || "Hermes");
        label.type="button";
        label.className="p3-marker";
        label.id="p3-mark-"+id;
        label.setAttribute("aria-label",data?.name || id);
        label.addEventListener("pointerdown",event=>event.stopPropagation());
        label.addEventListener("click",event=>{event.stopPropagation();select(id);});
        markers.set(id,label);
        labelRoot.append(label);
      }
      const [x,y]=renderer.toScreen(item.x,item.y,item.elevationPx || 0);
      const baseline=y+item.size*9*renderer.view.zoom+13;
      label.hidden=x<22 || x>renderer.view.width-22 || baseline<25 || baseline>renderer.view.height-29 ||
        (!district && world.frontier && !P3Frontier.visible(world.frontier,item.x,item.y));
      label.style.left=Math.round(x)+"px";
      label.style.top=Math.round(baseline)+"px";
      label.setAttribute("aria-pressed",String(selected===id));
      label.classList.toggle("p3-unlabeled",paused || Boolean(placement) || prefs.state.labels==="minimal" ||
        prefs.state.labels==="contextual" && id!==selected);
    }
    let endpoint=labelRoot.querySelector(".p3-wire-label");
    const wirePath=renderer.drawnRoutes.find(item=>item.route.id===wire)?.path;
    if (wirePath && prefs.state.endpointLabels && !paused && !placement) {
      if (!endpoint) {
        endpoint=node("span");
        endpoint.className="p3-wire-label";
        labelRoot.append(endpoint);
      }
      endpoint.textContent=edge(wire)?.endpoint || "";
      const [x,y]=wirePath[Math.floor(wirePath.length/2)];
      const view=renderer.view;
      endpoint.style.left=Math.round(view.x+x*view.zoom)+"px";
      endpoint.style.top=Math.round(view.y+y*view.zoom-6)+"px";
    } else endpoint?.remove();
  }

  function repaint() {
    if (!renderer || frame) return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const chunks=district?.chunks || world.visible;
      const layout=activeLayout();
      renderer.render(chunks,{prefs:readEffective(),city:activeCity(),layout,frontier:district?null:world.frontier,
        selected,wire,scoped,placement:placement?.ghost});
      updateMarkers(layout);
      Object.assign(map.dataset,{
        seed,selected,wire,zoom:renderer.view.zoom.toFixed(3),x:renderer.view.x.toFixed(1),y:renderer.view.y.toFixed(1),
        district:district?.id || "", chunks:chunks.length,targetChunks:district?chunks.length:world.wanted.length,
        ready:String(Boolean(focused && layout && chunks.length && chunks.length===(district?chunks.length:world.wanted.length)
          && !renderer.statistics.pendingBands)),
        cacheHits:world.cacheStats.hits,cacheRestored:world.cacheStats.restored,generated:world.cacheStats.generated,
        props:renderer.statistics.drawnProps,tiles:renderer.statistics.drawnTiles,paintMs:renderer.statistics.paintMs.toFixed(2),
        routes:renderer.drawnRoutes.length,revision:city.state.revision,placementRevision:world.frontier?.revision || 0,
        disorder:city.state.disorder?.d ?? "",threshold:city.state.threshold,
      });
      if (renderer.statistics.pendingBands) repaint();
      if (map.dataset.ready==="true" && $("status").textContent==="Открываем карту…") status();
    });
  }

  const edge=id=>activeCity().topologySnapshot?.edges.find(item=>item.id===id);

  function connection(item) {
    if (!item) return null;
    const runtime=activeCity().runtimeState?.edges?.[item.id];
    const states={idle:"Ожидание",transfer:"Передача",active:"Передача",fault:"Сбой связи",unavailable:"Нет наблюдений"};
    return {...item,from:service(item.from)?.name || item.from,to:service(item.to)?.name || item.to,
      status:states[runtime?.status] || "Нет наблюдений"};
  }

  function syncBook() {
    const state=activeCity();
    const info=service(selected) || {id:"hermes",name:"Цитадель Hermes"};
    const live=state.runtimeState?.services?.[info.id];
    const connections=(state.topologySnapshot?.edges || []).filter(item=>item.from===info.id || item.to===info.id).map(connection);
    const active=live?.active ?? /^(Работа|Активно)$/u.test(live?.status || "");
    const units=live?.units ?? info.units;
    const source=info.planned ? "Постройка на этой карте" :
      state.runtimeState?.demo===false ? "Наблюдения локального Workbench" : "Демонстрационные данные Workbench";
    const liveState=city.state;
    ui.update({
      preferences:prefs.state,
      capabilities:Object.fromEntries(Object.keys(prefs.state).map(key=>[key,true])),
      building:{id:info.id,name:info.id==="hermes"?"Цитадель Hermes":info.name,
        status:info.planned?"Запланировано":live?.status || "Загрузка",
        active,unitCount:units?.length,connectionCount:info.planned?undefined:connections.length,
        nextRun:active?undefined:live?.nextRun,summary:info.description || P3_DISTRICTS.city.nodes.find(item=>item.id===info.id)?.description ||
          (info.planned?"Расширяет открытую область вокруг участка.":""),
        lastUpdated:live?.observedAt,tasks:live?.tasks,units,connections,events:info.planned?[]:state.runtimeState?.history?.filter(item=>item.serviceId===info.id),
        hasDistrict:Boolean(P3_DISTRICTS[info.sector || info.id] && info.id!=="city" && !info.planned),
        canRemove:Boolean(globalThis.CitadelDemolition&&!district&&!liveState.draft&&info.planned),
        source,demo:!info.planned && state.runtimeState?.demo!==false},
      wire:connection(edge(wire)),linksScoped:scoped,hideScroll:Boolean(placement || liveState.draft),
      chapters:continuation?.chapters(district) || {construction:district?"planned":"preview"},
      generation:{d:liveState.disorder?.d,q:liveState.quality?.q,proven:liveState.disorder?.proven,
        threshold:liveState.threshold,seed,busy:Boolean(liveState.busy),canPreview:Boolean(liveState.layoutState && !district && !liveState.draft),
        canUndo:Boolean(liveState.canUndo && !liveState.draft && !district),message:thresholdNote || liveState.message},
    });
    continuation?.update({
      world:world.world,frontier:world.frontier,layout:city.state.layoutState,
      topology:city.state.topologySnapshot,runtime:city.state.runtimeState,
      selected,placementAvailable:Boolean(!district && !city.state.draft && world.frontier && city.state.layoutState),
    });
    syncPanels();
  }

  function select(id,focusMap=false) {
    if (!service(id)) return;
    selected=id;
    wire="";
    syncBook();
    repaint();
    if (focusMap) map.focus();
  }

  function selectWire(id) {
    const next=edge(id);
    if (!next) return;
    wire=id;
    if (selected!==next.to && selected!==next.from) selected=next.from;
    syncBook();
    repaint();
  }

  function showDistrict(id) {
    const definition=P3_DISTRICTS[id];
    if (!definition || id==="city" || !renderer) return;
    trail.push({district,view:saveGeometry(),selected,wire,scoped,scrollLevel:ui.scrollLevel});
    district=makeDistrict(id,definition);
    selected=definition.nodes[0].id;
    wire="";
    scoped=false;
    ui.setScrollLevel(1);
    renderer.focus(0,0,0,renderer.view.width<620?.64:.99);
    syncBook();
    repaint();
    map.focus();
  }

  function leaveDistrict() {
    const before=trail.pop();
    if (!before) return;
    ({district,selected,wire,scoped}=before);
    ui.setScrollLevel(before.scrollLevel);
    restoreGeometry(before.view);
    syncBook();
    updateViewport();
    repaint();
    map.focus();
  }

  function makeDistrict(id,definition) {
    const nodes=definition.nodes;
    const buildings=nodes.map((item,index)=>{
      const [x,y]=P3_DISTRICT_POSITIONS[index];
      return {...item,x,y,elevationPx:0};
    });
    const edges=definition.contracts.map(item=>({...item,type:"request"}));
    const routes=edges.map(item=>{
      const a=buildings.find(building=>building.id===item.from);
      const b=buildings.find(building=>building.id===item.to);
      const turn=[b.x,a.y];
      return {...item,type:"request",visualPoints:[project(a.x,a.y),project(...turn),project(b.x,b.y)]};
    });
    const charts=[];
    for (const cy of [-1,0]) {
      for (const cx of [-1,0]) {
        const tiles=Array.from({length:144},(_,i)=>({x:cx*12+i%12,y:cy*12+Math.floor(i/12),height:0,slope:0,
          weights:{steppe:.85,forest:.15,mountain:0}}));
        charts.push({cx,cy,tiles,vertices:new Array(169).fill(0)});
      }
    }
    const districtRuntime={demo:true,services:Object.fromEntries(nodes.map(item=>[item.id,{status:item.state}])),
      edges:Object.fromEntries(edges.map(item=>[item.id,{status:item.fault||item.broken?"fault":item.active?"transfer":"idle"}]))};
    return {id,title:definition.name,layout:{buildings,routes},chunks:charts,
      city:{topologySnapshot:{services:nodes,edges},runtimeState:districtRuntime}};
  }

  function syncPanels() {
    $("district-up").hidden=paused || !district;
    if (district) $("district-up").textContent=trail.length>1 ? "В район" : "К цитадели";
    $("placement").hidden=paused || !placement;
    const draft=city.state.draft;
    const clear=!draft || !world.frontier || P3Frontier.layoutClear(world.frontier,draft.layoutState);
    $("offer").hidden=paused || Boolean(placement || district || draft) || !city.state.offer;
    $("comparison").hidden=paused || Boolean(district) || !draft;
    $("hud").classList.toggle("p3-scroll-suspended",Boolean(!paused && (placement || draft)));
    if (draft) {
      const comparison=(key)=>number.format(draft.before[key])+" → "+number.format(draft.after[key]);
      $("difference").textContent="Q "+comparison("q")+" · D "+number.format(draft.before.disorder.d)+" → "+
        number.format(draft.after.disorder.d)+(clear ? "" : ". Новая раскладка пересекает установленный модуль.");
      $("apply").disabled=!clear;
      $("compare").textContent=fromDraft?"Показать исходную":"Показать новую";
    }
  }

  function blocked(value) {
    paused=value;
    map.inert=value;
    pointers.clear();
    syncPanels();
    repaint();
  }

  function startPlacement(kind,site) {
    if (!world.world || district || city.state.draft || !city.state.layoutState) return;
    if (P3Frontier.modules.some(item=>item.id===kind)) $("module").value=kind;
    placement={kind:$("module").value,cell:null,ghost:null,result:null};
    map.classList.add("placing");
    $("site").textContent="Выберите участок внутри открытой области.";
    $("place").disabled=true;
    syncBook();
    map.focus();
    if (site) previewSite(site.x,site.y);
    repaint();
  }

  function stopPlacement() {
    placement=null;
    clearTimeout(siteTimer);
    map.classList.remove("placing");
    syncBook();
    map.focus();
    repaint();
  }

  function previewSite(x,y) {
    if (!placement || !world.frontier || paused) return;
    if (placement.cell?.[0]===x && placement.cell?.[1]===y) return;
    placement.cell=[x,y];
    const input={world:world.world,state:world.frontier,layout:city.state.layoutState,kind:placement.kind,x,y};
    const result=P3Frontier.check(input);
    const metadata=P3Frontier.modules.find(item=>item.id===placement.kind);
    const size=metadata.size || metadata.footprint?.[0] || 3;
    placement.result=result;
    placement.input=input;
    placement.ghost={x,y,size,footprint:metadata.footprint,elevationPx:result.site?.elevationPx ??
      result.site?.elevation ?? 0,ok:result.ok};
    $("site").textContent=result.ok ? "Участок готов к установке."
      : (P3Frontier.reasons[result.reason] || "Участок непригоден.");
    $("place").disabled=!result.ok;
    repaint();
  }

  function pointToSite(x,y) {
    if (!placement || !renderer) return;
    const cell=renderer.tileAt(x,y,world.visible);
    if (cell) previewSite(cell.x,cell.y);
    else {
      const [a,b]=TerrainProjection.unproject(...renderer.downscreen(x,y)).map(Math.round);
      previewSite(a,b);
    }
  }

  function commitPlacement() {
    if (!placement?.result?.ok || !world.frontier || paused) return;
    const result=P3Frontier.place({...placement.input,state:world.frontier,layout:city.state.layoutState,
      expectedRevision:placement.input.state.revision});
    if (!result.ok) {
      $("site").textContent="Участок изменился. Выберите его заново.";
      $("place").disabled=true;
      placement.cell=null;
      return;
    }
    world.updateFrontier(result.state);
    continuation?.recordPlacement(result);
    stopPlacement();
    updateViewport();
    select(result.placement.id,true);
    status(result.placement.name+" · открыто клеток: "+result.revealed,true);
  }

  function commitRemoval({id,revision}) {
    if (district||placement||city.state.draft||!world.frontier) return;
    const result=P3Frontier.remove({world:world.world,state:world.frontier,id,expectedRevision:revision});
    if (!result.ok) {
      status("Карта изменилась. Выберите постройку заново.",true);
      map.focus();
      return;
    }
    world.updateFrontier(result.state);
    continuation?.recordRemoval(result);
    updateViewport();
    select("hermes",true);
    status(result.placement.name+" · скрыто клеток: "+result.concealed,true);
  }

  async function preview() {
    if (district || placement) return;
    thresholdNote="";
    if (!city.state.draft) {
      status("Сравниваем раскладки…");
      await city.preview();
    }
    if (!city.state.draft) status(city.state.message || "Предпросмотр недоступен.",true);
    else status();
  }

  function apply() {
    if (!city.state.draft || world.frontier && !P3Frontier.layoutClear(world.frontier,city.state.draft.layoutState)) return;
    if (city.apply()) {
      continuation?.recordRebuild({revision:city.state.revision,moved:city.state.comparison?.movement?.moved});
      status(city.state.message,true);
    }
  }

  const ui=CitadelBook.createCitadelBook({root:$("hud"),actions:{
    blocked, center:()=>{
      while (district) leaveDistrict();
      focusHermes();
    },
    preference:(key,value)=>{
      prefs.set(key,value);
      $("game").style.setProperty("--p3-scale",prefs.state.uiScale/100);
      if (key==="mapArt") void setArt(prefs.state.mapArt);
      syncBook();
      repaint();
    },
    chapter:id=>{
      if (continuation?.open(id)) return;
      if (id==="construction" || id==="build") startPlacement();
      if (id==="map") map.focus();
    },
    related:()=>{scoped=!scoped;syncBook();repaint();},
    endpoint:selectWire,
    removeBuilding:id=>{
      if (district||paused||placement||city.state.draft||id!==selected) return;
      const item=world.frontier?.placements.find(entry=>entry.id===id);
      if (item?.planned) demolition?.open(item,world.frontier.revision);
    },
    enterDistrict:()=>showDistrict(service(selected)?.sector || selected),
    clearWire:()=>{wire="";syncBook();repaint();},
    threshold:value=>{
      thresholdNote="";
      if (city.setThreshold(value)) syncBook();
    },
    preview:()=>{
      ui.close();
      void preview();
    },
    undo:()=>{
      if (!city.rollback || !world.frontier || P3Frontier.layoutClear(world.frontier,city.rollback.layoutState)) {
        if (city.undo()) {
          continuation?.recordRollback({revision:city.state.revision});
          status(city.state.message,true);
        }
      } else {
        thresholdNote="Исходная раскладка пересекает установленный модуль.";
        syncBook();
      }
    },
  }});
  const demolition=globalThis.CitadelDemolition?.create({root:$("game"),blocked,confirm:commitRemoval});

  function focusCityTarget(target) {
    while (district) leaveDistrict();
    const id=typeof target==="string"?target:target?.serviceId || target?.id;
    const layout=activeLayout();
    const site=layout?.buildings.find(item=>item.id===id) || target;
    if (!renderer || !site || !Number.isFinite(site.x) || !Number.isFinite(site.y)) return false;
    if (id) select(id);
    renderer.focus(site.x,site.y,site.elevationPx || 0,renderer.view.zoom);
    cameraChanged();
    return true;
  }

  if (globalThis.CitadelContinuation) {
    continuation=CitadelContinuation.create({
      root:$("game"),seed,chapter:params.get("chapter"),
      actions:{blocked,place:startPlacement,locate:focusCityTarget,
        returnToBook:()=>ui.open("contents"),
        focusService:focusCityTarget,
        focusConnection:id=>{
          const item=edge(id);
          if (item) {focusCityTarget(item.from);selectWire(id);}
        },
        refresh:()=>{syncBook();repaint();},
      },
    });
  }

  function cameraZoom(factor,x,y,interpolate) {
    if (!renderer || paused) return;
    const before=renderer.view.zoom;
    const target=clamp((ease?.target || before)*factor,.34,2.4);
    if (interpolate && prefs.state.smoothing && readEffective().animations) {
      if (ease) Object.assign(ease,{target,x,y});
      else {
        ease={target,x,y};
        const animate=()=>{
          if (!ease || paused || !renderer) { ease=null;return; }
          const current=renderer.view.zoom;
          const step=ease.target-current;
          if (Math.abs(step)<.006) {
            renderer.zoom(ease.target/current,ease.x,ease.y);
            ease=null;
          } else {
            renderer.zoom((current+step*.34)/current,ease.x,ease.y);
            requestAnimationFrame(animate);
          }
          cameraChanged();
        };
        requestAnimationFrame(animate);
      }
    } else {
      ease=null;
      renderer.zoom(target/before,x,y);
      cameraChanged();
    }
  }

  function cameraPan(dx,dy) {
    if (!renderer || paused) return;
    const {width,height,zoom}=renderer.view;
    const pivot=project(...(district?[0,0]:world.world?.cityAnchor || [0,0]));
    const nextX=renderer.view.x+dx*prefs.state.panSpeed;
    const nextY=renderer.view.y+dy*prefs.state.panSpeed;
    const limit=10000*zoom;
    renderer.view.x=clamp(nextX,width/2-pivot[0]*zoom-limit,width/2-pivot[0]*zoom+limit);
    renderer.view.y=clamp(nextY,height/2-pivot[1]*zoom-limit,height/2-pivot[1]*zoom+limit);
    cameraChanged();
  }

  map.addEventListener("pointerdown",event=>{
    if (paused || event.button!==0) return;
    if (!pointers.size) pointerDistance=0;
    pointers.set(event.pointerId,coords(event));
    map.setPointerCapture(event.pointerId);
  });
  map.addEventListener("pointermove",event=>{
    if (paused || !renderer) return;
    const next=coords(event);
    const prior=pointers.get(event.pointerId);
    if (!prior) {
      if (placement && event.pointerType==="mouse") {
        lastPointer=next;
        if (!siteTimer) siteTimer=setTimeout(()=>{
          siteTimer=null;
          pointToSite(...lastPointer);
        },55);
      }
      return;
    }
    pointerDistance+=Math.hypot(next[0]-prior[0],next[1]-prior[1]);
    pointers.set(event.pointerId,next);
    if (pointers.size===1) {
      if (pointerDistance>6) {
        cameraPan(next[0]-prior[0],next[1]-prior[1]);
      }
    } else {
      const other=[...pointers].find(([id])=>id!==event.pointerId)[1];
      const before=Math.hypot(prior[0]-other[0],prior[1]-other[1]);
      pointerDistance=20;
      if (before>7) cameraZoom((Math.hypot(next[0]-other[0],next[1]-other[1])/before)**prefs.state.zoomSensitivity,
        (next[0]+other[0])/2,(next[1]+other[1])/2,false);
    }
  });
  map.addEventListener("pointerup",event=>{
    const tracked=pointers.delete(event.pointerId);
    if (!tracked || paused || pointers.size || pointerDistance>7 || !renderer) return;
    const [x,y]=coords(event);
    if (placement) {
      clearTimeout(siteTimer);
      siteTimer=null;
      pointToSite(x,y);
      return;
    }
    const hit=renderer.hitBuilding(x,y,activeLayout());
    if (hit && (district || world.frontier && P3Frontier.visible(world.frontier,hit.x,hit.y))) select(hit.id);
    else {
      const route=renderer.hitWire(x,y);
      const cell=renderer.tileAt(x,y,district?.chunks || world.visible);
      if (route && (district || cell && world.frontier && P3Frontier.visible(world.frontier,cell.x,cell.y))) selectWire(route.id);
      else select(district?.layout.buildings[0].id || "hermes");
    }
  });
  map.addEventListener("pointercancel",event=>pointers.delete(event.pointerId));
  map.addEventListener("wheel",event=>{
    if (paused) return;
    event.preventDefault();
    const unit=event.deltaMode===1?16:event.deltaMode===2?230:1;
    cameraZoom(Math.exp(clamp(-event.deltaY*unit*.0016*prefs.state.zoomSensitivity,-.7,.7)),...coords(event),true);
  },{passive:false});
  map.addEventListener("keydown",event=>{
    if (paused || !renderer || event.target!==map) return;
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if (delta && placement) {
      const [x,y]=placement.cell || world.world.cityAnchor;
      const [dx,dy]=delta;
      previewSite(x+dx,y+dy);
    } else if (delta) cameraPan(-delta[0]*42,-delta[1]*42);
    else if (["=","+","-"].includes(event.key)) cameraZoom(event.key==="-"?.85:1.18,undefined,undefined,true);
    else if (event.key==="Home") {
      while (district) leaveDistrict();
      focusHermes();
    } else if (event.key==="Enter" && placement) commitPlacement();
    else return;
    event.preventDefault();
  });
  window.addEventListener("keydown",event=>{
    if (event.defaultPrevented || paused || event.altKey || event.ctrlKey || event.metaKey ||
      /^(INPUT|SELECT|TEXTAREA)$/.test(event.target?.tagName)) return;
    if (event.key.toLowerCase()==="b" && !event.repeat) { event.preventDefault();ui.open("contents"); }
    if (event.key==="Escape") {
      if (placement) stopPlacement();
      else if (city.state.draft || city.state.busy==="rebuild") city.cancel();
      else if (district) leaveDistrict();
    }
  });
  $("district-up").onclick=leaveDistrict;
  $("module").replaceChildren(...P3Frontier.modules.map(item=>{
    const option=node("option",item.name);
    option.value=item.id;
    return option;
  }));
  $("module").onchange=()=>{
    if (!placement) return;
    placement.kind=$("module").value;
    if (placement.cell) {
      const cell=placement.cell;
      placement.cell=null;
      previewSite(...cell);
    }
  };
  $("place").onclick=commitPlacement;
  $("stop-place").onclick=stopPlacement;
  $("offer-preview").onclick=()=>void preview();
  $("offer-later").onclick=()=>city.defer();
  $("apply").onclick=apply;
  $("cancel").onclick=()=>city.cancel();
  $("compare").onclick=()=>{fromDraft=!fromDraft;syncPanels();repaint();};
  city.onChange=()=>{
    if (city.state.draft && city.state.draft!==previousCityDraft) {
      fromDraft=true;
      if (placement) stopPlacement();
    }
    previousCityDraft=city.state.draft;
    syncBook();
    repaint();
  };
  window.addEventListener("resize",resize);
  browserMotion.addEventListener("change",repaint);
  document.addEventListener("visibilitychange",()=>{
    if (!document.hidden) repaint();
    else recordCamera();
  });
  window.addEventListener("pagehide",()=>{
    recordCamera();
    world.stop();
    city.stopWorker();
    renderer?.deactivate();
    continuation?.dispose();
  });
  window.addEventListener("message",event=>{
    if (window.parent===window || event.source!==window.parent || !renderer) return;
    const {type,requestId,value}=event.data || {};
    if (type==="playground.select" && typeof value==="string" && !district) select(value);
    if (type!=="playground.capture" || typeof requestId!=="string" || requestId.length>160) return;
    const shot=node("canvas");
    let dataURL;
    for (const scale of [1,.75,.55,.42]) {
      shot.width=Math.round(renderer.view.width*scale);
      shot.height=Math.round(renderer.view.height*scale);
      shot.getContext("2d").drawImage(renderer.screen,0,0,shot.width,shot.height);
      dataURL=shot.toDataURL("image/png");
      if (dataURL.length<1350000) break;
    }
    window.parent.postMessage({type:"playground.capture.result",requestId,dataURL},event.origin==="null"?"*":event.origin);
  });
  status("Открываем карту…");
  void Promise.all([prefs.read(),camera.read()]).then(([,saved])=>{
    try {
      const data=JSON.parse(saved);
      if (data?.version===1) loadCamera=data;
    } catch { /* Invalid camera data opens at Hermes. */ }
    $("game").style.setProperty("--p3-scale",prefs.state.uiScale/100);
    syncBook();
    return setArt(prefs.state.mapArt);
  });
  void world.start().catch(error=>status("Карта недоступна. "+error.message));
  if (params.get("layout")==="overloaded") void city.reset("overloaded");
  else void city.start();
})();
