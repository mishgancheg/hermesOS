/** The news app's collection and historical-reading settings. */
export async function drawNewsSets({api,el,notify,heading,main,tabs,collection}) {
  const {items}=await api('news/collections');
  const current=items.find(item=>item.id===collection)||items[0];
  const editor=el('section',{class:'panel fields'});
  const catalog=el('div',{class:'source-list'});
  const search=el('input',{type:'search',placeholder:'Поиск папки или канала','aria-label':'Поиск папки или канала'});
  const load=el('button',{type:'button'},'Открыть каталог Telegram');
  const name=el('input',{maxlength:80,required:''});
  const save=el('button',{type:'submit',class:'primary'},'Сохранить сборку');
  const chosen=el('div',{class:'chips'});
  const tabs2=el('div',{class:'actions'});
  const create=el('button',{type:'button'},'+ Новая сборка');
  let active=current.id;
  let records=new Map();
  let choices=[];

  function picked() {
    chosen.replaceChildren(...[...records].map(([key,item])=>{
      const button=el('button',{type:'button',class:'tag'},(item.kind==='folder'?'Папка · ':'')+item.title+' ×');
      button.onclick=()=>{records.delete(key);picked();catalogRows();};
      return button;
    }));
  }
  function catalogRows() {
    const term=search.value.toLowerCase().trim();
    catalog.replaceChildren(...choices.filter(c=>c.title.toLowerCase().includes(term)).map(item=>{
      const key=item.kind+':'+item.id;
      const check=el('input',{type:'checkbox'});
      check.checked=records.has(key);
      check.onchange=()=>{
        if(check.checked) records.set(key,{kind:item.kind,id:item.id,title:item.title});
        else records.delete(key);
        picked();
      };
      return el('label',{class:'source-row'},el('span',{},el('strong',{},item.title),
        el('small',{class:'muted'},item.kind==='folder'?'Папка':'Канал')),check);
    }));
  }
  function set(item) {
    active=item?.id||null;
    name.value=item?.title||'';
    records=new Map((item?.sources||[]).map(s=>[s.kind+':'+s.id,s]));
    picked();catalogRows();
    for(const node of tabs2.querySelectorAll('button[data-collection]')) {
      node.setAttribute('aria-pressed',String(node.dataset.collection===active));
    }
  }
  for(const item of items) {
    const button=el('button',{type:'button','data-collection':item.id},item.title);
    button.onclick=()=>set(item);
    tabs2.append(button);
  }
  tabs2.append(create);
  create.onclick=()=>{set(null);name.focus();};
  load.onclick=async()=>{
    load.disabled=true;
    try{
      const data=await api('news/catalog');
      choices=[...data.items].sort((a,b)=>a.kind===b.kind?a.title.localeCompare(b.title,'ru'):a.kind==='folder'?-1:1);
      catalogRows();
      search.focus();
    }catch(error){notify(error.message);}
    finally{load.disabled=false;}
  };
  search.oninput=catalogRows;
  const form=el('form',{class:'fields'},el('label',{},'Название сборки',name),
    el('div',{},el('h3',{},'Выбранные источники'),chosen),
    el('div',{class:'filters'},search,load),catalog,el('div',{class:'actions'},save));
  form.onsubmit=async event=>{
    event.preventDefault();
    if(!records.size){notify('Выбери папку или канал');return;}
    save.disabled=true;
    try{
      const path='news/collections'+(active?'/'+encodeURIComponent(active):'');
      const result=await api(path,active?'PUT':'POST',{title:name.value.trim(),sources:[...records.values()]});
      location.href='?app=news&tab=collections&collection='+encodeURIComponent(result.id);
    }catch(error){notify(error.message);save.disabled=false;}
  };
  editor.append(form);
  set(current);
  main.replaceChildren(heading('Новости','Папки и каналы по отдельным лентам'),tabs,tabs2,editor);
}

