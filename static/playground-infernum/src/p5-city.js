"use strict";

const CitadelCity = (() => {
  const VERSION=1;
  const JOURNAL_LIMIT=80;
  const CHAPTERS={construction:"Строительство",agents:"Агенты",cityJournal:"Журнал города"};
  const PURPOSE={
    watch:"Дозорный пост открывает больше местности на границе карты.",
    works:"Ремесленная станция занимает площадку для будущего городского квартала.",
    records:"Хранилище записей проверяет размещение вспомогательного сооружения рядом с городом.",
  };
  const STATES={active:"Активен",idle:"Ожидание",waiting:"Ожидание",queued:"В очереди",running:"В работе",
    fault:"Сбой",error:"Ошибка",stopped:"Остановлен",unavailable:"Недоступен",scheduled:"По расписанию"};
  const EVENT_LABELS={placed:"Заложено сооружение",removed:"Снесена постройка",rebuilt:"Раскладка пересобрана",rollback:"Раскладка возвращена"};
  const RANKS={I:"I",II:"II",III:"III"};
  const emptyStorage={read:async()=>null,save:()=>{}};
  const text=(value,length=180)=>typeof value==="string"?value.trim().slice(0,length):"";
  const integer=(value)=>Number.isSafeInteger(value)?value:null;
  const rows=(value)=>Array.isArray(value)?value:[];
  const validDate=(value)=>typeof value==="string"&&Number.isFinite(Date.parse(value))?value:null;
  const queryText=(value)=>String(value??"").toLocaleLowerCase("ru-RU");

  function toEvent(entry) {
    if (!entry||!Object.hasOwn(EVENT_LABELS,entry.kind)) return null;
    const id=text(entry.id,90);
    if (!id) return null;
    const date=validDate(entry.at);
    if (entry.kind==="placed"||entry.kind==="removed") {
      const {x,y}=entry;
      const prefix=entry.kind==="placed"?"place:":"remove:";
      if (integer(x)===null||integer(y)===null||!id.startsWith(prefix)||!/^planned-\d{1,10}-[1-9]\d{0,15}$/.test(id.slice(prefix.length))) return null;
      const name=text(entry.name,85);
      if (!name) return null;
      const metric=entry.kind==="placed"?"revealed":"concealed",count=integer(entry[metric]);
      return {id,kind:entry.kind,at:date,name,x,y,[metric]:count!==null&&count>=0?count:null};
    }
    const revision=integer(entry.revision),moved=integer(entry.moved);
    if (!/^(?:rebuilt|rollback):[1-9]\d{0,14}$/.test(id)||!id.startsWith(`${entry.kind}:`)||revision===null||revision<0) return null;
    return {id,kind:entry.kind,at:date,revision,moved:moved!==null&&moved>=0?moved:null};
  }

  function createCityJournal({seed,storage=emptyStorage,clock=()=>new Date().toISOString(),onChange=()=>{}}={}) {
    let history=[],sequence=0,loaded=false;
    const backlog=[],placements=new Set();
    const publish=()=>onChange([...history]);
    function save() {
      try {storage.save(JSON.stringify({version:VERSION,seed,sequence,history,placements:[...placements]}))} catch { /* The active journal is still readable. */ }
    }
    function add(entry) {
      if (entry.kind!=="placed"&&entry.kind!=="removed") entry={...entry,id:`${entry.kind}:${sequence+1}`};
      const event=toEvent(entry);
      if (!event) return false;
      if (event.kind==="placed") {
        if (placements.has(event.id)) {
          const index=history.findIndex((old)=>old.id===event.id);
          if (index<0||history[index].at||!event.at) return false;
          history[index]=event;
          return true;
        }
        placements.add(event.id);
      }
      if (event.kind==="removed"&&history.some(old=>old.id===event.id)) return false;
      sequence++;
      history=[...history,event].slice(-JOURNAL_LIMIT);
      return true;
    }
    function append(entry) {
      if (!loaded) {backlog.push(entry);return true}
      if (!add(entry)) return false;
      save();publish();return true;
    }
    const ready=Promise.resolve().then(()=>storage.read()).then((raw)=>{
      try {
        const saved=typeof raw==="string"&&raw.length<=180000?JSON.parse(raw):null;
        if (saved?.version!==VERSION||saved.seed!==seed) return;
        const seen=new Set();
        history=rows(saved.history).slice(-JOURNAL_LIMIT).map(toEvent).filter((entry)=>{
          if (!entry||seen.has(entry.id)) return false;
          seen.add(entry.id);return true;
        });
        for (const id of rows(saved.placements).slice(-64)) if (typeof id==="string"&&/^place:planned-\d{1,10}-[1-9]\d{0,15}$/.test(id)) placements.add(id);
        for (const event of history) if (event.kind==="placed") placements.add(event.id);
        const maximum=history.reduce((largest,{kind,id})=>kind==="placed"?largest:Math.max(largest,Number(id.split(":")[1])||0),0);
        sequence=Math.max(maximum,integer(saved.sequence)??0,history.length);
      } catch { /* Invalid persisted data is ignored. */ }
    }).catch(()=>{}).then(()=>{
      loaded=true;
      let dirty=false;
      for (const entry of backlog.splice(0)) if (add(entry)) dirty=true;
      if (dirty) save();
      publish();
    });
    const makePlacement=(placement,at,revealed=null)=>({kind:"placed",id:`place:${placement.id}`,at,
      name:placement.name,x:placement.x,y:placement.y,revealed});

    return {
      ready,
      get history(){return [...history]},
      recordPlacement(result) {
        if (!result?.ok||!result.placement?.planned||!rows(result.state?.placements).some((item)=>item.id===result.placement.id)) return false;
        return append(makePlacement(result.placement,clock(),result.revealed));
      },
      recordRemoval(result) {
        const item=result?.placement;
        if (!result?.ok||!item?.planned||!Array.isArray(result.state?.placements)||result.state.placements.some(placed=>placed.id===item.id)) return false;
        return append({kind:"removed",id:`remove:${item.id}`,at:clock(),name:item.name,x:item.x,y:item.y,concealed:result.concealed});
      },
      recordRebuild({revision,moved}={}) {
        if (integer(revision)===null||revision<0) return false;
        return append({kind:"rebuilt",revision,moved,at:clock()});
      },
      recordRollback({revision}={}) {
        if (integer(revision)===null||revision<0) return false;
        return append({kind:"rollback",revision,at:clock()});
      },
      recover(records) {
        const saved=rows(records).slice(0,64).filter((entry)=>entry?.planned&&text(entry.id).startsWith("planned-"));
        if (!loaded) {
          ready.then(()=>this.recover(saved));
          return;
        }
        // A pre-P5 placement has a durable coordinate but no known timestamp.
        const missing=saved.filter((entry)=>!placements.has(`place:${entry.id}`));
        let dirty=false;
        for (const entry of missing) if (add(makePlacement(entry,null))) dirty=true;
        if (dirty) {save();publish()}
      },
    };
  }

  function agentRoster({topology,runtime,snapshot}={}) {
    const live=snapshot?.source==="live"||snapshot?.demo===false;
    const graph=live?snapshot.topologySnapshot:snapshot?.source==="demo"?snapshot.topologySnapshot??topology:topology;
    const active=live?snapshot.runtimeState:runtime;
    const services=rows(graph?.services??snapshot?.services);
    const names=new Map(services.map((item)=>[item.id,{name:text(item.name),mapId:text(item.mapId??item.id,90)}]));
    const explicit=live&&Array.isArray(snapshot.agents)?snapshot.agents:null;
    const units=explicit??services.flatMap((item)=>{
      const process=active?.services?.[item.id];
      const group=live?(process?.unitsAvailable===false?[]:process?.units??item.units):process?.units??item.units;
      return rows(group).map((unit)=>({...unit,serviceId:item.id}));
    });
    const known=new Set();
    const agents=units.flatMap((unit)=>{
      const id=text(unit?.id,90),serviceId=text(unit?.serviceId,90),service=names.get(serviceId);
      const name=text(unit?.name,130),key=JSON.stringify([serviceId,id]);
      if (!id||!serviceId||!name||known.has(key)||!service) return [];
      known.add(key);
      const rank=text(unit.rank,8);
      return [{id,serviceId,serviceName:service.name,mapId:service.mapId,name,
        rank:Object.hasOwn(RANKS,rank)?RANKS[rank]:"",model:text(unit.model,100),
        status:text(unit.status,90),task:text(unit.task,220)}];
    }).sort((a,b)=>a.serviceName.localeCompare(b.serviceName,"ru")||a.name.localeCompare(b.name,"ru"));
    return {source:live?"live":"demo",agents,observedAt:validDate(snapshot?.observedAt??active?.observedAt)};
  }

  function suggestSite({world,frontier,layout,kind,provider,frontierApi=globalThis.P3Frontier}={}) {
    if (!world||!frontier||!frontierApi?.modules.some((item)=>item.id===kind)) return null;
    const sources=frontierApi.origins(frontier),candidates=new Map();
    for (const {x,y,radius} of sources) {
      for (let a=x-radius;a<=x+radius;a++) for (let b=y-radius;b<=y+radius;b++) {
        const distance=Math.hypot(a-x,b-y);
        if (distance<radius*.54||distance>radius-1) continue;
        const key=`${a},${b}`;
        if (!candidates.has(key)) candidates.set(key,{x:a,y:b});
      }
    }
    const rank=({x,y})=>Math.max(...sources.map((item)=>item.radius-Math.hypot(x-item.x,y-item.y)));
    const sorted=[...candidates.values()].map((item)=>({...item,rank:rank(item)}))
      .sort((a,b)=>a.rank-b.rank||a.y-b.y||a.x-b.x).slice(0,320);
    for (const {x,y} of sorted) {
      const checked=frontierApi.check({world,state:frontier,layout,kind,x,y,provider});
      if (checked.ok) return {x,y,kind,revision:frontier.revision};
    }
    return null;
  }

  function node(tag,className,value) {
    const el=document.createElement(tag);
    if (className) el.className=className;
    if (value!==undefined) el.textContent=value;
    return el;
  }
  function control(label,action,className="p5-action") {
    const button=node("button",className,label);
    button.type="button";
    button.onclick=action;
    return button;
  }
  function time(at,missing="Время не сохранено") {
    if (!at) return node("span","p5-meta",missing);
    const element=node("time","p5-meta",new Date(at).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short"}));
    element.dateTime=at;
    return element;
  }

  function createCityChapters({root,seed,storage,actions={}}={}) {
    if (!root?.append) throw new TypeError("CitadelCity needs a DOM root.");
    const dialog=node("dialog","p5-city-dialog");
    dialog.id="p5-city-dialog";
    dialog.setAttribute("aria-labelledby","p5-city-title");
    const head=node("header","p5-city-head"),title=node("h2","","Город");
    title.id="p5-city-title";
    const closeButton=control("Закрыть",()=>close());
    closeButton.id="p5-city-close";
    const toc=control("К содержанию",()=>{close();actions.returnToBook?.()});
    const nav=node("div","p5-actions");nav.append(toc,closeButton);
    head.append(title,nav);
    const body=node("div","p5-city-body");
    dialog.append(head,body);root.append(dialog);
    let model={},chapter="",origin=null,shown=false,request=0,focusAgent="",search="",filter="",demoAgents=false;
    let planned=null,message="",recovering=null;
    const journal=createCityJournal({seed,storage:storage??globalThis.CitadelDemolition?.storage("city",seed)??
      (typeof adaptiveLayouts==="function"?adaptiveLayouts(`p5:city:${seed}`):emptyStorage),
      onChange:()=>{if (dialog.open&&chapter==="cityJournal") render()}});

    function clear() {
      if (!shown) return;
      shown=false;request++;
      actions.blocked?.(false);
      if (origin?.isConnected&&!origin.disabled) origin.focus({preventScroll:true});
      origin=null;
    }
    function close() {
      if (dialog.open) dialog.close();
      clear();
    }
    function open(section) {
      if (!Object.hasOwn(CHAPTERS,section)) return false;
      if (!dialog.open) {
        origin=document.activeElement;
        dialog.showModal();shown=true;actions.blocked?.(true);
      }
      chapter=section;request++;message="";demoAgents=false;render();closeButton.focus({preventScroll:true});
      return true;
    }
    dialog.addEventListener("close",()=>{if (!dialog.open) clear()});
    dialog.addEventListener("cancel",(event)=>{event.preventDefault();close()});

    function mapSite(site) {close();actions.locate?.(site)}

    function construction() {
      const modules=globalThis.P3Frontier?.modules??[];
      const match=planned&&planned.revision===model.frontier?.revision?planned:null;
      const available=Boolean(model.world&&model.frontier&&model.layout&&model.placementAvailable!==false);
      const list=node("ul","p5-city-list");
      for (const item of modules) {
        const row=node("li","p5-city-entry");
        const copy=node("div","p5-city-copy");
        copy.append(node("h3","",item.name),node("p","",PURPOSE[item.id]??"Проект сооружения"),
          node("small","p5-meta",`Основание ${item.footprint.join(" × ")} · обзор ${item.revealRadius} клеток`));
        const site=match?.kind===item.id?match:null;
        if (site) copy.append(node("p","p5-site",`Проверенная площадка (${site.x}, ${site.y})`));
        const bar=node("div","p5-actions");
        const seek=control("Найти площадку",()=>{
          const current=++request;
          seek.disabled=true;
          seek.textContent="Проверяем край города…";
          requestAnimationFrame(()=>{
            if (request!==current||!dialog.open) return;
            planned=suggestSite({...model,kind:item.id});
            message=planned?`Площадка для «${item.name}» найдена.`:"На проверенной границе нет подходящей площадки. Выберите клетку вручную.";
            render();dialog.querySelector(`[data-p5-site="${item.id}"]`)?.focus();
          });
        });
        seek.disabled=!available;
        seek.dataset.p5Site=item.id;
        bar.append(seek);
        if (site&&typeof actions.locate==="function") bar.append(control("Показать на карте",()=>mapSite(site)));
        const start=control("Поставить на карту",()=>{close();actions.place?.(item.id,site)});
        start.disabled=!available||typeof actions.place!=="function";
        bar.append(start);row.append(copy,bar);list.append(row);
      }
      const note=node("p","p5-note","Пробная постройка откроет окрестности этого мира. Площадке нужен подходящий грунт и проход от города.");
      body.append(note,list);
      if (message) {
        const status=node("p","p5-site",message);status.setAttribute("role","status");body.append(status);
      }
    }

    function agents() {
      const current=agentRoster(model);
      const roster=demoAgents?agentRoster({...model,snapshot:null}):current;
      const info=node("p","p5-note",roster.source==="live"?"Снимок Workbench · только чтение":"Демонстрационные агенты карты");
      if (roster.observedAt) info.append(document.createTextNode(" · "),time(roster.observedAt));
      body.append(info);
      if (current.source==="live") {
        const toggle=control(demoAgents?"К снимку Workbench":"Демонстрационный состав",()=>{
          demoAgents=!demoAgents;
          render();
        });
        toggle.id="p5-agents-source";
        toggle.setAttribute("aria-pressed",String(demoAgents));
        body.append(toggle);
      }
      if (!roster.agents.length) {
        body.append(node("p","p5-empty",roster.source==="live"?"В текущем снимке нет данных об отдельных агентах.":"Агенты появятся после загрузки города."));
        return;
      }
      const filters=node("div","p5-filters"),label=node("label","", "Поиск");
      const input=node("input");input.type="search";input.id="p5-agents-search";input.value=search;label.htmlFor=input.id;label.append(input);
      const selectLabel=node("label","","Модуль"),select=node("select");select.id="p5-agents-service";selectLabel.htmlFor=select.id;
      const groups=new Map(roster.agents.map((item)=>[item.serviceId,item.serviceName]));
      for (const [value,name] of [["","Все модули"],...groups]) {
        const option=node("option","",name);option.value=value;select.append(option);
      }
      select.value=groups.has(filter)?filter:"";selectLabel.append(select);filters.append(label,selectLabel);
      const list=node("ul","p5-city-list"),detail=node("section","p5-agent-detail");
      detail.setAttribute("aria-label","Сведения об агенте");
      function showDetail(item) {
        detail.replaceChildren(node("h3","",item.name),node("p","p5-meta",item.serviceName));
        if (item.rank) detail.append(node("p","p5-meta",`Уровень рассуждения ${item.rank}`));
        if (item.model) detail.append(node("p","",`Модель · ${item.model}`));
        if (item.status) detail.append(node("p","",STATES[item.status]??item.status));
        if (item.task) detail.append(node("p","",item.task));
        if (item.mapId&&typeof actions.locate==="function") detail.append(control("Показать модуль",()=>mapSite({serviceId:item.mapId})));
      }
      function showList() {
        const wanted=queryText(search).trim();
        const visible=roster.agents.filter((item)=>(!select.value||item.serviceId===select.value)&&
          (!wanted||[item.name,item.model,item.serviceName,item.task,STATES[item.status]??item.status].some((value)=>queryText(value).includes(wanted))));
        list.replaceChildren();detail.replaceChildren();detail.hidden=!visible.length;
        if (!visible.length) {list.append(node("li","p5-empty","По этим условиям никого не найдено."));return}
        const chosen=visible.find((item)=>`${item.serviceId}/${item.id}`===focusAgent)??visible[0];
        for (const item of visible) {
          const li=node("li","p5-city-entry");
          const pick=control(item.name,()=>{
            focusAgent=`${item.serviceId}/${item.id}`;
            for (const other of list.querySelectorAll("button")) other.setAttribute("aria-pressed",String(other===pick));
            showDetail(item);
          },"p5-agent-pick");
          pick.setAttribute("aria-pressed",String(item===chosen));
          const meta=[item.serviceName,item.rank,STATES[item.status]??item.status].filter(Boolean).join(" · ");
          li.append(pick,node("span","p5-meta",meta));list.append(li);
        }
        showDetail(chosen);
      }
      input.oninput=()=>{search=input.value.slice(0,110);showList()};
      select.onchange=()=>{filter=select.value;showList()};
      body.append(filters,list,detail);showList();
    }

    function cityJournal() {
      const history=journal.history;
      body.append(node("p","p5-note",`Визуальные изменения мира с seed ${seed}`));
      if (!history.length) {body.append(node("p","p5-empty","В этом мире ещё нет записанных изменений."));return}
      const list=node("ol","p5-city-list");
      for (const entry of history.reverse()) {
        const row=node("li","p5-city-entry"),copy=node("div","p5-city-copy");
        const headline=EVENT_LABELS[entry.kind];
        copy.append(node("h3","",entry.kind==="placed"?entry.name:headline),time(entry.at));
        if (entry.kind==="placed") copy.append(node("p","",`${headline} в (${entry.x}, ${entry.y})${entry.revealed===null?"":` · открыто клеток: ${entry.revealed}`}`));
        else if (entry.kind==="removed") copy.append(node("p","",`${entry.name} в (${entry.x}, ${entry.y})${entry.concealed===null?"":` · скрыто клеток: ${entry.concealed}`}`));
        else copy.append(node("p","",`Ревизия ${entry.revision}${entry.moved===null?"":` · перенесено построек: ${entry.moved}`}`));
        row.append(copy);
        if (entry.kind==="placed"&&typeof actions.locate==="function"&&model.frontier?.placements.some(item=>`place:${item.id}`===entry.id)) {
          row.append(control("Показать на карте",()=>mapSite({x:entry.x,y:entry.y,id:entry.id.slice(6)})));
        }
        list.append(row);
      }
      body.append(list);
    }

    function render() {
      const active=document.activeElement,focusId=body.contains(active)?active.id:"";
      const caret=active?.type==="search"?active.selectionStart:null;
      const top=body.scrollTop;
      title.textContent=CHAPTERS[chapter];body.replaceChildren();
      if (chapter==="construction") construction();
      if (chapter==="agents") agents();
      if (chapter==="cityJournal") cityJournal();
      body.scrollTop=top;
      if (focusId) {
        const target=document.getElementById(focusId);
        target?.focus({preventScroll:true});
        if (caret!==null) target?.setSelectionRange(caret,caret);
      }
    }

    return {
      get isOpen(){return dialog.open},
      open,close,
      update(state) {
        const geometryChanged=model.world!==state.world||model.frontier!==state.frontier||model.layout!==state.layout;
        const changed=geometryChanged||model.placementAvailable!==state.placementAvailable;
        const agentsChanged=model.snapshot!==state.snapshot||model.topology!==state.topology||model.runtime!==state.runtime;
        model=state;
        if (geometryChanged) {request++;planned=null;message=""}
        if (state.frontier&&recovering!==state.frontier) {
          recovering=state.frontier;
          journal.recover(state.frontier.placements);
        }
        if (dialog.open&&(chapter==="construction"&&changed||chapter==="agents"&&agentsChanged)) render();
      },
      recordPlacement:journal.recordPlacement,
      recordRemoval:journal.recordRemoval,
      recordRebuild:journal.recordRebuild,
      recordRollback:journal.recordRollback,
      dispose(){close();dialog.remove()},
    };
  }

  return {createCityChapters,createCityJournal,agentRoster,suggestSite};
})();

if (typeof module==="object"&&module.exports) module.exports=CitadelCity;
else globalThis.CitadelCity=CitadelCity;
