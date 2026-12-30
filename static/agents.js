export async function drawAgents({main, api, el, notify, heading, date}) {
  const list = el('div', {class:'agent-list'});
  const message = el('p', {role:'status'});
  const intervals = [1,2,3,4,6,8,12,24];

  function scheduleFields(schedule = {}) {
    const interval = el('select', {}, intervals.map(value =>
      el('option', {value}, value === 24 ? 'Ежедневно' : 'Каждые ' + value + ' ч.')));
    interval.value = intervals.includes(schedule.interval_hours) ? schedule.interval_hours : 1;
    const hour = el('input', {type:'number', min:0, max:23, required:'', value:schedule.hour ?? 0});
    const minute = el('input', {type:'number', min:0, max:59, required:'', value:schedule.minute ?? 0});
    const hourLabel = el('label', {}, 'Час (МСК)', hour);
    const update = () => { hourLabel.hidden = Number(interval.value) !== 24; };
    interval.onchange = update;
    update();
    return {
      fields: el('div', {class:'agent-schedule'}, el('label', {}, 'Интервал', interval),
        hourLabel, el('label', {}, 'Минута', minute)),
      values: () => ({interval_hours:Number(interval.value), hour:Number(hour.value), minute:Number(minute.value)})
    };
  }

  async function action(control, operation, success) {
    control.disabled = true;
    message.textContent = 'Выполняется…';
    try {
      await operation();
      message.textContent = success;
      notify(success);
      await refresh();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      control.disabled = false;
    }
  }

  function card(agent) {
    const path = 'agents/' + encodeURIComponent(agent.id);
    const info = el('dl', {class:'agent-info'});
    const field = (label, value) => info.append(el('dt', {}, label), el('dd', {}, String(value ?? '—')));
    field('Расписание', agent.schedule.expression || '—');
    field('Состояние', agent.enabled ? 'Активен' : agent.paused ? 'На паузе' : 'Отключён');
    field('Следующий запуск', date(agent.next_run_at));
    field('Последний запуск', date(agent.last_run_at));
    field('Статус запуска', agent.last_status);
    field('Доставка', agent.deliver);
    if (agent.settings) {
      const cfg = agent.settings;
      field('Сбор переписок', cfg.enabled ? 'Включён' : 'Отключён');
      field('Выбранные чаты', cfg.sources.map(item => item.title).join(', ') || 'Нет');
      field('Порог важности', cfg.notify_threshold ?? 'Отключён');
      field('Окно просмотра', cfg.lookback_hours + ' ч.');
      field('Лимит сообщений', cfg.max_messages);
      field('Интервал сбора', cfg.interval_hours + ' ч., минута ' + cfg.minute);
      field('Настройки чатов', Object.entries(cfg.overrides).map(([id, value]) =>
        (cfg.sources.find(item => String(item.id) === id)?.title || id) + ' — ' + JSON.stringify(value)).join('\n') || 'Нет');
    }
    const panel = el('article', {class:'panel agent-card'}, el('h2', {}, agent.name || agent.id),
      el('p', {class:'agent-meta'}, agent.id + ' · ' + (agent.telegram_agent ? 'Telegram · ' : '') +
        (agent.managed ? 'Управляемый агент' : 'Только просмотр')), info);
    if (agent.prompt || agent.script) panel.append(el('details', {}, el('summary', {}, 'Промпт / скрипт'),
      el('p', {class:'agent-prompt'}, agent.prompt || agent.script)));
    if (agent.managed) {
      const schedule = scheduleFields(agent.schedule);
      const save = el('button', {type:'submit'}, 'Сохранить расписание');
      const form = el('form', {class:'fields'}, schedule.fields, save);
      form.onsubmit = event => {
        event.preventDefault();
        action(save, () => api(path + '/schedule', 'PUT', schedule.values()), 'Расписание сохранено');
      };
      const toggle = el('button', {type:'button'}, agent.enabled ? 'Пауза' : 'Возобновить');
      toggle.onclick = () => action(toggle, () => api(path + '/toggle', 'POST'), 'Состояние изменено');
      const run = el('button', {type:'button'}, 'Запустить сейчас');
      run.onclick = () => action(run, () => api(path + '/run', 'POST'), 'Запуск принят Hermes');
      const remove = el('button', {type:'button'}, 'Удалить');
      remove.onclick = () => {
        if (confirm('Удалить агента «' + agent.name + '»?')) {
          action(remove, () => api(path, 'DELETE'), 'Агент удалён');
        }
      };
      panel.append(form, el('div', {class:'actions'}, toggle, run, remove));
    }
    return panel;
  }

  async function refresh() {
    const {items} = await api('agents');
    const agents = await Promise.all(items.map(item => item.id === 'a72211851670'
      ? api('agents/' + item.id) : item));
    list.replaceChildren(...agents.map(card));
  }

  const name = el('input', {required:'', maxlength:200});
  const prompt = el('textarea', {required:'', maxlength:20000});
  const schedule = scheduleFields();
  const deliver = el('select', {}, el('option', {value:'local'}, 'Локально'));
  const load = el('button', {type:'button'}, 'Загрузить чаты Telegram');
  const catalogStatus = el('p', {role:'status'});
  load.onclick = async () => {
    load.disabled = true;
    catalogStatus.textContent = 'Загрузка…';
    try {
      const {items} = await api('chats/catalog');
      deliver.replaceChildren(el('option', {value:'local'}, 'Локально'),
        ...items.map(item => el('option', {value:'telegram:' + item.id}, item.title)));
      catalogStatus.textContent = 'Чаты загружены';
    } catch (error) {
      catalogStatus.textContent = error.message;
    } finally {
      load.disabled = false;
    }
  };
  const submit = el('button', {type:'submit'}, 'Создать агента');
  const form = el('form', {class:'panel fields agent-create'}, el('h2', {}, 'Новый агент'),
    el('label', {}, 'Имя', name), el('label', {}, 'Промпт', prompt), schedule.fields,
    el('label', {}, 'Доставка', deliver), load, catalogStatus, submit);
  form.onsubmit = event => {
    event.preventDefault();
    action(submit, async () => {
      await api('agents', 'POST', {name:name.value, prompt:prompt.value,
        deliver:deliver.value, ...schedule.values()});
      name.value = "";
      prompt.value = "";
      deliver.value = "local";
    }, 'Агент создан');
  };
  const reload = el('button', {type:'button'}, 'Обновить');
  reload.onclick = () => action(reload, async () => {}, 'Список обновлён');
  const body = el('div', {});
  const chatTab = el('button', {type:'button'}, 'Чат-агенты');
  const cronTab = el('button', {type:'button'}, 'Задачи по расписанию');
  const openChat = async () => {
    chatTab.disabled = true;
    cronTab.disabled = false;
    const {drawChatAgents} = await import('./chat-agents.js');
    await drawChatAgents({container:body, api, el, notify});
  };
  chatTab.onclick = () => openChat().catch(error => notify(error.message));
  cronTab.onclick = async () => {
    cronTab.disabled = true;
    chatTab.disabled = false;
    body.replaceChildren(reload, message, list, form);
    try { await refresh(); } catch (error) { notify(error.message); }
  };
  main.replaceChildren(heading('Агенты', 'Чат-агенты и задачи Hermes'),
    el('div', {class:'actions'}, chatTab, cronTab), body);
  await openChat();
}