export async function drawNewsDepth({api,el,notify,heading,main,tabs,collection}) {
  const params='?collection='+encodeURIComponent(collection);
  let snapshot=await api('news/history-depth'+params);
  let dirty=false, poll;
  const depth=el('input',{type:'number',min:1,max:120,required:'',value:snapshot.settings.depth});
  const sources=el('div',{class:'stack'});
  const progress=el('div',{class:'check-result',role:'status','aria-live':'polite'});
  const older=el('button',{type:'button',class:'primary'},'Прочитать блок старше');
  const refresh=el('button',{type:'button'},'Обновить каналы');
  const save=el('button',{type:'submit'},'Сохранить глубину');
  const oldest=el('strong');
  const overrides=new Map(Object.entries(snapshot.settings.overrides));
  const when=raw=>raw?new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Moscow'}).format(new Date(raw)):'Ещё нет';
  const running=()=>['queued','running'].includes(snapshot.last_run?.status);
  let starting=false;
  function show() {
    older.disabled=running()||starting||!snapshot.sources.some(item=>!item.exhausted);
    oldest.textContent=when(snapshot.oldest_at);
    sources.replaceChildren(...(snapshot.sources.length?snapshot.sources.map(item=>{
      const depthInput=el('input',{type:'number',min:1,max:120,value:overrides.get(String(item.id))??'',
                                  placeholder:'Общая','aria-label':'Глубина для '+item.title});
      const step=el('button',{type:'button'},item.exhausted?'Начало истории':'Ещё назад');
      step.disabled=running()||starting||Boolean(item.exhausted);
      depthInput.oninput=()=>{
        if(depthInput.value==='') overrides.delete(String(item.id));
        else overrides.set(String(item.id),Number(depthInput.value));
        dirty=true;buttons();
      };
      step.onclick=()=>backfill(item.id);
      return el('article',{class:'selected-source'},el('div',{class:'selected-top'},
        el('div',{},el('strong',{},item.title),el('small',{class:'muted'},'Самое старое: '+when(item.oldest_at))),step),
        el('label',{},'Публикаций за шаг',depthInput));
    }):[el('p',{class:'muted'},'Обнови список каналов сборки для индивидуальных настроек.')]));
    progress.replaceChildren();
    const last=snapshot.last_run;
    if(last){
      progress.append(el('strong',{},({queued:'В очереди',running:'Читаем прошлые публикации…',
        done:'Блок прочитан',error:'Чтение не завершилось'})[last.status]||last.status));
      for(const row of last.result) progress.append(el('p',{class:row.status==='error'?'error':''},
        row.message||row.title+' · публикаций: '+row.count));
    }
  }
  function buttons(){
    older.disabled=running()||starting||!snapshot.sources.some(item=>!item.exhausted);
    for(const step of sources.querySelectorAll('button')) if(step.textContent==='Ещё назад') step.disabled=running()||starting;
  }
  async function update(){
    try{
      snapshot=await api('news/history-depth'+params);
      if(dirty) buttons(); else show();
      if(running()) poll=setTimeout(update,2500);
    }catch(error){
      notify(error.message);
      if(running()) poll=setTimeout(update,5000);
    }
  }
  async function saveDepth(){
    const activeOverrides=Object.fromEntries(snapshot.sources
      .map(item=>String(item.id)).filter(id=>overrides.has(id)).map(id=>[id,overrides.get(id)]));
    await api('news/history-depth'+params,'PUT',{depth:Number(depth.value),overrides:activeOverrides});
    dirty=false;
  }
  async function backfill(channel=null){
    if(!form.reportValidity()||starting||running())return;
    starting=true;buttons();
    try{
      if(dirty) await saveDepth();
      const {id}=await api('news/backfill'+params,'POST',{channel});
      snapshot.last_run={id,status:'queued',result:[]};
      show();
      clearTimeout(poll);
      await update();
    }catch(error){notify(error.message);}
    finally{starting=false;buttons();}
  }
  older.onclick=()=>backfill();
  depth.oninput=()=>{dirty=true;buttons();};
  refresh.onclick=async()=>{
    if(dirty){notify('Сначала сохрани настройки');return;}
    refresh.disabled=true;
    try{snapshot=await api('news/resolve'+params,'POST');show();}
    catch(error){notify(error.message);}
    finally{refresh.disabled=false;}
  };
  const form=el('form',{class:'panel fields'},el('div',{class:'row'},'Самое старое в сборке: ',oldest),
    el('label',{},'Общая глубина · публикаций за шаг',depth),
    el('div',{class:'actions'},save,refresh,older),sources,
    el('small',{},'Каждый шаг читает блок перед самым старым прочитанным постом. История пополняет ленту без рассылки.'),
    progress);
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;
    try{
      await saveDepth();
      await update();notify('Глубина сохранена');
    }catch(error){notify(error.message);}
    finally{save.disabled=false;}
  };
  main.replaceChildren(heading('Новости','Чтение истории выбранной сборки'),tabs,form);
  show();if(running())poll=setTimeout(update,2500);
}
