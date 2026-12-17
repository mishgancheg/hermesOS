(() => {
  "use strict";

  const LINK_NAMES={request:"Запрос",response:"Ответ",dependency:"Зависимость"};
  const LINK_COLORS={request:"#e4b468",response:"#85b9da",dependency:"#ab9989"};
  const STATUS_NAMES={
    active:"Активно",available:"Доступно",ok:"Доступно",healthy:"Доступно",running:"В работе",
    transfer:"Передача",idle:"Ожидание",waiting:"Ожидание",queued:"В очереди",scheduled:"По расписанию",
    disabled:"Отключено",stopped:"Остановлено",unavailable:"Нет наблюдений",unknown:"Нет наблюдений",offline:"Недоступно",
    unobserved:"Нет наблюдений",fault:"Сбой",error:"Ошибка",failed:"Ошибка",degraded:"С нарушениями",
    complete:"Завершено",completed:"Завершено",success:"Успех",succeeded:"Успех",cancelled:"Отменено",
  };
  const LEVEL_NAMES={all:"Все состояния",info:"Информация",success:"Успех",warning:"Предупреждение",error:"Ошибка"};
  const ACTIVE=new Set(["active","running","transfer","working","работа","передача","в работе"]);
  const FAILED=new Set(["error","fault","failed","degraded","ошибка","сбой","сбой связи"]);
  const ALL=["request","response","dependency"];
  const formatter=new Intl.NumberFormat("ru",{maximumFractionDigits:2});
  const dateFormatter=new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short"});
  const unitsFormatter=new Intl.PluralRules("ru");
  const sizes={width:147,height:56,gapX:197,gapY:85};
  const nonempty=value=>value!==null && value!==undefined && value!=="";
  const lower=value=>String(value || "").trim().toLocaleLowerCase("ru");
  const humanStatus=value=>STATUS_NAMES[lower(value)] || value || STATUS_NAMES.unknown;
  const includes=(items,id)=>items.some(item=>item.id===id);
  const bounded=(value,min,max)=>Math.min(max,Math.max(min,value));
  const collation=new Intl.Collator("ru",{numeric:true,sensitivity:"base"});

  function node(tag,className,value) {
    const element=document.createElement(tag);
    if (className) element.className=className;
    if (nonempty(value)) element.textContent=value;
    return element;
  }
  function button(label,action,className="p4-action") {
    const result=node("button",className,label);
    result.type="button";
    result.addEventListener("click",action);
    return result;
  }
  function field(text,control) {
    const wrap=node("label","p4-field");
    wrap.append(node("span","",text),control);
    return wrap;
  }
  function optionList(select,choices,current) {
    select.replaceChildren(...choices.map(([value,label])=>{
      const option=node("option","",label);
      option.value=value;
      return option;
    }));
    if (choices.some(([key])=>key===current)) select.value=current;
  }
  function time(value) {
    if (!nonempty(value)) return "—";
    const date=new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : dateFormatter.format(date);
  }
  function relativeNumber(value) {
    return typeof value==="number" && Number.isFinite(value) ? formatter.format(value) : String(value);
  }
  function eventLevel(value) {
    const key=lower(value.level || value.status);
    if (FAILED.has(key) || key==="critical" || key==="fatal") return "error";
    if (["warn","warning","cancelled","timeout","предупреждение"].includes(key)) return "warning";
    if (["ok","success","succeeded","completed","complete","успех","завершено"].includes(key)) return "success";
    return "info";
  }
  function readSnapshot(input) {
    const raw=input || {};
    const topology=raw.topologySnapshot || {};
    const runtime=raw.runtimeState || {};
    const source=raw.source || (raw.demo===false || topology.demo===false ? "live"
      : raw.demo===true || topology.demo===true ? "demo" : "");
    const services=(raw.services || topology.services || []).filter(item=>item && typeof item.id==="string").map(item=>{
      const state=runtime.services?.[item.id] || {};
      return {...item,...state,id:item.id,name:item.name || item.title || item.id,
        units:state.units ?? item.units, metrics:state.metrics ?? item.metrics};
    });
    const links=(raw.links || topology.edges || []).filter(item=>item && typeof item.id==="string"
      && includes(services,item.from) && includes(services,item.to)).map(item=>({
      ...item,...runtime.edges?.[item.id],id:item.id,from:item.from,to:item.to,type:item.type || item.kind || "dependency",
    }));
    const events=(raw.events || runtime.history || []).filter(item=>item && nonempty(item.id))
      .map(item=>({...item,id:String(item.id),at:item.at || item.time || item.createdAt,
        serviceId:item.serviceId || item.service || item.app,kind:item.kind || item.type,
        correlationId:item.correlationId ?? item.correlation_id ?? item.correlation}))
      .sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0)||collation.compare(b.id,a.id));
    return {source,observedAt:raw.observedAt || runtime.observedAt,
      services,links,events,reducedMotion:raw.reducedMotion === true};
  }

  function graphLayout(services,links) {
    if (!services.length) return {points:new Map(),width:sizes.width,height:sizes.height};
    const sorted=[...services].sort((a,b)=>collation.compare(a.group || "",b.group || "")
      || collation.compare(a.name,b.name) || collation.compare(a.id,b.id));
    const center=services.find(item=>item.id==="hermes") || services.find(item=>item.group==="core") || sorted[0];
    const peers=new Map(sorted.map(item=>[item.id,[]]));
    for (const {from,to} of links) {
      peers.get(from).push(to);peers.get(to).push(from);
    }
    const distance=new Map([[center.id,0]]);
    const queue=[center.id];
    for (let cursor=0;cursor<queue.length;cursor++) {
      const id=queue[cursor];
      for (const near of peers.get(id)) {
        if (distance.has(near)) continue;
        distance.set(near,distance.get(id)+1);
        queue.push(near);
      }
    }
    const last=Math.max(...distance.values())+1;
    const levels=new Map();
    for (const item of sorted) {
      const tier=distance.get(item.id) ?? last;
      const column=levels.get(tier) || [];
      column.push(item);
      levels.set(tier,column);
    }
    const height=Math.max(...[...levels.values()].map(items=>items.length))*sizes.gapY;
    const columns=[...levels.entries()].sort(([a],[b])=>a-b);
    const points=new Map();
    columns.forEach(([,items],column)=>items.forEach((item,row)=>{
      points.set(item.id,{x:sizes.width/2+column*sizes.gapX,
        y:(height-(items.length-1)*sizes.gapY)/2+row*sizes.gapY});
    }));
    return {points,width:sizes.width+(columns.length-1)*sizes.gapX,height};
  }
  function pairKey(link) { return [link.from,link.to].sort().join("\u0000"); }
  function canvasCurve(a,b,offset,loop) {
    if (loop) return [a,{x:a.x+86,y:a.y-105},{x:a.x-86,y:a.y-105},b];
    const dx=b.x-a.x,dy=b.y-a.y;
    const distance=Math.hypot(dx,dy) || 1;
    const nx=-dy/distance,ny=dx/distance;
    return [a,{x:a.x+dx*.32+nx*offset,y:a.y+dy*.32+ny*offset},
      {x:a.x+dx*.68+nx*offset,y:a.y+dy*.68+ny*offset},b];
  }
  function pointAt([a,b,c,d],t) {
    const mt=1-t;
    const coordinate=key=>mt**3*a[key]+3*mt**2*t*b[key]+3*mt*t**2*c[key]+t**3*d[key];
    return {x:coordinate("x"),y:coordinate("y")};
  }
  function metricLabel(key) {
    return ({requests:"Запросы",responses:"Ответы",failures:"Сбои",errors:"Ошибки",windowSeconds:"Окно, с",
      workers:"Исполнители",jobs:"Задачи",stories:"Новости",posts:"Публикации",collections:"Коллекции",
      lastObservedAt:"Последнее наблюдение",observedAt:"Наблюдение",weight:"Вес связи"})[key] || key;
  }

  function create({root,actions={}}) {
    if (!root?.append) throw new TypeError("CitadelSystem needs a DOM root.");
    const reduced=matchMedia("(prefers-reduced-motion: reduce)");
    const dialog=node("dialog","p4-system");
    dialog.id="p4-system";
    dialog.setAttribute("aria-labelledby","p4-title");
    const heading=node("header","p4-header");
    const above=node("div","p4-heading-main");
    const title=node("h1","p4-title");
    title.id="p4-title";
    const source=node("p","p4-source");
    source.id="p4-source";
    above.append(title,source);
    const closeButton=button("×",()=>close(),"p4-close");
    closeButton.id="p4-close";
    closeButton.setAttribute("aria-label","Закрыть раздел");
    const refresh=typeof actions.refresh==="function" ? button("Обновить",()=>refreshData()) : null;
    if (refresh) refresh.id="p4-refresh";
    const headerActions=node("div","p4-heading-actions");
    if (refresh) headerActions.append(refresh);
    headerActions.append(closeButton);
    heading.append(above,headerActions);
    const nav=node("nav","p4-chapters");
    nav.setAttribute("aria-label","Разделы состояния системы");
    const hierarchy=button("Иерархия",()=>show("hierarchy"),"p4-tab");
    hierarchy.id="p4-hierarchy";
    const journal=button("Журнал состояния системы",()=>show("systemJournal"),"p4-tab");
    journal.id="p4-journal";
    nav.append(hierarchy,journal);
    const live=node("p","p4-live");
    live.setAttribute("role","status");
    const body=node("div","p4-body");
    dialog.append(heading,nav,live,body);
    root.append(dialog);

    let snapshot=readSnapshot();
    let section="hierarchy";
    let selected="";
    let selectedLink="";
    let type="all";
    let onlySelected=false;
    let wasOpen=false;
    let priorFocus;
    let graph;
    let log;
    let resize;
    let animation=0;
    let lastFrame=0;
    let staticFrame=0;
    let scene;
    const camera={x:0,y:0,zoom:1};
    const filters={service:"all",level:"all",state:"all",agent:"all",period:"all",text:"",correlation:"",exactCorrelation:false};
    const expanded=new Set();

    function service(id) { return snapshot.services.find(item=>item.id===id); }
    function link(id) { return snapshot.links.find(item=>item.id===id); }
    function currentLinks() {
      return snapshot.links.filter(item=>(type==="all" || item.type===type)
        && (!onlySelected || item.from===selected || item.to===selected));
    }
    function announce(text) { live.textContent=text; }
    async function refreshData() {
      if (!refresh || refresh.disabled) return;
      refresh.disabled=true;
      announce("Обновляем наблюдения…");
      try {
        const fresh=await actions.refresh();
        if (fresh) update(fresh);
        announce("Наблюдения обновлены.");
      } catch {
        announce("Не удалось обновить наблюдения.");
      } finally {refresh.disabled=false;}
    }
    function summary() {
      const text=snapshot.source==="live" ? "Workbench · наблюдение"
        : snapshot.source==="demo" ? "Демонстрационный сценарий" : "Источник данных не подключён";
      source.textContent=snapshot.observedAt ? `${text} · ${time(snapshot.observedAt)}` : text;
      source.dataset.source=snapshot.source;
    }
    function scopeOptions() {
      return snapshot.services.map(item=>[item.id,item.name]);
    }
    function semantic(label,value) {
      const cell=node("span","p4-semantic");
      const key=lower(value);
      if (FAILED.has(key)) cell.dataset.level="error";
      else if (ACTIVE.has(key)) cell.dataset.level="active";
      else if (!value || ["unknown","unobserved","unavailable"].includes(key)) cell.dataset.level="unknown";
      cell.textContent=label;
      return cell;
    }
    function detailRow(list,label,value) {
      if (!nonempty(value)) return;
      const row=node("div","p4-detail-row");
      row.append(node("dt","",label),node("dd","",relativeNumber(value)));
      list.append(row);
    }
    function show(sectionName) {
      section=sectionName==="systemJournal" ? "systemJournal" : "hierarchy";
      title.textContent=section==="hierarchy"?"Иерархия":"Журнал состояния системы";
      hierarchy.setAttribute("aria-current",section==="hierarchy"?"page":"false");
      journal.setAttribute("aria-current",section==="systemJournal"?"page":"false");
      render();
    }
    function open(sectionName="hierarchy") {
      if (!dialog.open) priorFocus=document.activeElement;
      show(sectionName);
      if (!dialog.open) {
        dialog.showModal();
        wasOpen=true;
        actions.blocked?.(true);
      }
      if (graph) fit();
      (section==="hierarchy" ? graph?.servicePicker : log?.search)?.focus();
    }
    function released() {
      if (!wasOpen || dialog.open) return;
      wasOpen=false;
      stopDrawing();
      actions.blocked?.(false);
      if (priorFocus?.isConnected && priorFocus!==document.body) priorFocus.focus({preventScroll:true});
      priorFocus=null;
      actions.closed?.();
    }
    function close() {
      if (!dialog.open) return;
      dialog.close();
      released();
    }
    function update(input) {
      const previous=snapshot;
      snapshot=readSnapshot(input);
      if (!includes(snapshot.services,selected)) selected=service("hermes")?.id || snapshot.services[0]?.id || "";
      if (!includes(snapshot.links,selectedLink)) selectedLink="";
      if (!includes(snapshot.services,filters.service)) filters.service="all";
      summary();
      if (!dialog.open) return;
      if (graph) {
        const schema=model=>JSON.stringify([model.services.map(({id,name,group})=>[id,name,group]),
          model.links.map(({id,from,to})=>[id,from,to])]);
        const changed=schema(previous)!==schema(snapshot);
        if (changed) {
          scene=graphLayout(snapshot.services,snapshot.links);
          optionList(graph.servicePicker,scopeOptions(),selected);
          rebuildNodes();
          fit();
        } else changeNodes();
        fillGraphDetails();
        redraw();
      }
      if (log) {
        optionList(log.servicePicker,[["all","Все службы"],...scopeOptions()],filters.service);
        updateEventOptions();
        fillEvents();
      }
    }
    function render() {
      stopDrawing();
      resize?.disconnect();
      graph=null;
      log=null;
      body.replaceChildren();
      summary();
      if (section==="hierarchy") renderHierarchy();
      else renderJournal();
    }

    function renderHierarchy() {
      const panel=node("section","p4-graph-layout");
      const center=node("div","p4-graph-main");
      const tools=node("div","p4-graph-tools");
      const servicePicker=node("select");
      servicePicker.id="p4-service";
      optionList(servicePicker,scopeOptions(),selected);
      servicePicker.onchange=()=>selectService(servicePicker.value,true);
      const typePicker=node("select");
      typePicker.id="p4-link-type";
      const types=[["all","Все типы"],...ALL.map(key=>[key,LINK_NAMES[key]])];
      optionList(typePicker,types,type);
      typePicker.onchange=()=>{type=typePicker.value;refreshGraph();};
      const one=node("input");
      one.id="p4-only-selected";
      one.type="checkbox";
      one.checked=onlySelected;
      one.onchange=()=>{onlySelected=one.checked;refreshGraph();};
      const selection=node("label","p4-checkbox");
      selection.append(one,node("span","","Связи выбранной службы"));
      tools.append(field("Служба",servicePicker),field("Тип связи",typePicker),selection);
      const viewport=node("div","p4-viewport");
      viewport.id="p4-graph";
      viewport.tabIndex=0;
      viewport.setAttribute("aria-label","Схема связей. Стрелки перемещают вид, плюс и минус меняют масштаб.");
      const canvas=node("canvas");
      canvas.setAttribute("aria-hidden","true");
      const nodes=node("div","p4-nodes");
      const cameraControls=node("div","p4-camera");
      const zoomIn=button("+",()=>zoom(1.24));
      const zoomOut=button("−",()=>zoom(1/1.24));
      const recenter=button("Обзор",()=>fit());
      zoomIn.id="p4-zoom-in";
      zoomOut.id="p4-zoom-out";
      zoomIn.setAttribute("aria-label","Приблизить схему");
      zoomOut.setAttribute("aria-label","Отдалить схему");
      cameraControls.append(zoomOut,recenter,zoomIn);
      const empty=node("p","p4-empty","Сведения о службах отсутствуют.");
      viewport.append(canvas,nodes,empty,cameraControls);
      const legend=node("div","p4-legend");
      for (const key of ALL) {
        const item=node("span","",LINK_NAMES[key]);
        item.dataset.type=key;
        legend.append(item);
      }
      const fault=node("span","", "Сбой");
      fault.dataset.type="fault";
      legend.append(fault);
      center.append(tools,viewport,legend);
      const details=node("aside","p4-graph-details");
      details.id="p4-graph-details";
      details.setAttribute("aria-label","Сведения о выбранном объекте");
      panel.append(center,details);
      body.append(panel);
      graph={viewport,canvas,nodes,servicePicker,details,empty,buttons:new Map(),width:0,height:0,dpr:1};
      scene=graphLayout(snapshot.services,snapshot.links);
      rebuildNodes();
      fillGraphDetails();
      bindCamera(viewport);
      resize=new ResizeObserver(()=>resizeGraph());
      resize.observe(viewport);
      resizeGraph();
    }
    function resizeGraph() {
      if (!graph) return;
      const {width,height}=graph.viewport.getBoundingClientRect();
      if (!width || !height || graph.width===width && graph.height===height) return;
      graph.width=width;
      graph.height=height;
      graph.dpr=Math.min(devicePixelRatio || 1,2);
      graph.canvas.width=Math.round(width*graph.dpr);
      graph.canvas.height=Math.round(height*graph.dpr);
      fit();
    }
    function rebuildNodes() {
      if (!graph) return;
      graph.buttons.clear();
      graph.nodes.replaceChildren(...snapshot.services.map(item=>{
        const component=button("",()=>selectService(item.id),"p4-node");
        component.dataset.service=item.id;
        const name=node("strong","",item.name);
        const status=node("span","p4-node-status");
        component.append(name,status);
        graph.buttons.set(item.id,{component,status});
        return component;
      }));
      changeNodes();
    }
    function changeNodes() {
      graph.empty.hidden=Boolean(snapshot.services.length);
      for (const item of snapshot.services) {
        const rendered=graph.buttons.get(item.id);
        if (!rendered) continue;
        const status=humanStatus(item.status);
        rendered.status.textContent=status;
        rendered.component.setAttribute("aria-pressed",String(item.id===selected));
        rendered.component.setAttribute("aria-label",`${item.name} · ${status}`);
        rendered.component.dataset.level=FAILED.has(lower(item.status))?"error":ACTIVE.has(lower(item.status))?"active":"";
      }
    }
    function selectService(id,reveal=false) {
      if (!service(id)) return;
      selected=id;
      selectedLink="";
      graph.servicePicker.value=id;
      if (reveal) {
        const position=scene.points.get(id);
        if (position) {
          camera.x=graph.width/2-position.x*camera.zoom;
          camera.y=graph.height/2-position.y*camera.zoom;
        }
      }
      refreshGraph();
    }
    function refreshGraph() {
      changeNodes();
      fillGraphDetails();
      redraw();
    }
    function focusService(id) {
      const item=service(id);
      if (!item || typeof actions.focusService!=="function") return;
      close();
      actions.focusService(item.mapId || item.id);
    }
    function connectionDetails(item) {
      const details=graph.details;
      details.append(button("← К службе",()=>{selectedLink="";fillGraphDetails();redraw();},"p4-back"));
      details.append(node("h2","",LINK_NAMES[item.type] || item.type));
      const info=node("dl");
      detailRow(info,"Откуда",service(item.from)?.name || item.from);
      detailRow(info,"Куда",service(item.to)?.name || item.to);
      detailRow(info,"Ручка",item.endpoint || item.label);
      detailRow(info,"Состояние",humanStatus(item.status));
      detailRow(info,"Корреляция",item.correlationId);
      if (item.lastObservedAt) detailRow(info,"Последнее наблюдение",time(item.lastObservedAt));
      for (const key of ["requests","failures","windowSeconds","weight"]) detailRow(info,metricLabel(key),item[key]);
      details.append(info);
      if (typeof actions.focusConnection==="function" && item.mapId!==null) {
        const focus=button("На карту",()=>{close();actions.focusConnection(item.mapId || item.id);});
        focus.id="p4-go-link";
        details.append(focus);
      }
    }
    function fillGraphDetails() {
      if (!graph) return;
      const details=graph.details;
      const scroll=details.scrollTop;
      details.replaceChildren();
      const edge=link(selectedLink);
      if (edge) {connectionDetails(edge);return;}
      const item=service(selected);
      if (!item) {
        details.append(node("h2","","Сведения"),node("p","p4-muted","Выберите доступную службу."));
        return;
      }
      details.append(node("h2","",item.name),semantic(humanStatus(item.status),item.status));
      if (item.description) details.append(node("p","p4-description",item.description));
      const info=node("dl");
      if (item.id==="hermes") {
        detailRow(info,"Службы",snapshot.services.length);
        detailRow(info,"Зарегистрированные связи",snapshot.links.length);
        detailRow(info,"Связи с наблюдаемым сбоем",snapshot.links.filter(entry=>FAILED.has(lower(entry.status))).length);
      }
      if (item.source) detailRow(info,"Источник",item.source);
      for (const [key,value] of Object.entries(item.metrics || {})) {
        if (typeof value==="string" || typeof value==="number") detailRow(info,metricLabel(key),value);
      }
      if (info.childNodes.length) details.append(info);
      if (Array.isArray(item.units) && item.units.length) {
        const names=node("ul","p4-units");
        for (const unit of item.units) {
          const value=typeof unit==="string" ? unit : [unit.name || unit.id,unit.model,unit.rank,
            unit.status ? humanStatus(unit.status) : ""].filter(nonempty).join(" · ");
          if (value) names.append(node("li","",value));
        }
        details.append(node("h3","","Юниты"),names);
      }
      const nearby=currentLinks().filter(edge=>edge.from===item.id || edge.to===item.id);
      if (nearby.length) {
        const list=node("ul","p4-links");
        for (const route of nearby) {
          const entry=node("li");
          const destination=service(route.from===item.id?route.to:route.from)?.name;
          const direction=route.from===item.id?"→":"←";
          const control=button(`${direction} ${destination || ""} · ${route.label || LINK_NAMES[route.type] || route.type}`,()=>{
            selectedLink=route.id;
            fillGraphDetails();
            redraw();
          },"p4-link");
          control.dataset.type=route.type;
          control.dataset.link=route.id;
          if (route.endpoint) control.title=route.endpoint;
          entry.append(control);
          list.append(entry);
        }
        details.append(node("h3","","Связи"),list);
      }
      if (typeof actions.focusService==="function" && item.mapId!==null) {
        const focus=button("К сооружению",()=>focusService(item.id));
        focus.id="p4-go-service";
        details.append(focus);
      }
      details.scrollTop=scroll;
    }

    function centerPoint() { return {x:graph.width/2,y:graph.height/2}; }
    function fit() {
      if (!graph?.width || !scene) return;
      const {x,y}=centerPoint();
      camera.zoom=bounded(Math.min((graph.width-34)/scene.width,(graph.height-44)/scene.height),.57,1.3);
      camera.x=x-scene.width*camera.zoom/2;
      camera.y=y-scene.height*camera.zoom/2;
      redraw();
    }
    function zoom(factor,x,y) {
      if (!graph) return;
      const center=centerPoint();
      x??=center.x;y??=center.y;
      const next=bounded(camera.zoom*factor,.48,2.1);
      camera.x=x+(camera.x-x)*next/camera.zoom;
      camera.y=y+(camera.y-y)*next/camera.zoom;
      camera.zoom=next;
      redraw();
    }
    function pan(x,y) {
      camera.x+=x;camera.y+=y;
      redraw();
    }
    function screen(point) {
      return {x:camera.x+point.x*camera.zoom,y:camera.y+point.y*camera.zoom};
    }
    function edgeLines() {
      const visible=currentLinks();
      const groups=new Map();
      for (const item of visible) {
        const key=pairKey(item);
        const list=groups.get(key) || [];
        list.push(item);
        groups.set(key,list);
      }
      return [...groups.values()].flatMap(items=>{
        return items.sort((a,b)=>collation.compare(a.id,b.id)).map((item,i)=>{
          const a=scene.points.get(item.from),b=scene.points.get(item.to);
          const bend=(i-(items.length-1)/2)*33+13;
          const direction=item.from<item.to?1:-1;
          return {item,curve:canvasCurve(a,b,bend*direction,a===b).map(screen)};
        });
      });
    }
    function arrow(ctx,curve,t,color) {
      const point=pointAt(curve,t),next=pointAt(curve,Math.min(1,t+.015));
      ctx.save();
      ctx.translate(point.x,point.y);
      ctx.rotate(Math.atan2(next.y-point.y,next.x-point.x));
      ctx.beginPath();
      ctx.moveTo(5,0);
      ctx.lineTo(-3,-3);
      ctx.lineTo(-1,0);
      ctx.lineTo(-3,3);
      ctx.closePath();
      ctx.fillStyle=color;
      ctx.fill();
      ctx.restore();
    }
    function paintGraph(timestamp) {
      if (!graph?.width || !dialog.open) return;
      const {canvas,width,height,dpr,viewport}=graph;
      const ctx=canvas.getContext("2d");
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,width,height);
      const lines=edgeLines();
      for (const [index,{item,curve}] of lines.entries()) {
        const color=FAILED.has(lower(item.status))?"#d58170":LINK_COLORS[item.type] || LINK_COLORS.dependency;
        const active=ACTIVE.has(lower(item.status));
        const isSelected=item.id===selectedLink;
        const [start,b,c,end]=curve;
        ctx.beginPath();
        ctx.moveTo(start.x,start.y);
        ctx.bezierCurveTo(b.x,b.y,c.x,c.y,end.x,end.y);
        ctx.lineWidth=isSelected?3:active?2.3:1.55;
        ctx.strokeStyle=color;
        ctx.globalAlpha=isSelected || active?1:.75;
        if (FAILED.has(lower(item.status))) ctx.setLineDash([6,4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha=1;
        arrow(ctx,curve,.62,color);
        if (active && !reduced.matches && !snapshot.reducedMotion && timestamp) {
          const phase=(timestamp/2400+index*.17)%1;
          const signal=pointAt(curve,phase);
          ctx.fillStyle="#f1d6a5";
          ctx.fillRect(signal.x-2,signal.y-2,4,4);
        }
      }
      viewport.dataset.links=String(lines.length);
      viewport.dataset.zoom=camera.zoom.toFixed(3);
      viewport.dataset.x=camera.x.toFixed(1);
      viewport.dataset.y=camera.y.toFixed(1);
      for (const [id,{component}] of graph.buttons) {
        const point=screen(scene.points.get(id));
        component.style.left=Math.round(point.x)+"px";
        component.style.top=Math.round(point.y)+"px";
      }
    }
    function drawLoop(timestamp) {
      animation=0;
      if (!dialog.open || !graph || reduced.matches || snapshot.reducedMotion ||
          !currentLinks().some(item=>ACTIVE.has(lower(item.status)))) return;
      if (timestamp-lastFrame>=32) {
        paintGraph(timestamp);
        lastFrame=timestamp;
      }
      animation=requestAnimationFrame(drawLoop);
    }
    function redraw() {
      if (!staticFrame) {
        staticFrame=requestAnimationFrame(timestamp=>{
          staticFrame=0;
          paintGraph(timestamp);
        });
      }
      if (!animation && !reduced.matches && !snapshot.reducedMotion &&
          currentLinks().some(item=>ACTIVE.has(lower(item.status)))) animation=requestAnimationFrame(drawLoop);
    }
    function stopDrawing() {
      cancelAnimationFrame(animation);
      cancelAnimationFrame(staticFrame);
      animation=0;
      staticFrame=0;
    }
    function hit(x,y) {
      let found;
      let least=9;
      for (const {item,curve} of edgeLines()) {
        for (let i=1;i<30;i++) {
          const point=pointAt(curve,i/30);
          const distance=Math.hypot(x-point.x,y-point.y);
          if (distance<least) {least=distance;found=item;}
        }
      }
      if (!found) return;
      selectedLink=found.id;
      fillGraphDetails();
      redraw();
    }
    function bindCamera(viewport) {
      const pointers=new Map();
      let travelled=0;
      viewport.addEventListener("pointerdown",event=>{
        if (event.target.closest("button")) return;
        if (!pointers.size) travelled=0;
        pointers.set(event.pointerId,[event.clientX,event.clientY]);
        viewport.setPointerCapture(event.pointerId);
      });
      viewport.addEventListener("pointermove",event=>{
        const previous=pointers.get(event.pointerId);
        if (!previous) return;
        const [x,y]=previous;
        const dx=event.clientX-x,dy=event.clientY-y;
        travelled+=Math.hypot(dx,dy);
        pointers.set(event.pointerId,[event.clientX,event.clientY]);
        if (pointers.size===1) {pan(dx,dy);return;}
        const other=[...pointers.entries()].find(([id])=>id!==event.pointerId)?.[1];
        const length=Math.hypot(x-other[0],y-other[1]);
        if (length<4) return;
        const offset=viewport.getBoundingClientRect();
        zoom(Math.hypot(event.clientX-other[0],event.clientY-other[1])/length,
          (event.clientX+other[0])/2-offset.x,(event.clientY+other[1])/2-offset.y);
      });
      viewport.addEventListener("pointerup",event=>{
        const active=pointers.delete(event.pointerId);
        if (!active || travelled>6 || pointers.size) return;
        const rect=viewport.getBoundingClientRect();
        hit(event.clientX-rect.x,event.clientY-rect.y);
      });
      viewport.addEventListener("pointercancel",event=>pointers.delete(event.pointerId));
      viewport.addEventListener("wheel",event=>{
        event.preventDefault();
        const rect=viewport.getBoundingClientRect();
        zoom(Math.exp(-event.deltaY*.0015),event.clientX-rect.x,event.clientY-rect.y);
      },{passive:false});
      viewport.addEventListener("keydown",event=>{
        if (event.target!==viewport) return;
        const offsets={ArrowLeft:[33,0],ArrowRight:[-33,0],ArrowUp:[0,33],ArrowDown:[0,-33]};
        if (offsets[event.key]) pan(...offsets[event.key]);
        else if (event.key==="+" || event.key==="=") zoom(1.2);
        else if (event.key==="-") zoom(1/1.2);
        else if (event.key==="Home") fit();
        else return;
        event.preventDefault();
      });
    }

    function renderJournal() {
      const group=node("section","p4-journal");
      const controls=node("div","p4-filters");
      const search=node("input");
      search.id="p4-event-search";
      search.type="search";
      search.placeholder="Событие, служба, текст";
      search.value=filters.text;
      search.oninput=()=>{filters.text=search.value;fillEvents();};
      const correlation=node("input");
      correlation.id="p4-correlation";
      correlation.type="search";
      correlation.value=filters.correlation;
      correlation.oninput=()=>{
        filters.correlation=correlation.value;
        filters.exactCorrelation=false;
        fillEvents();
      };
      const picks={};
      function pick(key,label,choices) {
        const control=node("select");
        control.id="p4-filter-"+key;
        optionList(control,choices,filters[key]);
        control.onchange=()=>{filters[key]=control.value;fillEvents();};
        const labelNode=field(label,control);
        picks[key]={control,label:labelNode};
        controls.append(labelNode);
      }
      controls.append(field("Поиск",search),field("Корреляция",correlation));
      pick("service","Служба",[["all","Все службы"],...scopeOptions()]);
      pick("level","Уровень",Object.entries(LEVEL_NAMES));
      pick("state","Состояние",[["all","Все"]]);
      pick("agent","Агент",[["all","Все"]]);
      pick("period","Время",[["all","За всё время"],["hour","За час"],["day","За сутки"],["week","За неделю"]]);
      const reset=button("Сбросить",()=>{
        Object.assign(filters,{service:"all",level:"all",state:"all",agent:"all",period:"all",text:"",
          correlation:"",exactCorrelation:false});
        search.value="";
        correlation.value="";
        for (const {control} of Object.values(picks)) control.value="all";
        fillEvents();
      });
      reset.id="p4-reset-filters";
      controls.append(reset);
      const total=node("p","p4-total");
      total.id="p4-event-total";
      total.setAttribute("role","status");
      const feed=node("div","p4-events");
      feed.id="p4-events";
      group.append(controls,total,feed);
      body.append(group);
      log={search,correlation,servicePicker:picks.service.control,picks,total,feed};
      updateEventOptions();
      fillEvents();
    }
    function updateEventOptions() {
      const states=[...new Set(snapshot.events.map(item=>item.status).filter(nonempty))]
        .sort((a,b)=>collation.compare(humanStatus(a),humanStatus(b))).map(key=>[String(key),humanStatus(key)]);
      const agents=new Map();
      snapshot.events.forEach(item=>{
        const id=item.agentId || item.agent;
        if (id) agents.set(String(id),item.agentName || id);
      });
      for (const [key,items] of [["state",states],["agent",[...agents]]]) {
        const {control,label}=log.picks[key];
        label.hidden=!items.length;
        const within=items.some(([id])=>id===filters[key]);
        if (!within) filters[key]="all";
        optionList(control,[["all","Все"],...items],filters[key]);
      }
    }
    function filteredEvents() {
      const text=lower(filters.text).split(/\s+/).filter(Boolean);
      const correlation=lower(filters.correlation);
      const periods={hour:3600000,day:86400000,week:604800000};
      const since=periods[filters.period] ? Date.now()-periods[filters.period] : null;
      return snapshot.events.filter(event=>{
        if (filters.service!=="all" && ![event.serviceId,event.otherServiceId,event.from,event.to].includes(filters.service)) return false;
        if (filters.level!=="all" && eventLevel(event)!==filters.level) return false;
        if (filters.state!=="all" && String(event.status)!==filters.state) return false;
        if (filters.agent!=="all" && String(event.agentId || event.agent)!==filters.agent) return false;
        if (since!==null && (!event.at || !(Date.parse(event.at)>=since))) return false;
        if (correlation && (filters.exactCorrelation ? lower(event.correlationId)!==correlation
            : !lower(event.correlationId).includes(correlation))) return false;
        const full=lower([event.kind,event.title,event.message,event.detail,event.correlationId,event.agentName,
          event.serviceId,service(event.serviceId)?.name,event.status,humanStatus(event.status)].filter(nonempty).join(" "));
        return text.every(term=>full.includes(term));
      });
    }
    function eventLabel(event) {
      const known={run:"Запуск",job:"Задача",schedule:"Расписание",service:"Служба",request:"Запрос",response:"Ответ",
        error:"Ошибка",state:"Состояние",stage:"Этап",task:"Задача",collection:"Сбор",delivery:"Доставка"};
      return event.title || known[event.kind] || event.kind || event.id;
    }
    function eventRow(event) {
      const item=node("details","p4-event");
      item.dataset.event=event.id;
      item.open=expanded.has(event.id);
      item.ontoggle=()=>{
        if (item.open) expanded.add(event.id);
        else expanded.delete(event.id);
      };
      const summary=node("summary");
      const clock=node("time","",time(event.at));
      if (event.at) clock.dateTime=event.at;
      const serviceLabel=service(event.serviceId)?.name || event.serviceId;
      const title=node("span","p4-event-title");
      title.append(node("strong","",eventLabel(event)));
      if (serviceLabel) title.append(node("span","p4-muted",serviceLabel));
      const status=semantic(event.status ? humanStatus(event.status) : LEVEL_NAMES[eventLevel(event)],event.status);
      status.dataset.level=eventLevel(event);
      summary.append(clock,title,status);
      const details=node("div","p4-event-details");
      if (event.message) details.append(node("p","",event.message));
      if (typeof event.detail==="string" && event.detail!==event.message) details.append(node("p","",event.detail));
      const info=node("dl");
      detailRow(info,"Служба",serviceLabel);
      detailRow(info,"Агент",event.agentName || event.agentId || event.agent);
      detailRow(info,"Корреляция",event.correlationId);
      detailRow(info,"Код",event.code);
      if (info.childNodes.length) details.append(info);
      const actionsBox=node("div","p4-event-actions");
      if (service(event.serviceId)?.mapId!==null && service(event.serviceId) && typeof actions.focusService==="function") {
        actionsBox.append(button("К сооружению",()=>focusService(event.serviceId)));
      }
      if (event.correlationId) {
        const chain=button("Показать цепочку",()=>{
          filters.correlation=String(event.correlationId);
          filters.exactCorrelation=true;
          log.correlation.value=filters.correlation;
          fillEvents();
          log.correlation.focus();
        });
        chain.dataset.correlation=event.correlationId;
        actionsBox.append(chain);
      }
      if (actionsBox.childNodes.length) details.append(actionsBox);
      if (!details.childNodes.length) details.append(node("p","p4-muted","Дополнительные сведения недоступны."));
      item.append(summary,details);
      return item;
    }
    function fillEvents() {
      if (!log) return;
      const events=filteredEvents();
      log.total.textContent=`${formatter.format(events.length)} ${({one:"событие",few:"события",many:"событий",other:"событий"})[unitsFormatter.select(events.length)]}`;
      log.feed.dataset.count=String(events.length);
      const previousFocus=document.activeElement;
      const focusId=previousFocus?.closest(".p4-event")?.dataset.event;
      log.feed.replaceChildren(...(events.length ? events.map(eventRow)
        : [node("p","p4-empty",snapshot.events.length?"По этим фильтрам событий нет.":"Наблюдаемых событий пока нет.")]));
      if (focusId && !previousFocus.isConnected) {
        [...log.feed.querySelectorAll(".p4-event")].find(item=>item.dataset.event===focusId)?.querySelector("summary")?.focus({preventScroll:true});
      }
    }

    const motion=()=>{if (graph && dialog.open) redraw();};
    dialog.addEventListener("cancel",event=>{event.preventDefault();close();});
    dialog.addEventListener("keydown",event=>{
      if (event.key!=="Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    dialog.addEventListener("close",released);
    reduced.addEventListener("change",motion);
    update();
    return {
      open,close,update,
      get isOpen() {return dialog.open;},
      dispose() {
        close();
        resize?.disconnect();
        reduced.removeEventListener("change",motion);
        dialog.remove();
      },
    };
  }

  globalThis.CitadelSystem=Object.freeze({create});
})();
