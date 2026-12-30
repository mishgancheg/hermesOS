const statusNames = {
  not_invited:'Не приглашён', queued:'В очереди', inviting:'Проверяется', member:'Участник группы',
  unknown:'Исход не подтверждён', failed:'Не удалось', disabled:'Остановлен', starting:'Запуск',
  ready:'Готов к ответам', error:'Ошибка', blocked:'Остановлен из-за ошибки'
};
const errors = {
  INVALID_CONFIGURATION:'Проверьте поля и соответствие токена ID бота.', INVALID_CONFIRMATION:'Подтверждение устарело.',
  AGENT_BUSY:'Сначала остановите агента или дождитесь операции.', INVITE_REQUIRED:'Сначала подтвердите участие бота в группе.',
  MEMBERSHIP_CHECK_REQUIRED:'Проверьте участие бота в группе перед новым приглашением.', SESSION_BUSY:'Telegram-клиент занят. Повторите вручную.',
  AUTH_REQUIRED:'Нужен авторизованный подключённый аккаунт Telegram.', CHAT_ADMIN_REQUIRED:'У аккаунта нет права приглашать участников.',
  INVALID_GROUP:'Указанный чат не является группой.', BOT_GROUPS_BLOCKED:'В BotFather отключено добавление бота в группы.',
  USER_PRIVACY_RESTRICTED:'Telegram ограничил приглашение.', FLOOD_WAIT:'Telegram временно ограничил запросы.',
  TOKEN_INVALID:'Проверьте токен в BotFather.', TOKEN_CONSUMER_CONFLICT:'Этот бот уже используется другим агентом или процессом.',
  BOT_IDENTITY_MISMATCH:'ID и имя бота не совпадают.', TELEGRAM_UNAVAILABLE:'Telegram недоступен. Проверьте подключение.',
  BOT_PRIVACY_MODE:'Для всех сообщений выключите Group Privacy в BotFather и заново добавьте бота в группу.',
  BOT_FORBIDDEN:'Telegram запретил операцию. Проверьте участие бота и право отправлять сообщения.',
  BOT_BAD_REQUEST:'Telegram отклонил параметры операции. Проверьте ID группы и доступ к ней.',
  BOT_UNAVAILABLE:'Bot API недоступен.', MODEL_UNAVAILABLE:'Проверьте маршрутизацию локальной модели.',
  REPLY_UNCONFIRMED:'Отправка ответа не подтверждена.', LOCAL_STATE_UNAVAILABLE:'Хранилище недоступно.'
};
const explanation = code => code ? `${errors[code] || 'Ошибка операции.'} (${code})` : '';
const timestamp = seconds => new Date(seconds * 1000).toLocaleString('ru-RU');

