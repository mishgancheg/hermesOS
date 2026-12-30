const main = document.querySelector('#workspace');
const clock = document.querySelector('#clock');
const status = document.querySelector('#connection');
const shellLocation = document.querySelector('#shell-location');
const shellTitle = document.querySelector('#shell-app-title');
const navigator = document.querySelector('#navigator');
const query = new URLSearchParams(location.search);
const selected = Number(query.get('story')) || 0;
const selectedPost = Number(query.get('post')) || 0;
const requestedApp = query.get('app');
const collection = query.get('collection') || 'main';
let newsSets = [];
const page = selected || selectedPost || requestedApp === 'preferences' ? 'news'
  : ['news','chats','settings','console','devils','playground','orbit','agents'].includes(requestedApp) ? requestedApp : 'home';
const apps = [
  ['news', 'Новости'],
  ['devils', 'Черти'],
  ['orbit', 'ORBIT'],
  ['playground', 'Playground'],
  ['chats', 'Чаты'],
  ['agents', 'Агенты'],
  ['settings', 'Настройки'],
  ['console', 'Консоль'],
];
const appTitle = apps.find(([app]) => app === page)?.[1];

function el(kind, attributes = {}, ...children) {
  const node = document.createElement(kind);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== null && value !== undefined) node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child);
  return node;
}

function heading(title, description, action) {
  const subpage = title !== appTitle;
  return el('div',{class:'heading',hidden:!subpage&&!description&&!action?'':null},
    el('div',{},subpage?el('h2',{class:'shell-subpage-title'},title):null,description?el('p',{},description):null),action);
}

function glyph(name) {
  const text = {settings:'⚙', console:'›_', devils:'♜', playground:'◈', orbit:'◎', agents:'♟'}[name] || '';
  return el('span',{class:'glyph glyph-'+name,'aria-hidden':'true'},text);
}

function tabs(label, entries) {
  return el('nav',{class:'tabs','aria-label':label},entries.map(([text, link, active]) =>
    el('a',{href:link,'aria-current':active?'page':null},text)));
}

function collectionLink(params={}) {
  const values = new URLSearchParams({app:'news',...(collection==='main'?{}:{collection}),...params});
  return '?' + values.toString();
}

function destinations() {
  const section = query.get('tab') || (query.has('archive')?'archive':query.get('sort')==='recent'?'feed':'top');
  const group = (name, links) => el('div',{class:'destination-group'},
    name ? el('strong',{},name) : null,
    links.map(([label,href,active])=>el('a',{href,'aria-current':active?'page':null},label)));
  return el('nav',{class:'destination-list','aria-label':'Разделы Workbench'},
    group(null,[['Главная','?app=home',page==='home'],
      ['Черти','?app=devils',page==='devils'],
      ['ORBIT','?app=orbit',page==='orbit'],
      ['Агенты','?app=agents',page==='agents'],
      ['Playground','?app=playground',page==='playground'],
      ['Настройки','?app=settings',page==='settings'],
      ['Консоль','?app=console',page==='console']]),
    group('Новости', [
      ['Топ',collectionLink(),page==='news'&&section==='top'&&!selected&&!selectedPost],
      ['Лента',collectionLink({tab:'feed'}),page==='news'&&section==='feed'&&!selected&&!selectedPost],
      ['Архив',collectionLink({archive:'1'}),page==='news'&&section==='archive'],
      ...[['Сборки','collections'],['Интересы','preferences'],['Глубина','depth'],['Автозапуск','schedule'],['Журнал','log']]
        .map(([label,tab])=>[label,collectionLink({tab}),page==='news'&&section===tab]),
    ]),
    group('Чаты', [
      ['Темы','?app=chats',page==='chats'&&!query.has('tab')],
      ...[['Источники','sources'],['Глубина','depth'],['Автозапуск','schedule'],['Журнал','log']]
        .map(([label,tab])=>[label,'?app=chats&tab='+tab,page==='chats'&&section===tab]),
    ]));
}

document.addEventListener('click',event=>{
  if(navigator.open && !navigator.contains(event.target)) navigator.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && navigator.open) {
    navigator.open=false;
    navigator.querySelector('summary').focus();
  }
});

function newsTabs(current) {
  const selector = el('select',{'aria-label':'Сборка новостей'},
    newsSets.map(item=>el('option',{value:item.id},item.title)));
  selector.value=collection;
  selector.onchange=()=>{
    location.href=href({app:'news',collection:selector.value,story:null,post:null,offset:null,
      tab:current==='archive'?null:current,archive:current==='archive'?'1':null});
  };
  const filters = {};
  if (current==='top' || current==='feed') {
    for (const key of ['q','tag','marked']) {
      if (query.has(key)) filters[key]=query.get(key);
    }
  }
  return el('div',{class:'collection-nav'},el('label',{},'Сборка',selector),
    tabs('Разделы новостей',[
      ['Топ',collectionLink(filters),current==='top'],
      ['Лента',collectionLink({tab:'feed',...filters}),current==='feed'],
      ['Архив',collectionLink({archive:'1'}),current==='archive'],
      ['Интересы',collectionLink({tab:'preferences'}),current==='preferences'],
      ['Глубина',collectionLink({tab:'depth'}),current==='depth'],
      ['Сборки',collectionLink({tab:'collections'}),current==='collections'],
      ['Автозапуск',collectionLink({tab:'schedule'}),current==='schedule'],
      ['Журнал',collectionLink({tab:'log'}),current==='log'],
    ]));
}

