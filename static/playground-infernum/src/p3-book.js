(() => {
  "use strict";

  const chapters=[
    ["map","Карта","P3"],["hierarchy","Иерархия","P4"],
    ["systemJournal","Журнал состояния системы","P4"],["construction","Строительство","P5"],
    ["agents","Агенты","P5"],["cityJournal","Журнал города","P5"],["settings","Настройки","P3"],
  ];
  const groups=[
    ["graphics","Графика"],["interface","Интерфейс"],["camera","Камера"],
    ["connections","Соединения"],["generation","Генерация города"],
  ];
  const fields={
    graphics:[
      ["mapArt","Графика карты","pick",[["classic","Прежняя"],["renewed","Новая"]]],
      ["detail","Детализация окружения","pick",[["low","Низкая"],["standard","Стандартная"],["high","Высокая"]]],
      ["glow","Свечение","switch"],["decorParticles","Частицы окружения","switch"],
      ["animations","Анимации мира и Книги","switch"],
      ["fps","Ограничение анимации","pick",[[30,"До 30 кадров/с"],[60,"До 60 кадров/с"]]],
    ],
    interface:[
      ["uiScale","Масштаб интерфейса","range",[75,150,5,"%"]],
      ["labels","Подписи сооружений","pick",[["all","Все"],["contextual","Контекстные"],["minimal","Минимальные"]]],
    ],
    camera:[
      ["panSpeed","Скорость перемещения","range",[.5,2,.05,"×"]],
      ["zoomSensitivity","Чувствительность зума","range",[.5,2,.05,"×"]],
      ["smoothing","Плавность камеры","switch"],
    ],
    connections:[
      ["wires","Показ проводов","pick",[["all","Все"],["related","Связанные с выбранным"],["hidden","Скрыть"]]],
      ["wireWidth","Толщина линий","range",[.65,2.4,.05,"×"]],
      ["flowParticles","Частицы потока","switch"],
      ["pulseIntensity","Интенсивность импульсов","range",[.2,1,.05,"×"]],
      ["endpointLabels","Подпись выбранной ручки","switch"],
    ],
  };
  const format=new Intl.NumberFormat("ru",{maximumFractionDigits:2});
  const stateNames={active:"Активно",idle:"Ожидание",waiting:"Ожидание",fault:"Сбой",error:"Ошибка",
    transfer:"Передача",queued:"В очереди",running:"В работе",stopped:"Остановлено",scheduled:"По расписанию"};

  function node(tag,className,value) {
    const element=document.createElement(tag);
    if (className) element.className=className;
    if (value!==undefined && value!==null) element.textContent=value;
    return element;
  }
  function button(label,work,style="p3-action") {
    const element=node("button",style,label);
    element.type="button";
    element.addEventListener("click",work);
    return element;
  }
  function mark(id) {
    const icon=node("span","p3-icon");
    icon.dataset.icon=id;
    icon.setAttribute("aria-hidden","true");
    return icon;
  }
  function number(value) { return Number.isFinite(value) ? format.format(value) : "—"; }
  function known(value) { return value!==null && value!==undefined && value!==""; }
  function statusName(value) { return stateNames[value] || value; }
  function dateText(value) {
    if (!known(value)) return "";
    const date=new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString("ru-RU",{
      day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",
    }) : "";
  }
  function nextRun(entry) {
    if (!known(entry.nextRun) || entry.active || /^(active|transfer|running|работа|активно|в работе)$/i.test(entry.status || "")) return "";
    const start=new Date(entry.nextRun).getTime();
    const minutes=Math.ceil((start-Date.now())/60000);
    if (!Number.isFinite(minutes) || minutes<=0) return "";
    if (minutes<60) return `До запуска ${minutes} мин`;
    return `До запуска ${Math.floor(minutes/60)} ч ${minutes%60} мин`;
  }
  function row(list,label,value) {
    if (!known(value)) return;
    const item=node("div","p3-definition");
    item.append(node("dt","",label),node("dd","",value));
    list.append(item);
  }
  function sequence(items,render) {
    const list=node("ul","p3-records");
    items.forEach(item=>list.append(render(item)));
    return list;
  }

  function createCitadelBook({root,actions={}}) {
    if (!root?.append) throw new TypeError("CitadelBook needs a DOM root.");
    const compact=matchMedia("(max-width: 720px), (max-height: 520px) and (pointer: coarse)");
    const reduceMotion=matchMedia("(prefers-reduced-motion: reduce)");
    const shell=node("div","p3-ui");
    const opener=button("",()=>open(),"p3-book-open");
    opener.id="p3-book-button";
    opener.title="Открыть Книгу цитадели";
    opener.setAttribute("aria-label",opener.title);
    opener.setAttribute("aria-haspopup","dialog");
    opener.setAttribute("aria-controls","p3-book-dialog");
    opener.setAttribute("aria-expanded","false");
    opener.append(mark("book"));

    const scroll=node("section","p3-scroll");
    scroll.id="p3-building-scroll";
    scroll.setAttribute("aria-label","Информационный свиток");
    const handle=button("",moveToNext,"p3-scroll-handle");
    handle.id="p3-scroll-handle";
    handle.setAttribute("aria-controls","p3-scroll-details");
    handle.setAttribute("aria-keyshortcuts","ArrowUp ArrowDown Home End");
    const emblem=mark("map");
    const heading=node("span","p3-scroll-heading");
    const currentName=node("strong","p3-scroll-name");
    currentName.id="p3-scroll-name";
    const currentState=node("span","p3-scroll-state");
    const currentMeta=node("span","p3-scroll-meta");
    const arrow=node("span","p3-scroll-arrow");
    arrow.setAttribute("aria-hidden","true");
    heading.append(currentName,currentState,currentMeta);
    handle.append(emblem,heading,arrow);
    const body=node("div","p3-scroll-body");
    body.id="p3-scroll-details";
    scroll.append(handle,body);

    const dialog=node("dialog","p3-grimoire");
    dialog.id="p3-book-dialog";
    dialog.setAttribute("aria-labelledby","p3-book-title");
    const rail=node("header","p3-book-rail");
    const gameTitle=node("h1","","Книга цитадели");
    gameTitle.id="p3-book-title";
    const closeButton=button("×",()=>close(),"p3-close");
    closeButton.id="p3-book-close";
    closeButton.setAttribute("aria-label","Закрыть Книгу");
    closeButton.title="Закрыть Книгу";
    const back=button("",backtrack,"p3-back");
    back.id="p3-book-back";
    rail.append(gameTitle,back,closeButton);
    const spread=node("div","p3-spread");
    dialog.append(rail,spread);
    shell.append(opener,scroll,dialog);
    root.append(shell);

    let model={};
    let view="contents";
    let category="graphics";
    let mobileOptions=false;
    let activeChapter="map";
    let level=1;
    let gesture=null;
    let suppressClick=false;
    let gestureTimer;
    let restoreFocus=null;
    let openBook=false;
    let scrollSignature;
    const widgets=new Map();
    const generationWidgets=new Map();

    function isSupported(key) { return model.capabilities?.[key]!==false; }
    function applyUI() {
      const {preferences={}}=model;
      const scale=Number(preferences.uiScale);
      shell.style.setProperty("--p3-ui-scale",String(Number.isFinite(scale)?Math.max(.75,Math.min(1.5,scale/100)):1));
      shell.dataset.animated=String(preferences.animations!==false&&!reduceMotion.matches);
      if (shell.parentElement===document.body) document.body.style.setProperty("--p3-ui-scale",
        shell.style.getPropertyValue("--p3-ui-scale"));
    }
    function expandedHint() {
      return level===1 ? "Развернуть свиток" : level===2 ? "Показать полные сведения" : "Свернуть свиток";
    }
    function moveToNext() {
      if (suppressClick) {suppressClick=false;return;}
      setScrollLevel(level===3 ? 1 : level+1);
    }
    function setScrollLevel(value) {
      level=Math.max(1,Math.min(3,Number(value)||1));
      renderScroll();
    }
    function scopeButton() {
      if (typeof actions.related!=="function") return null;
      const related=button(model.linksScoped ? "Показать все связи" : "Выделить связи",()=>actions.related());
      related.id="p3-scroll-related";
      related.setAttribute("aria-pressed",String(Boolean(model.linksScoped)));
      return related;
    }
    function renderScroll() {
      const building=model.building;
      const wire=model.wire;
      scroll.hidden=!building || Boolean(model.hideScroll);
      scroll.inert=dialog.open;
      if (!building) return;
      const entry=wire || building;
      const source=entry.source || building.source || (model.demo || building.demo ? "Демо-сценарий" : "");
      scroll.dataset.level=String(level);
      scroll.dataset.selected=entry.id || "";
      scroll.dataset.type=wire ? (wire.type || "request") : "building";
      handle.setAttribute("aria-expanded",String(level>1));
      handle.setAttribute("aria-label",expandedHint());
      emblem.dataset.icon=wire ? (wire.type==="response"?"response":"request") : building.id==="hermes"?"map":"construction";
      currentName.textContent=wire ? [wire.from,wire.to].filter(Boolean).join(" → ") : building.name;
      currentState.textContent=statusName(entry.status) || "";
      currentState.hidden=!entry.status;
      currentState.title=source;
      currentState.setAttribute("aria-label",[currentState.textContent,source].filter(Boolean).join(" · "));
      const due=nextRun(entry);
      const employment=known(building.workingUnitCount) ? `${building.workingUnitCount} из ${building.unitCount ?? "—"}` : building.unitCount;
      currentMeta.textContent=wire ? [wire.type==="response"?"Ответ":"Запрос",wire.endpoint].filter(Boolean).join(" · ")
        : [known(employment)?`Юниты ${employment}`:"",
          known(building.connectionCount)?`Связи ${building.connectionCount}`:"",due].filter(Boolean).join(" · ");
      currentMeta.hidden=!currentMeta.textContent;
      body.hidden=level===1;
      if (level===1) return;
      const focused=document.activeElement;
      const sig=JSON.stringify([entry,wire,level,model.linksScoped,model.demo,Boolean(building.hasDistrict),building.id]);
      if (sig===scrollSignature) return;
      scrollSignature=sig;
      const previousTop=body.scrollTop;
      const focusId=body.contains(focused) ? focused.id : "";
      body.replaceChildren();
      const data=node("dl","p3-definitions");
      if (wire) {
        row(data,"Источник",wire.from);
        row(data,"Получатель",wire.to);
        row(data,"Тип",wire.type==="response"?"Ответ":"Запрос");
        row(data,"Endpoint",wire.endpoint);
        row(data,"Состояние",statusName(wire.status));
        row(data,"Данные",source);
      } else {
        if (building.summary) body.append(node("p","p3-scroll-summary",building.summary));
        row(data,"Агенты",building.agentCount);
        row(data,"Юниты",employment);
        row(data,"Активные задачи",building.tasks?.active);
        row(data,"Ожидающие задачи",building.tasks?.pending);
        row(data,"Связи",building.connectionCount);
        row(data,"Обновлено",dateText(building.lastUpdated));
        row(data,"Данные",source);
      }
      if (data.childNodes.length) body.append(data);
      const controls=node("div","p3-scroll-actions");
      const related=scopeButton();
      if (related) controls.append(related);
      if (!wire&&building.canRemove&&typeof actions.removeBuilding==="function") {
        const remove=button("Снести постройку",()=>actions.removeBuilding(building.id));
        remove.id="p8-remove-building";
        remove.setAttribute("aria-haspopup","dialog");
        controls.append(remove);
      }
      if (!wire && building.hasDistrict && typeof actions.enterDistrict==="function") {
        const district=button("Войти в район",()=>actions.enterDistrict(building.id));
        district.id="p3-scroll-district";
        controls.append(district);
      }
      if (typeof actions.exitDistrict==="function" && model.canExitDistrict) {
        const district=button("К внешнему району",()=>actions.exitDistrict());
        district.id="p3-scroll-district-back";
        controls.append(district);
      }
      if (wire && typeof actions.clearWire==="function") {
        const clear=button("К сооружению",()=>actions.clearWire());
        clear.id="p3-scroll-clear-wire";
        controls.append(clear);
      }
      if (level===2 && !wire && building.connections?.length && typeof actions.endpoint==="function") {
        const first=building.connections[0];
        const connection=button("Подробнее о ручках",()=>setScrollLevel(3));
        connection.id="p3-scroll-connections";
        if (first.endpoint) connection.title=first.endpoint;
        controls.append(connection);
      }
      if (controls.childNodes.length) body.append(controls);
      if (level===3) renderComplete(building,wire);
      const navigation=node("div","p3-scroll-nav");
      const smaller=button(level===2?"Свернуть":"Краткие сведения",()=>{setScrollLevel(level-1);handle.focus();});
      smaller.id="p3-scroll-collapse";
      navigation.append(smaller);
      if (level===2) {
        const larger=button("Полные сведения",()=>{setScrollLevel(3);handle.focus();});
        larger.id="p3-scroll-expand";
        navigation.append(larger);
      }
      body.append(navigation);
      body.scrollTop=previousTop;
      if (focusId) body.querySelector(`#${CSS.escape(focusId)}`)?.focus({preventScroll:true});
    }
    function renderComplete(building,wire) {
      function record(title,meta,summary) {
        const item=node("li","p3-record");
        if (known(title)) item.append(node("strong","",title));
        if (meta.filter(known).length) item.append(node("span","p3-record-meta",meta.filter(known).join(" · ")));
        if (summary) item.append(node("p","",summary));
        return item;
      }
      function section(title,list) {
        if (!list.childNodes.length) return;
        body.append(node("h3","p3-scroll-subtitle",title),list);
      }
      if (wire) {
        if (wire.summary || wire.description || wire.reason) body.append(node("p","p3-scroll-summary",
          wire.summary || wire.description || wire.reason));
        const metrics=node("dl","p3-definitions");
        if (known(wire.weight)) row(metrics,"Вес связи",number(wire.weight));
        for (const [label,value] of Object.entries(wire.metrics || {}).slice(0,8)) row(metrics,label,value);
        if (metrics.childNodes.length) body.append(metrics);
        section("События",sequence((wire.events || []).slice(0,6), event=>
          record(event.title || event.name || event.type,[dateText(event.at || event.time)],event.text)));
        return;
      }
      section("Юниты",sequence((building.units || []).slice(0,14), unit=>{
        if (typeof unit==="string") return record(unit,[]);
        return record(unit.name || unit.model || unit.id,[unit.name ? unit.model : "",unit.rank,statusName(unit.status)],unit.task);
      }));
      section("Соединения",sequence((building.connections || []).slice(0,22), connection=>{
        const directed=[connection.from,connection.to].filter(Boolean).join(" → ");
        const item=record(null,[connection.type==="response"?"Ответ":"Запрос",statusName(connection.status)],null);
        item.dataset.connection=connection.type || "request";
        const title=connection.endpoint || directed || connection.id;
        if (title && typeof actions.endpoint==="function") {
          const route=button(title,()=>actions.endpoint(connection.id),"p3-endpoint");
          item.prepend(route);
        } else if (title) item.prepend(node("strong","",title));
        if (directed && title!==directed) item.append(node("span","p3-record-meta",directed));
        if (connection.metrics) {
          const values=Object.entries(connection.metrics).filter(([,value])=>known(value));
          if (values.length) item.append(node("span","p3-record-meta",values.map(([key,value])=>`${key} ${value}`).join(" · ")));
        }
        return item;
      }));
      section("Последние события",sequence((building.events || []).slice(0,6), event=>
        record(event.title || event.name || event.type,[dateText(event.at || event.time)],event.text)));
    }

    function hasChapter(id) {
      if (id==="map" || id==="settings") return true;
      const state=model.chapters?.[id];
      return state===true || state==="available" || state==="preview" ||
        typeof state==="object" && Boolean(state?.available);
    }
    function contents() {
      const left=node("div","p3-leaf p3-title-leaf");
      const caption=node("div","p3-title-text");
      caption.append(node("p","p3-wordmark","INFERNUM"),node("h2","","Книга цитадели"));
      left.append(caption,node("div","p3-engraving"));
      const right=node("nav","p3-leaf p3-content-leaf");
      right.id="p3-book-contents";
      right.setAttribute("aria-label","Содержание Книги");
      right.append(node("h2","p3-leaf-title","Содержание"));
      const list=node("ol","p3-contents");
      for (const [id,label,stage] of chapters) {
        const item=node("li","p3-content-item");
        let link;
        if (hasChapter(id)) {
          link=button("",()=>selectChapter(id),"p3-toc-link");
          link.id="p3-chapter-"+id;
          if (activeChapter===id) link.setAttribute("aria-current","page");
        } else {
          link=node("div","p3-toc-link p3-pending");
          link.dataset.chapter=id;
        }
        link.append(mark(id),node("span","",label));
        if (!hasChapter(id)) link.append(node("small","p3-stage-note","Этап "+stage));
        if (model.chapters?.[id]==="preview") link.append(node("small","p3-stage-note","Проба"));
        item.append(link);
        list.append(item);
      }
      right.append(list);
      spread.append(left,right);
    }
    function selectChapter(id) {
      if (id==="settings") {
        view="settings";
        mobileOptions=false;
        renderBook(true);
        return;
      }
      activeChapter=id;
      close();
      actions.chapter?.(id);
    }
    function setting(field) {
      const [key,title,kind,values]=field;
      const row=node("div","p3-setting p3-setting-"+kind);
      const label=node("label","",title);
      const input=kind==="pick"?node("select"):node("input");
      const id="p3-pref-"+key;
      let output;
      input.id=id;
      label.htmlFor=id;
      if (kind==="pick") {
        for (const [value,name] of values) {
          const option=node("option","",name);
          option.value=String(value);
          input.append(option);
        }
        input.addEventListener("change",()=>{
          const selected=values.find(([value])=>String(value)===input.value);
          if (selected) actions.preference?.(key,selected[0]);
        });
      } else if (kind==="switch") {
        input.type="checkbox";
        input.addEventListener("change",()=>actions.preference?.(key,input.checked));
      } else {
        const [min,max,step,suffix]=values;
        input.type="range";
        input.min=min;
        input.max=max;
        input.step=step;
        output=node("output","p3-value");
        output.htmlFor=id;
        input.addEventListener("input",()=>{
          output.textContent=number(input.valueAsNumber)+suffix;
          actions.preference?.(key,input.valueAsNumber);
        });
      }
      widgets.set(key,{input,kind,output,suffix:values?.[3]});
      row.append(label,input);
      if (output) row.append(output);
      return row;
    }
    function generation(right) {
      const list=node("dl","p3-definitions p3-generation-stats");
      for (const [key,label] of [["d","Беспорядок D"],["q","Дефекты Q"],["proof","Основание оценки"],["seed","Seed мира"]]) {
        const pair=node("div","p3-definition");
        const value=node("dd","", "—");
        value.id="p3-generation-"+key;
        pair.append(node("dt","",label),value);
        generationWidgets.set(key,value);
        list.append(pair);
      }
      right.append(list);
      if (typeof actions.threshold==="function") {
        const line=node("div","p3-setting p3-number-setting");
        const numeric=node("input");
        numeric.id="p3-city-threshold";
        numeric.type="number";
        numeric.min="0";
        numeric.step="any";
        numeric.required=true;
        numeric.inputMode="decimal";
        const label=node("label","","Порог предложения");
        label.htmlFor=numeric.id;
        const feedback=node("output","p3-setting-feedback");
        feedback.id="p3-threshold-feedback";
        feedback.setAttribute("role","status");
        const save=()=>{
          if (!numeric.reportValidity() || !Number.isFinite(numeric.valueAsNumber) || numeric.valueAsNumber<0) return;
          Promise.resolve(actions.threshold(numeric.valueAsNumber)).then(result=>{
            feedback.textContent=result===false ? "Допустим неотрицательный порог." : "Порог сохранён.";
          }).catch(error=>{feedback.textContent=error.message;});
        };
        numeric.addEventListener("keydown",event=>{if (event.key==="Enter") {event.preventDefault();save();}});
        const saveButton=button("Сохранить",save);
        saveButton.id="p3-save-threshold";
        line.append(label,numeric,saveButton);
        generationWidgets.set("threshold",numeric);
        right.append(line,feedback);
      }
      const controls=node("div","p3-setting-actions");
      if (typeof actions.preview==="function") {
        const preview=button("Предпросмотр пересборки",()=>{close();actions.preview();});
        preview.id="p3-preview-rebuild";
        generationWidgets.set("preview",preview);
        controls.append(preview);
      }
      if (typeof actions.undo==="function") {
        const undo=button("Вернуть раскладку",()=>{close();actions.undo();});
        undo.id="p3-undo-rebuild";
        generationWidgets.set("undo",undo);
        controls.append(undo);
      }
      if (controls.childNodes.length) right.append(node("p","p3-settings-note",
        "Пересборка меняет расположение объектов и проводов. Применение требует подтверждения."),controls);
    }
    function settings() {
      const left=node("nav","p3-leaf p3-category-leaf");
      left.id="p3-book-settings";
      left.setAttribute("aria-label","Категории настроек");
      left.append(node("h2","p3-leaf-title","Настройки"));
      const list=node("ul","p3-contents p3-categories");
      for (const [id,label] of groups) {
        const item=node("li","p3-content-item");
        const link=button("",()=>{
          category=id;
          mobileOptions=true;
          renderBook(true);
        },"p3-toc-link");
        link.id="p3-settings-"+id;
        link.append(mark(id),node("span","",label));
        if (category===id && (!compact.matches || mobileOptions)) link.setAttribute("aria-current","page");
        item.append(link);
        list.append(item);
      }
      left.append(list);
      const right=node("section","p3-leaf p3-options-leaf");
      const caption=groups.find(([id])=>id===category)?.[1];
      const heading=node("h2","p3-leaf-title",caption);
      right.append(heading);
      for (const field of fields[category] || []) if (isSupported(field[0])) right.append(setting(field));
      if (category==="camera" && typeof actions.center==="function") {
        const center=button("Вернуться к Hermes",()=>{close();actions.center();});
        center.id="p3-center";
        right.append(center,node("p","p3-settings-note","Стрелки перемещают карту, + и − меняют зум."));
      }
      if (category==="generation") generation(right);
      spread.append(left,right);
    }
    function syncSettings() {
      for (const [key,{input,kind,output,suffix}] of widgets) {
        const value=model.preferences?.[key];
        if (kind==="switch") input.checked=Boolean(value);
        else if (known(value) && document.activeElement!==input) input.value=String(value);
        if (output) output.textContent=number(known(value)?Number(value):input.valueAsNumber)+suffix;
      }
      const value=model.generation || {};
      for (const [key,element] of generationWidgets) {
        if (key==="preview") element.disabled=Boolean(value.busy)||value.canPreview===false;
        else if (key==="undo") element.disabled=Boolean(value.busy)||!value.canUndo;
        else if (key==="threshold") {
          if (document.activeElement!==element) element.value=String(value.threshold ?? 5);
        } else if (key==="proof") {
          element.textContent=known(value.d) ? (value.proven?"Минимум доказан":"Лучшая найденная оценка") : "Оценка готовится";
        } else element.textContent=number(value[key]);
      }
    }
    function renderBook(focus=false) {
      spread.replaceChildren();
      widgets.clear();
      generationWidgets.clear();
      dialog.dataset.view=view;
      dialog.dataset.mobilePage=mobileOptions?"options":"categories";
      back.hidden=view==="contents";
      back.textContent=compact.matches && mobileOptions ? "← Категории" : "← Содержание";
      if (view==="contents") contents();
      else settings();
      syncSettings();
      if (focus) focusPage();
    }
    function focusPage() {
      const target=view==="contents" ? spread.querySelector("button.p3-toc-link")
        : compact.matches && !mobileOptions ? spread.querySelector(".p3-category-leaf button")
        : spread.querySelector(".p3-options-leaf input,.p3-options-leaf select,.p3-options-leaf button");
      (target || (back.hidden ? closeButton : back)).focus();
    }
    function backtrack() {
      if (view==="contents") {close();return;}
      if (compact.matches && mobileOptions) mobileOptions=false;
      else view="contents";
      renderBook(true);
    }
    function open(section="contents") {
      if (!dialog.open) restoreFocus=document.activeElement;
      if (section==="contents" || section==="settings") {
        view=section;
        mobileOptions=false;
      } else if (groups.some(([id])=>id===section)) {
        view="settings";
        category=section;
        mobileOptions=true;
      }
      renderBook(false);
      if (!dialog.open) {
        dialog.showModal();
        openBook=true;
        opener.setAttribute("aria-expanded","true");
        scroll.inert=true;
        actions.blocked?.(true);
      }
      focusPage();
    }
    function closed() {
      if (!openBook || dialog.open) return;
      openBook=false;
      opener.setAttribute("aria-expanded","false");
      scroll.inert=false;
      actions.blocked?.(false);
      const target=restoreFocus?.isConnected && restoreFocus!==document.body ? restoreFocus : opener;
      target.focus({preventScroll:true});
      restoreFocus=null;
    }
    function close() {
      if (!dialog.open) return;
      dialog.close();
      closed();
    }
    function update(next) {
      const before=model;
      model=next || {};
      applyUI();
      renderScroll();
      if (dialog.open && view==="contents" && JSON.stringify(before.chapters)!==JSON.stringify(model.chapters)) {
        renderBook();
      } else syncSettings();
    }
    function keyScroll(event) {
      if (!["ArrowUp","ArrowDown","Home","End"].includes(event.key)) return;
      event.preventDefault();
      suppressClick=false;
      setScrollLevel(event.key==="Home"?1:event.key==="End"?3:level+(event.key==="ArrowUp"?1:-1));
    }
    const mediaChange=()=>{applyUI();if(dialog.open) renderBook();};
    dialog.addEventListener("cancel",event=>{event.preventDefault();backtrack();});
    dialog.addEventListener("close",closed);
    handle.addEventListener("keydown",keyScroll);
    handle.addEventListener("pointerdown",event=>{
      clearTimeout(gestureTimer);
      suppressClick=false;
      if (event.pointerType!=="touch") return;
      gesture={id:event.pointerId,y:event.clientY};
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointerup",event=>{
      if (gesture?.id!==event.pointerId) return;
      const dy=event.clientY-gesture.y;
      gesture=null;
      if (Math.abs(dy)<20) return;
      suppressClick=true;
      setScrollLevel(level+(dy<0?1:-1));
      gestureTimer=setTimeout(()=>{suppressClick=false;},320);
    });
    handle.addEventListener("pointercancel",()=>{gesture=null;suppressClick=false;});
    compact.addEventListener("change",mediaChange);
    reduceMotion.addEventListener("change",mediaChange);
    renderScroll();
    return {
      update,open,close,setScrollLevel,
      get isOpen() {return dialog.open;},
      get scrollLevel() {return level;},
      dispose() {
        close();
        clearTimeout(gestureTimer);
        compact.removeEventListener("change",mediaChange);
        reduceMotion.removeEventListener("change",mediaChange);
        shell.remove();
      },
    };
  }

  globalThis.CitadelBook=Object.freeze({createCitadelBook});
})();
