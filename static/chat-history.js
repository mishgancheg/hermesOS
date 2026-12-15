const API = 'chats/history-depth';
const MAX_DEPTH = 120;

function date(value) {
  if (!value) return 'Нет даты';
  return new Intl.DateTimeFormat('ru-RU', {
    day:'numeric', month:'long', year:'numeric', hour:'2-digit',
    minute:'2-digit', timeZone:'Europe/Moscow',
  }).format(new Date(value)) + ' МСК';
}

function depthInput(el, value, label, inherit = false) {
  return el('input', {
    type:'number', inputmode:'numeric', min:1, max:MAX_DEPTH, step:1,
    required:inherit?null:'', value:value??'', 'aria-label':label,
    placeholder:inherit?'Общая глубина':null,
  });
}

export async function drawChatHistory({api,el,notify,heading,main,tabs}) {
  let state = await api(API);
  const title = heading('Глубина чтения', 'История выбранных чатов');
  const overall = el('p',{class:'muted'});
  const live = el('div',{role:'status','aria-live':'polite',class:'muted'});
  const recent = el('ul',{class:'history-list'});
  const sources = el('div',{class:'selected-sources'});
  const depth = depthInput(el,state.settings.depth,'Сообщений за один шаг');
  const runAll = el('button',{type:'button',class:'primary'},'Прочитать более ранние сообщения');
  const save = el('button',{type:'submit'},'Сохранить глубину');
  const sourceControls = new Map();
  let timer, loading = false;
  const form = el('form',{class:'panel fields'},
    el('div',{},el('h2',{},'Настройки шага'),overall),
    el('label',{},'Сообщений за один шаг на чат',depth),
    el('p',{class:'muted'},'Пустая настройка чата наследует общий лимит. Исторический блок сохраняется без уведомлений в Telegram.'),
    el('div',{class:'actions'},save,runAll),
    el('div',{},live,recent),
    el('h2',{},'Выбранные чаты'),sources);
  main.replaceChildren(title,...(tabs?[tabs]:[]),form);

  function describe() {
    overall.textContent = 'Самое старое прочитанное сообщение: ' + date(state.oldest_at);
    const run = state.last_run;
    const running = run && ['queued','running'].includes(run.status);
    const states = {
      queued:'Шаг поставлен в очередь',running:'Читаю более ранние сообщения…',
      done:'Шаг завершён',partial:'Часть чатов не обработана',error:'Не удалось завершить шаг',
    };
    live.textContent = run ? states[run.status] || '' : '';
    recent.replaceChildren(...(run?.result||[]).map(r=>{
      const source=state.sources.find(s=>s.id===r.chat);
      const detail=r.message || (r.exhausted && !r.count
        ? 'достигнуто начало чата'
        : 'прочитано сообщений: '+(r.count||0));
      return el('li',{},(r.title||source?.title||'История')+' · '+detail);
    }));
    runAll.disabled = loading || !!running || !state.sources.some(s=>!s.paused && !s.exhausted);
    save.disabled = loading;
    for (const [id, control] of sourceControls) {
      const row = state.sources.find(s=>s.id===id);
      if (!row) continue;
      control.date.textContent = 'Самое старое сообщение: '+date(row.oldest_at);
      control.status.textContent = row.paused?'На паузе':row.exhausted?'Достигнуто начало чата':'';
      control.button.disabled = loading || !!running || row.paused || row.exhausted;
    }
    clearTimeout(timer);
    if (running) timer = setTimeout(refresh,2300);
  }

  async function refresh() {
    try { state=await api(API); describe(); }
    catch (error) {
      notify(error.message);
      if (['queued','running'].includes(state.last_run?.status)) timer=setTimeout(refresh,5000);
    }
  }

  async function saveDepth() {
    if (!form.reportValidity()) return false;
    const overrides={};
    for (const [id,{input}] of sourceControls) {
      if(input.value!=='') overrides[id]=Number(input.value);
    }
    await api(API,'PUT',{depth:Number(depth.value),overrides});
    return true;
  }

  async function job(id) {
    if (loading) return;
    loading=true;describe();
    try {
      if (!await saveDepth()) return;
      const run=await api('chats/backfill','POST',id===undefined?{}:{chat_id:id});
      state.last_run={id:run.id,status:'queued',result:[]};
      describe();
      await refresh();
    } catch (error) { notify(error.message); }
    finally { loading=false;describe(); }
  }

  form.onsubmit=async event=>{
    event.preventDefault();
    loading=true;describe();
    try {
      if (await saveDepth()) { notify('Глубина чтения сохранена'); await refresh(); }
    } catch (error) { notify(error.message); }
    finally { loading=false;describe(); }
  };

  runAll.onclick=()=>job();
  const selected=new URLSearchParams(location.search).get('chat_id');
  for(const row of state.sources) {
    const input=depthInput(el,state.settings.overrides[row.id],'Глубина чата '+row.title,true);
    const oldest=el('small',{class:'muted'});
    const status=el('span',{class:'pill'});
    const button=el('button',{type:'button','aria-label':'Читать раньше: '+row.title},'Читать раньше');
    button.onclick=()=>job(row.id);
    sourceControls.set(row.id,{input,date:oldest,status,button});
    const card=el('article',{class:'selected-source'},
      el('div',{class:'selected-top'},el('div',{},el('strong',{},row.title),oldest),status),
      el('div',{class:'source-config'},el('label',{},'Свой лимит сообщений',input),el('div',{class:'actions'},button)));
    if (String(row.id)===selected) sources.prepend(card);
    else sources.append(card);
  }
  if (!state.sources.length) sources.append(el('p',{class:'muted'},'Добавь чаты в разделе «Источники».'));
  describe();
}