async function api(path, method = 'GET', body) {
  if(collection!=='main' && /^(?:state|feed|story|preferences|memory|archive|post|logs|run)(?:[/?]|$)/.test(path)
      && (page==='news'||(page==='console'&&query.get('module')!=='chats'))){
    path += (path.includes('?')?'&':'?')+'collection='+encodeURIComponent(collection);
  }
  const response = await fetch('api/' + path, {method, credentials:'same-origin',
    headers: body === undefined ? {} : {'Content-Type':'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)});
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw Object.assign(new Error(typeof data.detail === 'string' ? data.detail : 'Не удалось сохранить или загрузить данные'), {status:response.status});
  }
  return response.json();
}

let toastTimer;
function notify(msg) {
  const toast = document.querySelector('#toast');
  toast.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {toast.textContent = '';}, 4200);
}

function href(params = {}) {
  const next = new URLSearchParams(query);
  for (const [key, value] of Object.entries(params)) {
    if (value === '' || value === null || value === false) next.delete(key);
    else next.set(key, value);
  }
  return '?' + next.toString();
}

function date(raw, dateOnly = false) {
  if (!raw) return '—';
  const time = new Date(raw);
  if (Number.isNaN(time.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', dateOnly
    ? {day:'numeric', month:'short', timeZone:'Europe/Moscow'}
    : {hour:'2-digit', minute:'2-digit', timeZone:'Europe/Moscow'}).format(time);
}

function pill(text, className = 'pill') { return el('span',{class:className},text); }

function updateRating(badge, score) {
  badge.textContent=score+'/100';
  badge.dataset.rating=score>=99?'top':score>=70?'high':score>=50?'medium':'low';
}

function ratingBadge(score) {
  const badge=el('span',{class:'rating'});
  updateRating(badge,score);
  return badge;
}

function drawHome() {
  const tiles = apps.map(([app,name]) =>
    el('a',{class:'tile tile-'+app,href:'?app='+app},el('span',{class:'tile-icon'},glyph(app)),
      el('strong',{class:'tile-info'},name)));
  main.replaceChildren(el('section',{class:'desktop shell-home'},el('h1',{class:'shell-sr-only'},'Главная'),
    el('nav',{class:'apps','aria-label':'Приложения'},tiles)));
}

function tags(values) {
  return el('div',{class:'chips'},values.map(tag =>
    el('a',{class:'tag',href:href({app:'news',story:null,tag,offset:null})},'#'+tag)));
}

function validTelegram(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 't.me' ? parsed.href : null;
  } catch {return null;}
}

function source(name,url) {
  const link = validTelegram(url);
  return link ? el('a',{class:'source',href:link,target:'_blank',rel:'noopener noreferrer'},name) : el('span',{},name);
}

function newsCard(s) {
  return el('a',{class:'news-card',href:href({app:'news',story:s.id}),'aria-current':s.id===selected?'true':null},
    el('div',{class:'row'},ratingBadge(s.rating.score),el('time',{datetime:s.published},date(s.published,true)),
      el('span',{class:'muted'},s.channel_title),s.feedback===1?pill('Понравилось'):null),
    el('h2',{},s.headline),el('p',{},s.summary));
}

function drawStory(s, refreshFeed, listTab) {
  if (!s) return el('aside',{class:'panel empty'},'Выбери новость, чтобы открыть детали.');
  const liked = el('button',{type:'button','aria-pressed':String(s.feedback===1)},'Нравится');
  const disliked = el('button',{type:'button','aria-pressed':String(s.feedback===-1)},'Мимо');
  async function mark(value) {
    const next = value === s.feedback ? 0 : value;
    liked.disabled = disliked.disabled = true;
    try {
      await api('story/'+s.id+'/feedback','POST',{value:next});
      s.feedback = next;
      liked.setAttribute('aria-pressed',String(next===1));
      disliked.setAttribute('aria-pressed',String(next===-1));
      const current = await api('story/'+s.id);
      updateRating(rating,current.rating.score);
      breakdown.textContent = 'Базовая оценка '+current.rating.base+' · поправка интересов '+current.rating.adjustment;
      await refreshFeed();
      notify(next ? 'Предпочтения обновлены' : 'Отметка снята');
    } catch (error) { notify(error.message); }
    finally { liked.disabled = disliked.disabled = false; }
  }
  liked.onclick = () => mark(1);
  disliked.onclick = () => mark(-1);
  const rating = ratingBadge(s.rating.score);
  const breakdown = el('p',{class:'muted'},'Базовая оценка '+s.rating.base+' · поправка интересов '+s.rating.adjustment);
  const related = s.sources.length > 1 ? el('div',{},
    el('h3',{},'Публикации об этой истории'),
    ...s.sources.map(item => el('p',{},source(item.title,item.url)))) : null;
  const delivery = s.explanation_state === 'archived' ? 'Из истории' : s.explanation_state === 'sent' ? 'Отправлено' :
    ['uncertain','sending'].includes(s.original_state) || ['uncertain','sending'].includes(s.explanation_state)
      ? 'Доставка требует проверки' : 'Ожидает отправки';
  return el('article',{class:'panel story'},
    el('a',{class:'button mobile-back',href:href({story:null})},listTab==='feed'?'← К ленте':'← К топу'),
    el('div',{class:'row'},rating,pill(delivery),
      el('time',{datetime:s.published},date(s.published,true))),
    el('h2',{},s.headline),el('p',{},s.summary),tags(s.tags),
    el('h3',{},'Почему это может быть полезно'), el('p',{},s.usefulness),
    breakdown,
    el('div',{class:'actions'},liked,disliked,source('Открыть в Telegram',s.url)),
    s.metadata.attachment ? el('section',{},el('h3',{},'Вложение · '+s.metadata.attachment.name),
      el('p',{},s.metadata.attachment.description||s.metadata.attachment.note)) : null,
    el('h3',{},'Исходный пост'), el('p',{class:'full'},s.body || 'В публикации нет отдельного текста.'),
    el('p',{class:'muted'},[s.metadata.views==null?null:'Просмотров: '+s.metadata.views,
      s.metadata.forwards==null?null:'Пересылок: '+s.metadata.forwards,
      s.metadata.replies==null?null:'Ответов: '+s.metadata.replies].filter(Boolean).join(' · ')),
    related);
}

async function drawArchive() {
  const q = query.get('q') || '';
  const offset = Math.max(0,Number(query.get('offset'))||0);
  const [results,post] = await Promise.all([
    api('archive?'+new URLSearchParams({q,offset})),
    selectedPost ? api('post/'+selectedPost) : Promise.resolve(null),
  ]);
  const input = el('input',{type:'search',placeholder:'Поиск в архиве','aria-label':'Поиск в архиве',value:q});
  const form = el('form',{class:'filters'},input,el('button',{type:'submit'},'Найти'));
  form.onsubmit = (e) => {e.preventDefault(); location.href=href({q:input.value.trim(),offset:null});};
  const cards = results.items.map(p => el('a',{class:'news-card',href:href({post:p.id}),'aria-current':p.id===selectedPost?'true':null},
    el('div',{class:'row'},el('time',{datetime:p.published},date(p.published,true)),pill(p.title)),
    el('h2',{},p.excerpt.split('\n')[0].slice(0,140) || 'Публикация с медиа'),
    el('p',{},p.excerpt)));
  const list = el('section',{class:'list'},form,el('div',{class:'stack'},cards.length?cards:el('div',{class:'panel empty'},'Публикаций нет.')),
    el('div',{class:'actions'},
      offset ? el('a',{class:'button',href:href({offset:Math.max(0,offset-36)})},'← Назад') : null,
      offset+36<results.total ? el('a',{class:'button',href:href({offset:offset+36})},'Дальше →') : null));
  const article = post ? el('article',{class:'panel story'},
    el('a',{class:'button mobile-back',href:href({post:null})},'← К архиву'),el('h2',{},post.title),
    el('time',{datetime:post.published},date(post.published,true)),
    el('p',{class:'full'},post.body || 'В публикации нет отдельного текста.'),
    el('div',{class:'actions'},source('Открыть в Telegram',post.url),
      post.canonical ? el('a',{class:'button',href:collectionLink({story:post.canonical})},'Разбор истории') : null)) :
    el('aside',{class:'panel empty'},'Выбери публикацию из архива.');
  main.replaceChildren(heading('Новости',results.total+' публикаций · '+(newsSets.find(x=>x.id===collection)?.title||'Сборка')),newsTabs('archive'),
    el('div',{class:'layout'+(post?' has-story':'')},list,article));
}

async function drawNews() {
  if(query.get('archive')==='1' || selectedPost) return drawArchive();
  const q = query.get('q') || '', tag = query.get('tag') || '';
  const explicitSort = query.get('sort');
  const sort = ['recent','rating'].includes(explicitSort) ? explicitSort : query.get('tab')==='feed' ? 'recent' : 'rating';
  const current = sort==='recent' ? 'feed' : 'top';
  const marked = query.get('marked') === '1', offset = Math.max(0,Number(query.get('offset'))||0);
  const loadFeed = () => api('feed?'+new URLSearchParams({q,tag,sort,marked,offset}));
  const [results,s] = await Promise.all([
    loadFeed(),
    selected ? api('story/'+selected) : Promise.resolve(null),
  ]);
  const search = el('input',{type:'search',name:'q',placeholder:'Поиск по тексту и тегам','aria-label':'Поиск по новостям',value:q});
  const options = el('select',{'aria-label':'Сортировка'},
    el('option',{value:'recent'},'Сначала новые'),el('option',{value:'rating'},'По рейтингу'));
  options.value = sort;
  options.onchange = () => {
    location.href=href({app:'news',tab:options.value==='recent'?'feed':'top',sort:options.value,offset:null});
  };
  const form = el('form',{class:'filters'},search,el('button',{type:'submit'},'Найти'),options,
    el('a',{class:'button',href:href({app:'news',marked:marked?null:'1',offset:null})},marked?'Все новости':'Понравилось'),
    tag ? el('a',{class:'tag',href:href({tag:null,offset:null})},'#'+tag+' ×') : null);
  form.onsubmit = (e) => {e.preventDefault(); location.href=href({app:'news',q:search.value.trim(),offset:null});};
  const navigation = el('div',{class:'actions'}), cards = el('div',{class:'stack'});
  const summary = el('span');
  const collectionTitle = newsSets.find(x=>x.id===collection)?.title||'Сборка';
  function showFeed(data) {
    summary.textContent = data.total+' · '+collectionTitle;
    cards.replaceChildren(...(data.items.length?data.items.map(newsCard):
      [el('div',{class:'panel empty'},'По этому запросу ничего нет.')]));
    navigation.replaceChildren(...[
      offset ? el('a',{class:'button',href:href({offset:Math.max(0,offset-36)})},'← Назад') : null,
      offset+36<data.total ? el('a',{class:'button',href:href({offset:offset+36})},'Дальше →') : null,
    ].filter(Boolean));
  }
  showFeed(results);
  const list = el('section',{class:'list'},form,cards,navigation);
  main.replaceChildren(heading('Новости',summary),newsTabs(current),
    el('div',{class:'layout'+(s?' has-story':'')},list,drawStory(s,async()=>showFeed(await loadFeed()),current)));
}

function preferences(state) {
  const prefs = state.settings;
  const flags = el('input',{type:'checkbox'});
  flags.checked = prefs.send_enabled;
  const read = el('input',{type:'checkbox'});
  read.checked = prefs.read_enabled !== false;
  read.id = 'enable-reading';
  const gate = el('input',{type:'checkbox'});
  gate.checked = prefs.threshold!==null;
  const cutoff = el('input',{type:'number',min:0,max:100,value:prefs.threshold??60,'aria-label':'Порог оценки'});
  cutoff.disabled=!gate.checked;
  gate.onchange=()=>{cutoff.disabled=!gate.checked;};
  const notes = el('textarea',{maxlength:2000,placeholder:'Например, больше локальных моделей и инструментов для Hermes'});
  notes.value=prefs.notes;
  const weights = el('textarea',{placeholder:'hermes: 20\nреклама: -20','aria-label':'Веса тегов'});
  weights.value=Object.entries(prefs.topics).map(([k,v])=>k+': '+v).join('\n');
  const save = el('button',{type:'submit',class:'primary'},'Сохранить');
  const memory = Object.entries(state.memory);
  const clear=el('button',{type:'button'},'Сбросить оценки');
  clear.onclick=async()=>{if(!confirm('Сбросить все отметки «Нравится» и «Мимо»?'))return;
    try{await api('memory/reset','POST');notify('Оценки сброшены');await boot();}
    catch(error){notify(error.message);}};
  const form = el('form',{class:'panel fields'},
    el('h2',{},'Интересы'),el('label',{},'Что тебе особенно интересно',notes),
    el('label',{},'Ручной вес тегов',weights,el('small',{},'По одной строке: тег: вес от −40 до 40. Ручной вес имеет приоритет.')),
    el('h2',{},'Telegram'),el('label',{class:'switch-row',for:'enable-reading'},'Читать каналы сборки',read),
    el('label',{class:'switch-row',for:'enable-send'},'Отправлять новости в личку',flags),
    el('div',{class:'row'},gate,el('label',{for:'enable-gate'},'Включить порог'),cutoff),
    el('small',{},'Без порога Hermes отправляет каждую выделенную новость. С порогом отправляет истории с оценкой выше него.'),
    el('div',{},save));
  flags.id='enable-send'; gate.id='enable-gate';
  form.onsubmit=async event=>{
    event.preventDefault();
    let topics;
    try {
      topics=Object.fromEntries(weights.value.split('\n').filter(l=>l.trim()).map(line=>{
        const m=line.match(/^\s*([^:]+)\s*:\s*(-?\d+)\s*$/);
        if(!m || Math.abs(Number(m[2]))>40 || m[1].trim().length>35) throw new Error('Введи строки вида «hermes: 20».');
        return [m[1].trim().toLowerCase().replace(/^#/,'').trim(),Number(m[2])];
      }));
      save.disabled=true;
      await api('preferences','PUT',{topics,notes:notes.value,threshold:gate.checked?Number(cutoff.value):null,
        send_enabled:flags.checked,read_enabled:read.checked});
      notify('Настройки сохранены');
    } catch(error) { notify(error.message); }
    finally { save.disabled=false; }
  };
  main.replaceChildren(heading('Новости','Управление интересами и доставкой'),newsTabs('preferences'),
    el('div',{class:'layout'},form,el('aside',{class:'panel story'},el('h2',{},'Выученные интересы'),
      memory.length?el('div',{class:'chips'},memory.map(([tag,v])=>pill('#'+tag+' '+(v>0?'+':'')+v,'tag'))):el('p',{class:'muted'},'Появятся после первых отметок в новостях.'),
      memory.length?el('div',{class:'actions'},clear):null)));
}

function chatTabs(current) {
  return tabs('Разделы чатов',[
    ['Темы','?app=chats',current==='topics'],
    ['Источники','?app=chats&tab=sources',current==='sources'],
    ['Глубина','?app=chats&tab=depth',current==='depth'],
    ['Автозапуск','?app=chats&tab=schedule',current==='schedule'],
    ['Журнал','?app=chats&tab=log',current==='log'],
  ]);
}

async function schedulePage(application) {
  const endpoint='schedules/'+application;
  const state=await api(endpoint);
  const enabled=el('input',{type:'checkbox'});
  const interval=el('select',{},[1,2,3,4,6,8,12,24].map(h=>
    el('option',{value:h},h===1?'Каждый час':h===24?'Раз в сутки':`Каждые ${h} ч`)));
  const hour=el('input',{type:'number',min:0,max:23,required:''});
  const minute=el('input',{type:'number',min:0,max:59,required:''});
  const hourField=el('label',{},'Час запуска',hour);
  const info=el('p',{class:'muted',role:'status'});
  const save=el('button',{class:'primary',type:'submit'},'Сохранить расписание');
  const fields=el('fieldset',{class:'source-fieldset'},el('legend',{},'Расписание чертёнка'),
    el('label',{class:'switch-row'},'Автоматически запускать сбор',enabled),
    el('div',{class:'collection-grid'},el('label',{},'Частота',interval),hourField,el('label',{},'Минута запуска',minute)),
    el('div',{class:'actions'},save));
  const syncHour=()=>{hourField.hidden=interval.value!=='24';hour.disabled=hourField.hidden;};
  interval.onchange=syncHour;
  function show(settings) {
    fields.disabled=!settings.available;
    enabled.checked=settings.enabled;
    interval.value=String(settings.interval_hours);
    hour.value=String(settings.hour);
    minute.value=String(settings.minute);
    syncHour();
    info.textContent=settings.available
      ? 'Часовой пояс: '+settings.timezone+(settings.next_run?' · Следующий запуск: '+
        date(settings.next_run,true)+', '+date(settings.next_run)+' МСК':'')
      : 'Задание чертёнка ещё не подключено в Hermes.';
  }
  const form=el('form',{class:'panel fields'},fields,info);
  form.onsubmit=async event=>{
    event.preventDefault();save.disabled=true;
    try {
      show(await api(endpoint,'PUT',{enabled:enabled.checked,interval_hours:Number(interval.value),
        hour:Number(hour.value),minute:Number(minute.value)}));
      notify('Расписание сохранено');
    } catch(error) {notify(error.message);}
    finally {save.disabled=false;}
  };
  show(state);
  const news=application==='news';
  main.replaceChildren(heading(news?'Новости':'Чаты','Автозапуск сбора'),
    news?newsTabs('schedule'):chatTabs('schedule'),form);
}

function chatStateLabel(state) {
  return {sent:'Отправлено',pending:'Ожидает отправки',sending:'Отправляется',
    uncertain:'Доставка требует проверки',below:'Ниже порога',suppressed:'Ниже порога',skipped:'Пропущено',
    failed:'Ошибка доставки',disabled:'Отправка выключена'}[state] || state || '—';
}

function importantPoints(item) {
  if (!item.important?.length) return null;
  const link = validTelegram(item.link);
  return el('ul',{class:'important'},item.important.map(point => {
    const message = Number(point.message);
    const url = link && Number.isSafeInteger(message) && message > 0
      ? link.replace(/\/\d+\/?$/,'/'+message) : null;
    return el('li',{},point.text,url?source('Сообщение '+message,url):null);
  }));
}

function chatHistory(topic) {
  const result = el('div',{class:'history-list'});
  const details = el('details',{class:'history'},el('summary',{},'История сводок'),result);
  let loaded = false;
  details.ontoggle = async () => {
    if (!details.open || loaded) return;
    loaded = true;
    result.replaceChildren(el('p',{class:'muted',role:'status'},'Загружаем сводки…'));
    try {
      const {items} = await api('chats/history/'+encodeURIComponent(topic.chat));
      const previous = items.filter(item=>item.id!==topic.id);
      result.replaceChildren(...(previous.length?previous.map(item=>
        el('article',{class:'history-item'},
          el('div',{class:'row'},ratingBadge(item.importance),
            el('time',{datetime:item.updated_at},date(item.updated_at,true)),pill(chatStateLabel(item.notification_state))),
          el('p',{},item.summary),importantPoints(item)))
        : [el('p',{class:'muted'},'Предыдущих сводок нет.')]));
    } catch (error) {
      loaded = false;
      result.replaceChildren(el('p',{class:'error',role:'status'},error.message));
    }
  };
  return details;
}

function chatTopic(values) {
  const active = query.get('topic');
  const items = [...values.items].sort((a,b) => new Date(b.updated_at) - new Date(a.updated_at));
  const topic = items.find(item => String(item.id) === active);
  const cards = items.map(item => el('a',{class:'news-card',href:href({app:'chats',topic:item.id}),
      'aria-current':topic?.id===item.id?'true':null},
    el('div',{class:'row'},ratingBadge(item.importance),
      el('time',{datetime:item.updated_at},date(item.updated_at,true)),pill(chatStateLabel(item.notification_state))),
    el('h2',{},item.title),el('p',{},item.summary)));
  const content = topic ? el('article',{class:'panel story'},
    el('a',{class:'button mobile-back',href:'?app=chats'},'← К темам'),
    el('div',{class:'row'},ratingBadge(topic.importance),pill(chatStateLabel(topic.notification_state)),
      el('time',{datetime:topic.updated_at},date(topic.updated_at,true))),
    el('h2',{},topic.title),el('p',{class:'full'},topic.summary),
    topic.important?.length?el('h3',{},'Что важно'):null,importantPoints(topic),
    el('p',{class:'muted'},'Источников: '+topic.source_count),
    topic.link ? el('div',{class:'actions'},source('Открыть в Telegram',topic.link)) : null,
    topic.chat==null?null:chatHistory(topic))
    : el('div',{class:'panel empty'},'Выбери тему, чтобы открыть детали.');
  return el('div',{class:'layout'+(topic?' has-story':'')},
    el('section',{class:'stack list','aria-label':'Темы чатов'},cards.length?cards:
      el('div',{class:'panel empty'},'Тем пока нет.',el('a',{class:'button',href:'?app=chats&tab=sources'},'Настроить источники'))),
    content);
}

function chatSources(values) {
  const prefs = values.settings;
  const chosen = new Map(prefs.selected.map(id=>[Number(id),{
    paused: Boolean(prefs.overrides?.[id]?.paused),
    notify_threshold: prefs.overrides?.[id]?.notify_threshold ?? null,
    description: prefs.overrides?.[id]?.description || '', 
  }]));
  const known = new Map((values.sources||[]).map(item=>[Number(item.id),item]));
  let available = [], loading = true, catalogWarning = '', dirty = false, checking = false;
  const active = el('div',{class:'selected-sources'});
  const count = el('span',{class:'pill'});
  const catalogList = el('div',{class:'source-list'});
  const search = el('input',{type:'search',placeholder:'Найти чат', 'aria-label':'Найти чат'});
  const threshold = el('input',{type:'number',min:0,max:100,required:'',value:prefs.notify_threshold});
  const lookback = el('input',{type:'number',required:'',min:1,max:168,value:prefs.lookback_hours??24});
  const maxMessages = el('input',{type:'number',required:'',min:1,max:240,value:prefs.max_messages??120});
  const save = el('button',{type:'submit',class:'primary'},'Сохранить настройки');
  const checkButton = el('button',{type:'button'},'One-shot check');
  const result = el('div',{class:'check-result',role:'status','aria-live':'polite'});
  const labels = {group:'Группа',dm:'Личный чат'};
  let poll;

  function updateCheckButton() {
    checkButton.disabled = dirty || checking || ![...chosen.values()].some(p=>!p.paused);
    checkButton.textContent = checking ? 'Проверяем…' : 'One-shot check';
    checkButton.title = dirty ? 'Сначала сохрани настройки' : '';
  }
  function markDirty() {
    dirty = true;
    updateCheckButton();
  }

  function showSelected() {
    count.textContent = String(chosen.size);
    active.replaceChildren(...(chosen.size ? [...chosen.entries()].map(([id,options])=>{
      const item = known.get(id);
      const title = item?.title || 'Чат '+id;
      const pause = el('input',{type:'checkbox'});
      pause.checked = options.paused;
      pause.onchange = ()=>{ options.paused=pause.checked; markDirty(); };
      const cutoff = el('input',{type:'number',min:0,max:100,value:options.notify_threshold??'',
                                  placeholder:'Общий', 'aria-label':'Порог для '+title});
      cutoff.oninput=()=>{ options.notify_threshold=cutoff.value===''?null:Number(cutoff.value); markDirty(); };
      const description = el('textarea',{rows:3,maxlength:1000,placeholder:'Например, дедлайны проекта и прямые вопросы ко мне.',
                                            'aria-label':'Что искать в чате '+title});
      description.value=options.description;
      description.oninput=()=>{ options.description=description.value; markDirty(); };
      const remove = el('button',{type:'button',class:'small-button','aria-label':'Убрать '+title},'Убрать');
      remove.onclick=()=>{chosen.delete(id);markDirty();showSelected();showCatalog();};
      return el('article',{class:'selected-source'},
        el('div',{class:'selected-top'},el('div',{},el('strong',{},title),el('small',{class:'muted'},labels[item?.kind]||'Выбранный чат')),remove),
        el('div',{class:'source-config'},el('label',{class:'switch-row'},'На паузе',pause),
           el('label',{},'Порог этого чата',cutoff)),
        el('label',{class:'focus-field'},'Что искать',description,
          el('small',{class:'muted'},'Пустое поле оставляет общий отбор важных сообщений.')));
    }) : [el('p',{class:'muted'},'Добавь чаты из каталога ниже.')]));
    updateCheckButton();
  }

  function showCatalog() {
    const term = search.value.toLowerCase().trim();
    const filtered = available.filter(item=>!chosen.has(Number(item.id))&&item.title.toLowerCase().includes(term));
    catalogList.replaceChildren(...(catalogWarning?[el('p',{class:'muted'},catalogWarning)]:[]),
      ...(loading ? [el('p',{class:'muted'},'Загружаем каталог Telegram…')]
      : filtered.length ? filtered.map(item=>{
        const checkbox=el('input',{type:'checkbox','aria-label':'Выбрать '+item.title});
        checkbox.onchange=()=>{
          if (!checkbox.checked) return;
          const id=Number(item.id);
          if(chosen.size>=30){checkbox.checked=false;notify('Можно выбрать до 30 чатов');return;}
          chosen.set(id,{paused:false,notify_threshold:null,description:""});markDirty();showSelected();showCatalog();
          const added=active.lastElementChild?.querySelector('button');
          if (added) added.focus({preventScroll:true});
        };
        return el('label',{class:'source-row'},el('span',{},el('strong',{},item.title),
                  el('small',{class:'muted'},labels[item.kind]||'Чат')),checkbox);
      }) : [el('p',{class:'muted'},'Других чатов по этому запросу нет.')]));
  }
  search.oninput=showCatalog;
  api('chats/catalog').then(data=>{
    available=data.items;
    for(const item of available) known.set(Number(item.id),item);
    if(data.cached) catalogWarning='Показан последний доступный каталог Telegram.';
  }).catch(()=>{catalogWarning='Каталог сейчас недоступен. Сохранённые чаты можно настроить.';})
    .finally(()=>{loading=false;showCatalog();showSelected();});

  async function checkStatus() {
    try {
      const current = await api('chats/check');
      checking = current && ['queued','running'].includes(current.status);
      updateCheckButton();
      result.replaceChildren();
      if (!current) return;
      const states = {queued:'В очереди',running:'Идёт проверка',done:'Проверка завершена',
                      error:'Проверка завершилась с ошибкой',partial:'Часть чатов не проверена'};
      result.append(el('div',{class:'row'},pill(states[current.status]||current.status),
        current.finished_at?el('time',{datetime:current.finished_at},date(current.finished_at)):null));
      for(const row of current.result||[]) {
        const detail = row.status==='ok' ? ['Прочитано: '+row.count+' · важность ',ratingBadge(row.importance)]
          : [row.status==='empty'?'За период новых сообщений нет':row.message];
        result.append(el('p',{class:row.status==='error'?'error':''},el('strong',{},row.title), ' · ',detail));
      }
      if(checking) poll=setTimeout(checkStatus,2300);
    } catch(error) {
      checking=false;updateCheckButton();result.textContent=error.message;
    }
  }
  checkButton.onclick=async()=>{
    checking=true;updateCheckButton();
    try { await api('chats/check','POST'); clearTimeout(poll); await checkStatus(); }
    catch(error) { checking=false;updateCheckButton();notify(error.message); }
  };
  const form = el('form',{class:'fields panel'},
    el('h2',{},'Сбор переписок'),
    el('div',{class:'collection-grid'},
      el('label',{},'За сколько часов взять при первом сборе',lookback),
      el('label',{},'Не больше сообщений за запуск на чат',maxMessages),
      el('label',{},'Общий порог уведомлений',threshold)),
    el('section',{class:'plan-section'},el('div',{class:'row'},el('h2',{},'Выбранные чаты'),count),active),
    el('fieldset',{class:'source-fieldset'},el('legend',{},'Добавить из Telegram'),search,catalogList),
    el('div',{class:'actions'},save,checkButton),
    el('small',{},'One-shot проверяет сохранённые источники на локальной модели. Курсоры сбора и отправка в Telegram не затрагиваются.'),
    result);
  for(const field of [threshold,lookback,maxMessages]) field.oninput=markDirty;
  form.onsubmit=async e=>{
    e.preventDefault(); save.disabled=true;
    try {
      const settings = {selected:[...chosen.keys()],
        notify_threshold:Number(threshold.value),overrides:Object.fromEntries(chosen),
        lookback_hours:Number(lookback.value),max_messages:Number(maxMessages.value)};
      await api('chats/settings','PUT',settings);
      dirty=false;updateCheckButton();
      notify('Источники и настройки сбора сохранены');
    } catch (error) { notify(error.message); }
    finally { save.disabled=false; }
  };
  showSelected();showCatalog();checkStatus();
  return form;
}

async function drawChats() {
  const sourcesPage = query.get('tab') === 'sources';
  const values = await api('chats/state');
  main.replaceChildren(heading('Чаты',sourcesPage?'Чтение источников и уведомления':
    values.settings.enabled ? 'Отслеживание включено' : 'Отслеживание выключено'),
    chatTabs(sourcesPage?'sources':'topics'),sourcesPage?chatSources(values):chatTopic(values));
}

const levels = {low:'Быстрые задачи',medium:'Обычные задачи',hard:'Сложный анализ',decision:'Принятие решений'};
const modelApps = {news:'Новости',chats:'Чаты',dm:'Личные сообщения',chat_agents:'Чат-агенты'};
const stepNames = {
  collect:'Сбор', filter:'Первичный отбор', classify:'Классификация', rank:'Ранжирование',
  rerank:'Переранжирование', research:'Проверка', analyze:'Разбор', digest:'Подборка', deliver:'Доставка',
  summary:'Сводка', summarize:'Сводка', decision:'Решение', reply:'Ответ', chat:'Ответ',
  importance:'Оценка важности', extract:'Извлечение фактов', sentiment:'Тональность', deep:'Глубокий анализ',
  consolidate:'Объединение сводок',send_gate:'Решение об отправке',notify_gate:'Решение об уведомлении',intent:'Намерение',attachment:'Вложения',
};

function modelSelect(catalog,value,canInherit,level) {
  const select = el('select',canInherit?{}:{required:''});
  if (canInherit) select.append(el('option',{value:''},'Наследовать общую модель'));
  const choices = catalog.filter(item=>level==='decision'||item.kind==='llm'||!item.kind);
  for(const item of choices) select.append(el('option',{value:item.id},item.label||item.id));
  if(value&&!choices.some(item=>item.id===value)) select.append(el('option',{value},value));
  select.value=value||'';
  return select;
}

function attachmentPanel() {
  const file=el('input',{type:'file',required:'',accept:'image/*,.pdf,.docx,.xlsx,.pptx,.odt,.ods,.odp,.txt,.csv,.tsv,.md,.json'});
  const app=el('select',{},el('option',{value:'dm'},'Личные сообщения'),
    el('option',{value:'news'},'Новости'),el('option',{value:'chats'},'Чаты'));
  const question=el('input',{type:'text',maxlength:1000,placeholder:'Например, что важно на этом скриншоте?'});
  const submit=el('button',{type:'submit'},'Разобрать локально');
  const output=el('p',{class:'full',role:'status','aria-live':'polite'});
  const form=el('form',{class:'panel fields attachment-test'},el('h2',{},'Проверка вложения'),
    el('p',{class:'muted'},'До 10 МБ на файл. Изображения, PDF, документы, таблицы и текст.'),
    el('label',{},'Модель приложения',app),el('label',{},'Файл',file),
    el('label',{},'Вопрос к файлу (необязательно)',question),el('div',{},submit),output);
  form.onsubmit=async event=>{
    event.preventDefault();
    const item=file.files[0];
    if(!item) return;
    if(item.size>10000000){output.textContent='Файл больше 10 МБ.';return;}
    submit.disabled=true;
    output.textContent='Локальная модель разбирает вложение…';
    try {
      const params=new URLSearchParams({name:item.name,app:app.value,question:question.value.trim()});
      const response=await fetch('api/attachment?'+params,{method:'POST',credentials:'same-origin',
        headers:{'Content-Type':item.type||'application/octet-stream'},body:item});
      const data=await response.json().catch(()=>({}));
      if(!response.ok) throw new Error(data.detail||'Не удалось разобрать файл.');
      output.textContent=data.summary;
    } catch(error){output.textContent=error.message;}
    finally{submit.disabled=false;}
  };
  return form;
}

async function modelSettings() {
  const {catalog,config,steps} = await api('models');
  const form = el('form',{class:'model-form'});
  const defaults = {};
  const appFields = {};
  const general = el('fieldset',{class:'panel model-panel'},el('legend',{},'Общие модели'));
  for(const [key,name] of Object.entries(levels)) {
    defaults[key]=modelSelect(catalog,config.defaults[key],false,key);
    general.append(el('label',{class:'model-field'},name,defaults[key]));
  }
  const dm = el('input',{type:'checkbox'});
  dm.checked=config.dm_enabled;
  const cards = Object.entries(modelApps).map(([name,label]) => {
    appFields[name]={};
    const group = el('fieldset',{class:'panel model-panel'},el('legend',{},label));
    if(name==='dm') group.append(el('label',{class:'switch-row'},'Обработка запросов Workbench в личке',dm));
    for (const [level,description] of Object.entries(levels)) {
      const select = modelSelect(catalog,config.apps[name]?.[level],true,level);
      appFields[name][level]=select;
      group.append(el('label',{class:'model-field'},description,select));
    }
    const routes = Object.entries(steps[name] || {});
    if(routes.length) group.append(el('dl',{class:'routes'},routes.map(([step,level])=>
      el('div',{},el('dt',{},stepNames[step]||step),el('dd',{},levels[level]||level)))));
    return group;
  });
  const save = el('button',{class:'primary',type:'submit'},'Сохранить модели');
  form.append(el('div',{class:'model-grid'},general,cards),el('div',{class:'actions'},save));
  form.onsubmit=async e=>{
    e.preventDefault();
    const selected = fields=>Object.fromEntries(Object.entries(fields).map(([key,select])=>[key,select.value]));
    const appValues = {};
    for(const [app,fields] of Object.entries(appFields)) {
      appValues[app] = Object.fromEntries(Object.entries(selected(fields)).filter(([,value])=>value));
    }
    save.disabled=true;
    try {
      await api('models','PUT',{defaults:selected(defaults),apps:appValues,dm_enabled:dm.checked});
      notify('Маршруты моделей сохранены');
    } catch(error) { notify(error.message); }
    finally { save.disabled=false; }
  };
  main.replaceChildren(heading('Настройки','Ключ доступа и маршруты моделей'),accessKeyPanel(),form,attachmentPanel());
}

function accessKeyPanel() {
  const mask = el('span',{id:'access-key-mask',role:'img','aria-label':'Ключ скрыт'},'••••••••••••');
  const feedback = el('p',{id:'access-key-feedback',role:'status','aria-live':'polite'});
  const copy = el('button',{id:'copy-access-key',type:'button','aria-describedby':feedback.id},'Копировать');
  copy.onclick = async () => {
    if (copy.getAttribute('aria-disabled') === 'true') return;
    const clipboard = window.navigator.clipboard;
    const canWriteItem = typeof clipboard?.write === 'function' && typeof window.ClipboardItem === 'function';
    if (!canWriteItem && typeof clipboard?.writeText !== 'function') {
      feedback.className = 'error';
      feedback.textContent = 'Буфер обмена недоступен в этом браузере.';
      return;
    }
    copy.setAttribute('aria-disabled','true');
    feedback.className = 'muted';
    feedback.textContent = 'Копируем ключ…';
    const key = api('settings/access-key','POST').then(result => {
      if (typeof result?.key !== 'string' || !result.key) throw new Error();
      return result.key;
    });
    try {
      if (canWriteItem) {
        const content = key.then(value => new Blob([value],{type:'text/plain'}));
        // Start the clipboard write within the click, before the network response arrives.
        const write = async () => clipboard.write([new window.ClipboardItem({'text/plain':content})]);
        await Promise.all([content,write()]);
      } else {
        await clipboard.writeText(await key);
      }
      feedback.textContent = 'Ключ скопирован.';
    } catch {
      feedback.className = 'error';
      feedback.textContent = 'Не удалось скопировать ключ. Повторите попытку.';
    } finally {
      copy.removeAttribute('aria-disabled');
    }
  };
  return el('section',{id:'access-key-panel',class:'panel access-key-panel','aria-labelledby':'access-key-title'},
    el('h2',{id:'access-key-title'},'Ключ доступа'),el('div',{class:'row'},mask,copy),feedback);
}

async function consolePage(module) {
  const chatLogs = module==='chats' || (!module && query.get('module') === 'chats');
  const prefix = chatLogs?'chats/':'';
  const start = el('button',{class:'primary'},'Собрать и разобрать');
  const log = el('section',{class:'panel',role:'region','aria-label':chatLogs?'Журнал чатов':'Журнал новостей'});
  async function refresh() {
    try {
      const events = await api(prefix+'logs');
      log.replaceChildren(...(events.length?events.map(e=>el('div',{class:'log'+(e.level==='error'?' error':'')},
        el('time',{datetime:e.at,title:new Date(e.at).toLocaleString('ru-RU')},date(e.at)),el('strong',{},e.stage),el('span',{},e.message)))
        : [el('div',{class:'empty'},'Запусков пока нет.')]));
    } catch(error){notify(error.message);}
  }
  start.onclick=async()=>{start.disabled=true;try{await api(prefix+'run','POST');notify('Обработка запущена');await refresh();}
    catch(error){notify(error.message);}finally{start.disabled=false;}};
  const refreshButton = el('button',{type:'button'},'Обновить');
  refreshButton.onclick = refresh;
  main.replaceChildren(heading(module==='news'?'Новости':module==='chats'?'Чаты':'Консоль','Ручной запуск без отправки'),
    module==='news'?newsTabs('log'):module==='chats'?chatTabs('log'):tabs('Журналы приложений',[
      ['Новости','?app=console&module=news',!chatLogs],
      ['Чаты','?app=console&module=chats',chatLogs],
    ]),
    el('div',{class:'console-actions'},start,refreshButton),log);
  await refresh();
  setInterval(()=>{if(!document.hidden) refresh();},4500);
}

function authPage() {
  const key=el('input',{type:'password',required:'',autocomplete:'current-password','aria-label':'Ключ доступа'});
  const submit=el('button',{class:'primary'},'Войти');
  const form=el('form',{},key,submit);
  form.onsubmit=async e=>{e.preventDefault();try{await api('login','POST',{key:key.value});await boot();}catch(error){notify(error.message);}};
  main.replaceChildren(el('section',{class:'panel auth'},el('h1',{},'Вход'),el('p',{class:'muted'},'Открой личную ссылку от Hermes или введи ключ доступа.'),form));
}

function connectionState(state, label) {
  status.dataset.state=state;
  status.firstElementChild.textContent=label;
}

async function boot() {
  try {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (fragment.has('key')) {
      history.replaceState(null,'',location.pathname+location.search);
      await api('login','POST',{key:fragment.get('key')});
    }
    const state=await api('state');
    connectionState('ready','Связь с Workbench установлена.');
    shellTitle.textContent=appTitle || '';
    shellLocation.hidden=!appTitle;
    document.title=appTitle?'HermesOS / '+appTitle:'HermesOS';
    navigator.querySelector('nav')?.remove();
    navigator.append(destinations());
    navigator.hidden=false;
    if(page==='news') {
      newsSets=(await api('news/collections')).items;
      const tab=query.get('tab');
      if(requestedApp==='preferences'||tab==='preferences') preferences(state);
      else if(tab==='collections'||tab==='depth') {
        const {drawNewsSets,drawNewsDepth}=await import('./news-sets.js');
        const draw=tab==='collections'?drawNewsSets:drawNewsDepth;
        await draw({api,el,notify,heading,main,tabs:newsTabs(tab),collection});
      } else if(tab==='log') await consolePage('news');
      else if(tab==='schedule') await schedulePage('news');
      else await drawNews();
    }
    else if(page==='chats'&&query.get('tab')==='depth') {
      const {drawChatHistory}=await import('./chat-history.js');
      await drawChatHistory({api,el,notify,heading,main,tabs:chatTabs('depth')});
    }
    else if(page==='chats'&&query.get('tab')==='log') await consolePage('chats');
    else if(page==='chats'&&query.get('tab')==='schedule') await schedulePage('chats');
    else if(page==='chats') await drawChats();
    else if(page==='devils') {
      document.head.append(el('link',{rel:'stylesheet',href:'assets/devils.css'}));
      const {drawCitadel,drawDevils}=await import('./devils.js');
      document.body.classList.add('game-mode');
      const release=query.has('task') ? null : await api('devils/citadel').catch(()=>null);
      const citadelActive=release?.active===true;
      const nav=destinations();
      if(citadelActive&&query.get('view')!=='estate') drawCitadel({main,el,nav});
      else await drawDevils({main,api,el,notify,nav,citadelActive});
    }
    else if(page==='agents') {
      document.body.classList.add('agents-mode');
      const {drawAgents}=await import('./agents.js');
      await drawAgents({main,api,el,notify,heading,date});
    }
    else if(page==='orbit') {
      document.head.append(el('link',{rel:'stylesheet',href:'assets/orbit/orbit.css'}));
      document.body.classList.add('orbit-mode');
      for (const script of ['adapter', 'layout', 'renderer', 'orbit']) {
        await import(`./orbit/${script}.js`);
      }
      const session = globalThis.Orbit.mount(main, {
        readSnapshot: async ({signal} = {}) => {
          const response = await fetch('api/orbit/projection', {signal, credentials:'same-origin', cache:'no-store'});
          if (!response.ok) throw new Error('Телеметрия Workbench недоступна');
          return response.json();
        },
        notify,
        createWorker: () => new Worker(new URL('./orbit/layout-worker.js', import.meta.url)),
      });
      window.addEventListener('pagehide', () => session?.dispose(), {once:true});
      window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    }
    else if(page==='playground') {
      const stylesheet = 'assets/playground.css';
      if (!document.querySelector(`link[href="${stylesheet}"]`)) {
        document.head.append(el('link',{rel:'stylesheet',href:stylesheet}));
      }
      const {drawPlayground}=await import('./playground.js');
      await drawPlayground({root:main,api,notify});
    }
    else if(page==='settings') await modelSettings();
    else if(page==='console') await consolePage();
    else drawHome();
  } catch(error) {
    document.body.classList.remove('game-mode');
    document.body.classList.remove('orbit-mode');
    document.body.classList.remove('agents-mode');
    if(error.status===401){
      navigator.hidden=true;
      shellLocation.hidden=true;
      document.title='HermesOS / Вход';
      connectionState('signed-out','Требуется вход в Workbench.');
      authPage();
      return;
    }
    connectionState('error','Не удалось подключиться к Workbench.');
    main.replaceChildren(el('div',{class:'panel empty'},error.message));
  }
}
function tick(){clock.textContent=date(new Date().toISOString())+' МСК';}
tick();setInterval(tick,20000);
boot();
