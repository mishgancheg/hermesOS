(() => {
  "use strict";

  const projectionStatuses={
    active:"Активно",available:"Доступно",idle:"Ожидание",ready:"Доступно",
    transfer:"Передача",fault:"Сбой",error:"Ошибка",unavailable:"Нет наблюдений",
    disabled:"Отключено",stopped:"Остановлено",running:"В работе",scheduled:"По расписанию",
    queued:"В очереди",degraded:"Есть ошибки",off:"Отключено",observed:"Наблюдается",
  };
  const chapters={hierarchy:"available",systemJournal:"available",construction:"available",
    agents:"available",cityJournal:"available"};

  function p4Snapshot(topology,runtime,source) {
    if (!topology) return null;
    const services=(topology.services || []).map(service=>{
      const current=runtime?.services?.[service.id] || {};
      return {...service,...current,id:service.id,name:service.name,
        status:current.status || "unavailable"};
    });
    const links=(topology.edges || []).map(item=>({...item,...runtime?.edges?.[item.id],id:item.id,
      from:item.from,to:item.to,type:item.type,endpoint:item.endpoint,
      status:runtime?.edges?.[item.id]?.status || "unavailable"}));
    const events=(runtime?.history || []).map(item=>({...item,kind:item.kind || item.type,
      level:item.level || (["fault","error","failed"].includes(item.status)?"error":"info"),
      message:item.message || [item.type,projectionStatuses[item.status]].filter(Boolean).join(" · ")}));
    return {source,observedAt:runtime?.observedAt,services,links,events};
  }

  function validProjection(value) {
    return value?.version===1 && value.demo===false &&
      Array.isArray(value.topologySnapshot?.services) && Array.isArray(value.topologySnapshot?.edges) &&
      value.runtimeState?.services && value.runtimeState?.edges &&
      Array.isArray(value.history || value.runtimeState.history);
  }

  const liveRuntime=value=>({...value.runtimeState,history:value.history || value.runtimeState.history});

  function create({root,seed,chapter,actions}) {
    let data={},live=null,sequence=0,pending=null,openedChapter=false,disposed=false,cachedDisplay=null;
    const system=CitadelSystem.create({root,actions:{...actions,
      refresh:async ()=>{
        const fresh=await refresh(true);
        if (!fresh) throw new Error("Workbench недоступен.");
        return p4Snapshot(fresh.topologySnapshot,liveRuntime(fresh),"live");
      },
    }});
    const city=CitadelCity.createCityChapters({root,seed,actions});
    let lastRead=0;
    let timer;

    function receive(event) {
      if (event.source!==window.parent || event.data?.type!=="infernum.projection.result" ||
          !pending || event.data.requestId!==pending.id) return;
      const request=pending;
      pending=null;
      clearTimeout(timer);
      live=validProjection(event.data.value)?event.data.value:null;
      cachedDisplay=null;
      actions.refresh();
      request.finish(live);
    }

    function refresh(force=false) {
      if (pending) return pending.promise;
      if (disposed || window.parent===window || !force && Date.now()-lastRead<9000) return Promise.resolve(live);
      lastRead=Date.now();
      const id="p6-"+(++sequence);
      let finish;
      const promise=new Promise(resolve=>{finish=resolve;});
      pending={id,promise,finish};
      window.parent.postMessage({type:"infernum.projection.read",requestId:id},"*");
      timer=setTimeout(()=>{
        pending=null;
        if (live) {
          live=null;
          cachedDisplay=null;
          actions.refresh();
        }
        finish(null);
      },6600);
      return promise;
    }

    function open(id) {
      if (!Object.hasOwn(chapters,id)) return false;
      if (id==="hierarchy" || id==="systemJournal") {
        system.open(id);
        refresh();
      } else {
        city.open(id);
        if (id==="agents") refresh();
      }
      return true;
    }

    function update(newData) {
      data=newData;
      const projection=live
        ? p4Snapshot(live.topologySnapshot,liveRuntime(live),"live")
        : p4Snapshot(data.topology,data.runtime,"demo");
      system.update(projection);
      const liveSnapshot=live && {...live,services:projection.services,agents:live.agents,
        source:"live",observedAt:live.observedAt || live.runtimeState.observedAt};
      city.update({...data,snapshot:liveSnapshot});
      if (!openedChapter && data.layout && data.world) {
        openedChapter=true;
        if (chapter && Object.hasOwn(chapters,chapter)) queueMicrotask(()=>open(chapter));
      }
    }

    function displayCity(base) {
      if (!live || !base.topologySnapshot) return base;
      if (cachedDisplay?.base===base) return cachedDisplay.result;
      const runtime=liveRuntime(live);
      const services=Object.fromEntries(base.topologySnapshot.services.map(item=>{
        const status=runtime.services[item.id];
        return [item.id,{...status,units:status?.unitsAvailable===false?undefined:status?.units,
          status:projectionStatuses[status?.status] || status?.status || "Нет наблюдений"}];
      }));
      const edges=Object.fromEntries(base.topologySnapshot.edges.map(item=>{
        const observed=live.topologySnapshot.edges.find(candidate=>candidate.id===item.id) ||
          live.topologySnapshot.edges.find(candidate=>candidate.from===item.from && candidate.to===item.to &&
            candidate.type===item.type && candidate.endpoint===item.endpoint);
        return [item.id,observed?runtime.edges[observed.id]:{status:"unavailable"}];
      }));
      const result={...base,runtimeState:{services,edges,history:runtime.history,demo:false}};
      cachedDisplay={base,result};
      return result;
    }

    window.addEventListener("message",receive);
    refresh();
    return {
      open,update,displayCity,
      chapters:district=>district?{...chapters,construction:"planned"}:chapters,
      recordPlacement:result=>city.recordPlacement(result),
      recordRemoval:result=>city.recordRemoval(result),
      recordRebuild:result=>city.recordRebuild(result),
      recordRollback:result=>city.recordRollback(result),
      dispose() {
        disposed=true;
        clearTimeout(timer);
        pending?.finish(null);
        pending=null;
        window.removeEventListener("message",receive);
        system.dispose();
        city.dispose?.();
      },
    };
  }
  globalThis.CitadelContinuation={create};
})();
