# DarkTalk: handoff для обновления клиентской части

Документ описывает текущий серверный контракт для клиента DarkTalk. Базовый
HTTP API находится под `/chat/api/`; WebSocket URL находятся под `/ws/`.

## Что нужно сделать в клиенте

1. В списке чатов отображать чат с `chat_type: "bot"` как чат с ботом.
2. Использовать `chat.bot.name` и `chat.bot.avatar`, а не искать собеседника
   среди участников: в бот-чате участник — сам пользователь.
3. Для bot-сообщений использовать `message.sender_bot`, когда `message.sender`
   равен `null`.
4. Добавить явное действие «Запустить» для бота. Оно вызывает endpoint
   `/bots/{bot_id}/start/`; сервер сам создаёт чат и сообщение `/start`.
5. Если у `chat.bot.web_app_url` есть значение, показывать действие открытия
   WebApp. Перед открытием запросить одноразовый `launch_url` и открыть его в
   WebView или браузере.
6. Не передавать API-ключ бота в клиент или WebApp. Он используется только
   процессом бота для Bot API.

## Авторизация клиентских запросов

Для HTTP API используйте токен устройства пользователя:

```http
Authorization: Token <device_token>
```

Это требуется для запуска/остановки бота, чатов и получения WebApp launch URL.
Нативный клиент не должен использовать авторизацию `Bot`: она предназначена
только для серверного процесса бота.

## Чаты и запуск бота

### Получить список чатов

```http
GET /chat/api/chats/
Authorization: Token <device_token>
```

Для бот-чата запись содержит, в частности:

```json
{
  "id": 517,
  "chat_type": "bot",
  "title": "Помощник",
  "bot": {
    "id": 23,
    "bot_id": "helperbot",
    "name": "Помощник",
    "description": "Описание бота",
    "avatar": "/media/chat/bot_avatars/helper.png",
    "web_app_url": "https://example.com/app"
  },
  "participants": []
}
```

У `participants` в реальном ответе может быть текущий пользователь; бот не
является объектом `DarkAccount`. Для отображения карточки используйте `bot`,
`title` и `avatar`. Описание бота находится в `bot.description`.

### Явно запустить бота

```http
POST /chat/api/bots/helperbot/start/
Authorization: Token <device_token>
```

Тело не требуется. Ответ `201`:

```json
{
  "status": "success",
  "chat_id": 517,
  "bot": {
    "id": 23,
    "bot_id": "helperbot",
    "name": "Помощник",
    "description": "Описание бота",
    "avatar": "/media/chat/bot_avatars/helper.png",
    "web_app_url": "https://example.com/app"
  }
}
```

Сервер создаёт чат, добавляет в очередь боту сообщение `/start` и возвращает
`chat_id`. Если пользователь уже запускал этого бота и затем остановил его,
повторный запуск активирует прежний чат и снова отправляет `/start`.

### Переписка

После запуска используются обычные endpoints и WebSocket чата:

- `GET /chat/api/chats/{chat_id}/messages/`
- `POST /chat/api/messages/create/` с `{"chat_id": 517, "text": "Привет"}`
- WebSocket `/ws/chat/{chat_id}/` с событием `send_message`

В обычном сообщении поле `sender` содержит пользователя. В сообщении от бота
`sender` равен `null`, а `sender_bot` содержит публичные данные бота:

```json
{
  "id": 901,
  "chat_id": 517,
  "sender": null,
  "sender_bot": {
    "id": 23,
    "bot_id": "helperbot",
    "name": "Помощник",
    "description": "Описание бота",
    "avatar": "/media/chat/bot_avatars/helper.png",
    "web_app_url": "https://example.com/app"
  },
  "text": "Здравствуйте!"
}
```

`sender_bot` добавляется только к сообщениям ботов. Клиенту следует
использовать `sender_bot.name` и `sender_bot.avatar` вместо fallback «неизвестный
отправитель».