export async function drawChatAgents({container, api, el, notify}) {
  const list = el('div', {class:'agent-list'});
  const status = el('p', {role:'status'});
  let editing = null;
  const name = el('input', {required:'', maxlength:200});
  const prompt = el('textarea', {required:'', maxlength:20000, rows:5});
  const username = el('input', {required:'', placeholder:'@example_bot'});
  const botId = el('input', {required:'', inputmode:'numeric', pattern:'[0-9]+'});
  const groupId = el('input', {required:'', inputmode:'numeric', pattern:'-[0-9]+'});
  const catalog = el('select', {hidden:''});
  const loadGroups = el('button', {type:'button'}, 'Загрузить группы из Telegram');
  loadGroups.onclick = async () => {
    if (!confirm('Загрузить список групп подключённого аккаунта Telegram?')) return;
    loadGroups.disabled = true;
    try {
      const {items} = await api('chat-agents/catalog', 'POST');
      catalog.replaceChildren(el('option', {value:''}, 'Выберите группу'),
        ...items.map(group => el('option', {value:group.id}, group.title)));
      catalog.hidden = false;
      status.textContent = 'Группы загружены';
    } catch (error) { status.textContent = explanation(error.message); }
    finally { loadGroups.disabled = false; }
  };
  catalog.onchange = () => { if (catalog.value) groupId.value = catalog.value; };
  const token = el('input', {type:'password', autocomplete:'new-password', placeholder:'Токен из BotFather'});
  const senders = el('input', {placeholder:'123456789, 987654321'});
  const trigger = el('select', {}, el('option', {value:'mention'}, 'Упоминание или ответ боту'),
    el('option', {value:'all'}, 'Все сообщения, доступные боту'));
  const formHeading = el('h2', {}, 'Новый чат-агент');
  const save = el('button', {type:'submit', class:'primary'}, 'Сохранить агента');
  const clear = el('button', {type:'button'}, 'Новый агент');
  const form = el('form', {class:'panel fields agent-create'}, formHeading,
    el('p', {}, 'Создайте отдельного бота через @BotFather и укажите его токен, имя и числовой ID. Для каждого агента нужен отдельный бот, который не запущен в другом процессе.'),
    el('label', {}, 'Имя агента', name), el('label', {}, 'Роль и инструкции', prompt),
    el('label', {}, 'Имя бота Telegram', username), el('label', {}, 'ID бота', botId),
    el('label', {}, 'Токен бота', token), el('label', {}, 'ID группы Telegram (со знаком минус)', groupId), loadGroups, catalog,
    el('label', {}, 'Когда отвечать', trigger),
    el('p', {}, 'Для режима всех сообщений отключите Group Privacy у бота в BotFather. ID группы можно указать вручную или выбрать из каталога чатов Workbench.'), el('label', {}, 'Разрешённые ID участников через запятую (пусто — все)', senders),
    el('p', {}, 'Агент получает только новые сообщения указанной группы и использует локальную модель. После сохранения подтвердите приглашение и включите ответы.'),
    el('div', {class:'actions'}, save, clear));

  function fill(row = null) {
    editing = row?.id || null;
    formHeading.textContent = row ? 'Настроить чат-агента' : 'Новый чат-агент';
    name.value = row?.name || '';
    prompt.value = row?.prompt || '';
    username.value = row ? '@' + row.username : '';
    botId.value = row?.bot_id || '';
    groupId.value = row?.group_id || '';
    token.value = '';
    token.required = !row?.token_configured;
    token.placeholder = row?.token_configured ? 'Сохранён, можно заменить' : 'Токен из BotFather';
    trigger.value = row?.trigger || 'mention';
    senders.value = row?.senders.join(', ') || '';
  }
  fill();
  clear.onclick = () => fill();

  async function action(button, operation, label) {
    button.disabled = true;
    status.textContent = 'Выполняется…';
    try {
      await operation();
      status.textContent = label;
      notify(label);
      await refresh();
    } catch (error) {
      status.textContent = explanation(error.message);
    } finally { button.disabled = false; }
  }

  form.onsubmit = event => {
    event.preventDefault();
    const senderIds = senders.value.trim() ? senders.value.split(',').map(value => value.trim()) : [];
    if (senderIds.some(value => !/^\d+$/.test(value))) {
      status.textContent = 'ID участников должны быть числами.';
      return;
    }
    action(save, async () => {
      const path = editing ? 'chat-agents/' + editing : 'chat-agents';
      const data = {name:name.value, prompt:prompt.value, username:username.value,
        bot_id:botId.value, group_id:groupId.value, senders:senderIds, trigger:trigger.value, token:token.value};
      await api(path, editing ? 'PUT' : 'POST', data);
      fill();
    }, 'Конфигурация сохранена');
  };

  function card(row) {
    const path = 'chat-agents/' + row.id;
    const pending = ['queued','inviting'].includes(row.invitation.state);
    const busy = row.enabled || pending;
    const invitation = row.invitation;
    const info = el('dl', {class:'agent-info'});
    const field = (label, value) => info.append(el('dt', {}, label), el('dd', {}, String(value ?? '—')));
    field('Бот', '@' + row.username + ' · ' + row.bot_id);
    field('Группа', row.group_id);
    field('Участие в группе', statusNames[invitation.state] || invitation.state);
    field('Работа агента', statusNames[row.runtime.state] || row.runtime.state);
    field('Режим', row.trigger === 'mention' ? 'Упоминание / ответ' : 'Все доступные сообщения');
    field('Участники', row.senders.join(', ') || 'Все');
    field('Токен', row.token_configured ? 'Сохранён' : 'Требуется');
    if (invitation.at) field('Последняя проверка участия', timestamp(invitation.at));
    if (row.runtime.at) field('Последняя проверка агента', timestamp(row.runtime.at));
    if (invitation.stage) field('Этап приглашения', {verify:'Проверка',invite:'Приглашение',membership:'Участие'}[invitation.stage]);
    if (invitation.code) field('Приглашение', explanation(invitation.code));
    if (row.runtime.code) field('Работа агента', explanation(row.runtime.code));
    if (row.last_reply?.state) {
      const states = {confirmed:'Отправлен', unconfirmed:'Не подтверждён', failed:'Не отправлен'};
      field('Последний ответ', `${states[row.last_reply.state] || row.last_reply.state} · ${timestamp(row.last_reply.at)}`);
      if (row.last_reply.code) field('Ошибка ответа', explanation(row.last_reply.code));
    }
    if (invitation.retry_after || row.runtime.retry_after) field('Повтор через', (invitation.retry_after || row.runtime.retry_after) + ' сек.');
    const edit = el('button', {type:'button'}, 'Настроить');
    edit.disabled = busy || invitation.state === 'unknown';
    edit.onclick = () => { fill(row); form.scrollIntoView({block:'nearest'}); name.focus(); };
    const invite = el('button', {type:'button'}, 'Пригласить в группу');
    invite.disabled = busy || ['member','unknown'].includes(invitation.state);
    invite.onclick = () => {
      if (!confirm('Пригласить @' + row.username + ' (ID ' + row.bot_id + ') в группу ' + row.group_id + ' через подключённый аккаунт Telegram?')) return;
      const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join('');
      action(invite, () => api(path + '/invite', 'POST', {username:'@' + row.username, bot_id:row.bot_id,
        group_id:row.group_id, operation_id:operationId}), 'Приглашение поставлено в очередь');
    };
    const check = el('button', {type:'button'}, 'Проверить участие');
    check.disabled = busy;
    check.onclick = () => {
      if (confirm('Проверить участие @' + row.username + ' в группе ' + row.group_id + ' через подключённый аккаунт?'))
        action(check, () => api(path + '/membership', 'POST'), 'Проверка поставлена в очередь');
    };
    const toggle = el('button', {type:'button'}, row.enabled ? 'Остановить ответы' : 'Включить ответы');
    toggle.disabled = pending || (!row.enabled && invitation.state !== 'member');
    toggle.onclick = () => {
      if (!row.enabled && !confirm('Запустить бота в указанной группе? Он будет отвечать на новые сообщения по выбранным правилам.')) return;
      action(toggle, () => api(path + (row.enabled ? '/pause' : '/activate'), 'POST'), row.enabled ? 'Агент остановлен' : 'Агент включён');
    };
    const remove = el('button', {type:'button'}, 'Удалить конфигурацию');
    remove.disabled = busy || invitation.state === 'unknown';
    remove.onclick = () => {
      if (confirm('Удалить конфигурацию и токен агента «' + row.name + '»? Бот останется в Telegram-группе.'))
        action(remove, () => api(path, 'DELETE'), 'Конфигурация удалена');
    };
    return el('article', {class:'panel agent-card'}, el('h2', {}, row.name), info,
      el('details', {}, el('summary', {}, 'Роль'), el('p', {class:'agent-prompt'}, row.prompt)),
      el('div', {class:'actions'}, edit, invite, check, toggle, remove));
  }
  async function refresh() {
    const {items} = await api('chat-agents');
    list.replaceChildren(...items.map(card));
  }
  const reload = el('button', {type:'button'}, 'Обновить статус');
  reload.onclick = () => action(reload, async () => {}, 'Статус обновлён');
  container.replaceChildren(el('div', {class:'actions'}, reload), status, list, form);
  await refresh();
}
