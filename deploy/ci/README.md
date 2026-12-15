# CI и обновление Workbench

GitHub Actions проверяет каждый push и pull request в Ubuntu с изолированной базой. Серверный таймер самостоятельно проверяет main. Он обновляет приложение только после успешного push-запуска `.github/workflows/ci.yml` для того же commit SHA. Публикация ветки и настройка репозитория выполняются владельцем.

## Подключение сервера

Условия: Linux, systemd user, git, Node 22, Python 3.11/3.12, curl, flock и read-only доступ checkout к origin. Для приватного репозитория нужен токен GitHub с правом читать Actions. SSH host key GitHub проверяется обычными настройками пользователя. Состояние и секреты Workbench должны находиться вне выпуска.

1. Проверь `npm run check` и что GitHub Actions включён в репозитории. Выполни первый push ветки main и дождись успешного CI.
2. Создай `~/.config/hermes-workbench/deploy.env` с правами 600:

```ini
WORKBENCH_REPOSITORY=/absolute/path/to/checkout
WORKBENCH_DEPLOY_ROOT=/absolute/path/to/releases-root
WORKBENCH_PYTHON=/absolute/path/to/venv/bin/python
WORKBENCH_GITHUB_REPOSITORY=owner/repository
WORKBENCH_DEPLOY_BRANCH=main
WORKBENCH_SERVICE=hermes-workbench.service
WORKBENCH_HEALTH_URL=http://127.0.0.1:8793/
# Для приватного репозитория также WORKBENCH_GITHUB_TOKEN, только чтение Actions.
```

3. Размести `deploy.sh`, `update.sh`, `verify-check.py` в `~/.local/lib/hermes-workbench/`; файлы должны принадлежать владельцу сервиса. В systemd unit приложения используй `WorkingDirectory=<WORKBENCH_DEPLOY_ROOT>/current` и стабильный Python вне выпусков. Укажи постоянные переменные приложения и отдельный `WORKBENCH_STATE` в unit или в его EnvironmentFile. Подключи необходимые зависимости к venv заранее. Перенос unit требует проверки конфигурации конкретной установки.
4. Первый выпуск: вызови `update.sh` от владельца приложения. Проверь приложение и журнал, затем установи `workbench-update.service` и `workbench-update.timer` в `~/.config/systemd/user/`, выполни `systemctl --user daemon-reload` и `systemctl --user enable --now workbench-update.timer`.

Каждый новый SHA экспортируется через `git archive` в отдельную папку, проходит `npm run check`, после чего символическая ссылка `current` переключается атомарно. После перезапуска проверяются главная страница и закрытые GET-маршруты новостей, чатов, настроек моделей и «Чертей». Запросы к этим API без ключа должны вернуть HTTP 401. Чтобы проверять прокси, укажи в `WORKBENCH_HEALTH_URL` базовый URL с префиксом `/agent-desk/`. При ошибке перезапуска или HTTP-проверки восстанавливается предыдущая ссылка. Историю выпусков и базу приложение не удаляет.

Для отката выполни `deploy.sh <полный SHA>` от владельца сервиса. Это ручная операция; автоматический таймер снова выберет main, поэтому при необходимости останови таймер. Журнал: `journalctl --user -u workbench-update.service -f`. Изолированная проверка сценария без systemd и Telegram: `deploy/ci/test-deploy.sh`.