Бот-чат персональный: добавление участников через обычный API вернёт `400`.
После остановки чат перестанет быть доступен пользователю.

### Остановить бота

```http
POST /chat/api/bots/helperbot/stop/
Authorization: Token <device_token>
```

Ответ `200`: `{"status": "success", "chat_id": 517}`. После этого сервер
отзывает доступ к чату, а бот не может отправлять новые сообщения или получать
обновления для этой переписки. В клиенте удалите чат из активного списка или
обновите список чатов.

## WebSocket

- `/ws/chats/` — личный поток событий пользователя.
- `/ws/chat/{chat_id}/` — события выбранного чата.
- Для подключения используйте `Authorization: Token <device_token>`.
- После запуска сервер посылает `chat_created` и `message_created`.
- Новые сообщения ботов приходят как `message_created`; отображение автора
  определяется по `message.sender_bot`.

Ответ `/start` уже содержит `chat_id`, поэтому клиент может открыть чат по
ответу API, не дожидаясь WebSocket-события. Порядок событий запуска не следует
использовать как источник идентификатора чата.

## Открытие WebApp

У бота должен быть задан `web_app_url`. Публичный сайт должен использовать
HTTPS; для локальной разработки разрешены `localhost` и `127.0.0.1`.

Перед открытием WebApp:

```http
POST /chat/api/bots/23/webapp/launch/
Authorization: Token <device_token>
```

Ответ:

```json
{"launch_url": "https://example.com/app#darktalk_launch_token=<one-time-token>"}
```

Откройте весь `launch_url` как есть. Не удаляйте fragment и не пытайтесь
сформировать токен на клиенте.

На странице WebApp должен быть подключён SDK:

```html
<script src="https://<darktalk-host>/chat/api/webapp.js"></script>
<script>
  DarkTalkWebApp.init().then(function (context) {
    // context.user, context.chat_id, context.bot
  });
</script>
```

`init()` возвращает Promise с объектом:

```json
{
  "user": {
    "id": 42,
    "username": "alice",
    "first_name": "Алиса",
    "last_name": "",
    "date_of_birth": "2000-01-02",
    "info": "О себе",
    "avatar": "https://<darktalk-host>/media/avatars/42/photo.png"
  },
  "chat_id": 517,
  "bot": {
    "id": 23,
    "bot_id": "helperbot",
    "name": "Помощник",
    "description": "Описание бота",
    "avatar": "https://<darktalk-host>/media/chat/bot_avatars/helper.png",
    "web_app_url": "https://example.com/app"
  }
}
```

Поля `date_of_birth`, `info`, `avatar` могут быть `null`. Аватар пользователя
передаётся только при настройке его доступа `all`; `authenticated` и `nobody`
не раскрываются WebApp.

Launch token:

- действителен 5 минут и принимается один раз;
- связан с конкретными пользователем, ботом и чатом;
- принимается только с origin, настроенного в `web_app_url`;
- удаляется SDK из адресной строки после начала обмена;
- не является API-ключом бота и не заменяет токен устройства в клиенте.

При ошибке авторизации WebApp попросите пользователя повторно открыть
приложение из активного чата, чтобы клиент запросил новый `launch_url`.

## Bot API — только для серверного процесса бота

Клиенту мессенджера не нужно обращаться к этим endpoints. Они нужны коду
самого бота:

```http
Authorization: Bot <bot_api_key>
GET /chat/api/bots/api/updates/?offset=0&limit=50
POST /chat/api/bots/api/send-message/
Content-Type: application/json

{"chat_id": 517, "text": "Ответ"}
```

Каждое обновление содержит `update_id` и `message` (`message_id`, `chat_id`,
`from`, `text`, `date`). Сохраняйте `next_offset` и передавайте его следующим
запросом. Bot API возвращает только переписки пользователей, которые запустили
именно этого бота. Длина текста ответа ограничена 4096 символами.

### Три способа доставки обновлений

Владелец выбирает `delivery_mode` при создании/редактировании бота:
`polling`, `websocket` или `webhook`. Одновременно работает только выбранный
способ.

- **Polling**: `GET /chat/api/bots/api/updates/?offset=0&limit=50`.
  Подтверждайте обработанное обновление через
  `POST /chat/api/bots/api/updates/ack/` с `{"update_id": 123}`. Подтверждённые
  обновления не возвращаются снова.
- **WebSocket**: подключение к `/ws/bot/` с заголовком
  `Authorization: Bot <bot_api_key>`. При подключении можно передать
  `?offset=<last_update_id>`. Сервер отправляет
  `{"type":"update","update":{...}}`. Клиентские события:
  `{"type":"send_message","chat_id":517,"text":"Ответ"}`,
  `{"type":"mark_read","chat_id":517,"message_id":901}` и
  `{"type":"ack_update","update_id":123}`.
- **Webhook**: сервер делает прямой POST на `webhook_url` с JSON
  `{"type":"update","update":{...}}`. Заголовок `X-DarkTalk-Signature` содержит
  `sha256=<hex>`, где подпись — HMAC-SHA256 тела запроса с API-ключом бота.
  Доставка выполняется без очереди повторов; обработчик должен быстро принять
  запрос и отвечать кодом 2xx.

Обновления имеют `update_type: "message"` либо `"message_read"`. Если бот
успешно отметил входящее пользовательское сообщение прочитанным, это сообщение
исключается из последующих polling-ответов. При чтении пользователем сообщения
бота для бота создаётся обновление `message_read`.

### Группы и статусы прочтения

Участие ботов хранится отдельно от списка пользовательских участников чата.
Добавить бота может активный администратор/владелец группы, предварительно
запустивший бота:

```http
POST /chat/api/chats/517/bots/
Authorization: Token <device_token>
Content-Type: application/json

{"bot_id": "helperbot"}
```

Удаление бота из группы: `DELETE /chat/api/chats/517/bots/23/` (где `23` —
внутренний ID бота). Сервер создаёт обновления для участников группы только
если они отдельно запустили этого бота. Чтобы бот мог писать в группу, он
должен быть добавлен в неё и каждый активный пользователь группы должен
запустить именно его; иначе API вернёт `403 USER_HAS_NOT_STARTED_BOT`.

Отметить сообщение как прочитанное ботом:

```http
POST /chat/api/bots/api/messages/read/
Authorization: Bot <bot_api_key>
Content-Type: application/json

{"chat_id": 517, "message_id": 901}
```

В истории у сообщения появляется `bot_read_by: [{"bot_id": 23, "read_at": ...}]`;
пользователь получает WebSocket-событие `message_read` с `bot_id`. Поле
`read_by` по-прежнему содержит прочитавших пользователей. Новые bot-сообщения
имеют `sender: null` и `sender_bot` с публичной карточкой бота.

## Веб-страница управления ботами

Веб-страница `/chat/bots/` использует Django-сессию и CSRF-защиту. Она позволяет
владельцу создавать и редактировать ботов, задавать WebApp URL, выбирать
`delivery_mode`, настраивать webhook URL, загружать аватар, удалять ботов и
заменять ключ. Ключ показывается только после создания или замены; клиент
мессенджера не должен получать его из этой страницы.

## Серверные изменения и запуск

- Модели: `BotConversation`, `BotChatParticipant`, `BotUpdate`,
  `BotMessageRead`, `WebAppLaunch`; автор сообщения-бота — `Message.sender_bot`.
- REST/WebApp API: `chat/bot_api.py`.
- Информация о боте в чатах и `sender_bot`: `chat/views.py`,
  `chat/consumers.py`.
- WebApp SDK: `chat/webapp/darktalk-webapp.js`.
- Страница управления: `/chat/bots/`.
- Новые таблицы создаются при `python manage.py migrate --run-syncdb`.
- Локальный пример запуска находится в `local_bot/README.md`.
