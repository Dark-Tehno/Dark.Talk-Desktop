# API управления ботами

> Боты могут звонить, принимать звонки и входить в групповые звонки через `/ws/bot/`: см. раздел «Боты в звонках» в `call/CALLS.md`.

Документ описывает REST API управления ботами и API, которым бот пользуется для получения событий и отправки сообщений.

## Общие сведения

- Базовый путь REST API: `/chat/api/`.
- Пользовательские запросы авторизуются токеном устройства:

  ```http
  Authorization: Token <device_token>
  ```

- Запросы к Bot API авторизуются секретным ключом бота:

  ```http
  Authorization: Bot <api_key>
  ```

- Для JSON-запросов используйте `Content-Type: application/json`. Для загрузки аватара при создании/изменении бота используйте `multipart/form-data`.
- Управление ботами и пользовательские действия с ними доступны только аутентифицированным пользователям с `bot_testing = true`. Без этого флага API возвращает `403` с сообщением `BOT_TESTING_REQUIRED`.
- Bot API ключ является секретом. Он возвращается только при создании бота и явном обновлении ключа; сохраните его на стороне бота и не помещайте в клиентское приложение.

## Управление ботами пользователем

### Получить список своих ботов

```http
GET /chat/api/bots/
Authorization: Token <device_token>
```

Ответ `200`:

```json
{
  "bots": [
    {
      "id": 12,
      "bot_id": "helperbot",
      "name": "Helper",
      "description": "Описание",
      "avatar": "/media/chat/bot_avatars/helper.png",
      "web_app_url": "https://example.com/app",
      "verified": false,
      "webhook_url": "",
      "delivery_mode": "polling"
    }
  ]
}
```

`avatar`, `web_app_url` и `webhook_url` могут быть пустыми. Список содержит только ботов текущего владельца.

### Создать бота

```http
POST /chat/api/bots/
Authorization: Token <device_token>
Content-Type: application/json
```

Тело:

```json
{
  "name": "Helper",
  "bot_id": "helperbot",
  "description": "Описание",
  "user_agreement": "",
  "web_app_url": "https://example.com/app",
  "webhook_url": "",
  "delivery_mode": "polling"
}
```

Поля:

| Поле | Обязательное | Описание |
|---|---:|---|
| `name` | да | Имя бота, максимум 150 символов. |
| `bot_id` | да | Уникальный идентификатор. Допустимы буквы, цифры и `_`; значение должно оканчиваться на `bot`. |
| `description` | нет | Описание. |
| `avatar` | нет | Файл аватара; передаётся как multipart. |
| `user_agreement` | нет | Текст пользовательского соглашения. |
| `web_app_url` | нет | URL веб-приложения. В production требуется HTTPS; HTTP разрешён для `localhost` и `127.0.0.1`. |
| `webhook_url` | нет | URL для режима webhook. В production требуется HTTPS; HTTP для localhost разрешён только при `DEBUG=True`. |
| `delivery_mode` | нет | `polling` (по умолчанию), `websocket` или `webhook`. Для `webhook` поле `webhook_url` обязательно. |

Ответ `201` включает объект бота и секретный ключ:

```json
{
  "bot": {
    "id": 12,
    "bot_id": "helperbot",
    "name": "Helper",
    "description": "Описание",
    "avatar": null,
    "web_app_url": "https://example.com/app",
    "verified": false,
    "webhook_url": "",
    "delivery_mode": "polling"
  },
  "api_key": "00000000-0000-0000-0000-000000000000"
}
```

Пример ключа выше условный. Фактический ключ нужно сохранить сразу: повторный `GET` его не возвращает.

### Получить, изменить или удалить своего бота

```http
GET    /chat/api/bots/{bot_pk}/
PATCH  /chat/api/bots/{bot_pk}/
DELETE /chat/api/bots/{bot_pk}/
```

Все операции требуют пользовательский токен и флаг `bot_testing`. Изменение принимает любое подмножество полей создания. Чужой бот возвращает `404`.

- `GET` и `PATCH`: `200` с объектом бота, без `api_key`.
- `DELETE`: `204 No Content`.

### Обновить API-ключ бота

```http
POST /chat/api/bots/{bot_pk}/rotate-key/
Authorization: Token <device_token>
```

Ответ `200`:

```json
{"api_key": "новый-секретный-ключ"}
```

Предыдущий ключ сразу становится недействительным. Действие доступно только владельцу.

## Чаты пользователя с ботом

### Начать или возобновить диалог

```http
POST /chat/api/bots/{bot_id}/start/
Authorization: Token <device_token>
```

Ответ `201`:

```json
{
  "status": "success",
  "chat_id": 45,
  "bot": {
    "id": 12,
    "bot_id": "helperbot",
    "name": "Helper",
    "description": "Описание",
    "avatar": null,
    "web_app_url": "https://example.com/app"
  }
}
```

Если диалог уже существует, он возобновляется с прежней историей. Каждый вызов `start` отправляет боту новое сообщение `/start`. Для просмотра чата и отправки сообщений пользователем используйте обычные chat endpoints, например:

```http
GET  /chat/api/chats/
GET  /chat/api/chats/{chat_id}/
GET  /chat/api/chats/{chat_id}/messages/
POST /chat/api/messages/create/
```

Пользовательское сообщение создаётся обычным endpoint с телом `{"chat_id": 45, "text": "Привет"}`.

### Остановить диалог

```http
POST /chat/api/bots/{bot_id}/stop/
Authorization: Token <device_token>
```

Ответ `200`:

```json
{"status": "success", "chat_id": 45}
```

Остановка деактивирует диалог и отзывает доступ к чату; история не удаляется. Неактивный диалог можно возобновить через `start`.

### Добавить бота в групповой чат

Пользователь должен быть владельцем или администратором группы, иметь активный диалог с ботом и `bot_testing = true`.

```http
POST /chat/api/chats/{chat_id}/bots/
Authorization: Token <device_token>
Content-Type: application/json
```

```json
{"bot_id": "helperbot"}
```

Ответ `201`:

```json
{"status": "success", "chat_id": 46, "bot": {"id": 12, "bot_id": "helperbot", "...": "..."}}
```

Удалить бота из группы:

```http
DELETE /chat/api/chats/{chat_id}/bots/{bot_pk}/
Authorization: Token <device_token>
```

Ответ `200`:

```json
{"status": "success", "chat_id": 46}
```

Чтобы бот мог отправлять сообщения в группу, все активные участники-люди должны иметь активный диалог с этим ботом и `bot_testing = true`.

## Bot API: polling

### Получить обновления

Используется, если `delivery_mode = "polling"`.

```http
GET /chat/api/bots/api/updates/?offset=0&limit=50
Authorization: Bot <api_key>
```

- `offset` — ID обновления, после которого запрашивать следующие; по умолчанию `0`.
- `limit` — число результатов от `1` до `100`; по умолчанию `50`.
- Отдаются только не подтверждённые обновления активных диалогов.
- Прочитанные ботом сообщения пользователей не включаются в выдачу.

Ответ `200`:

```json
{
  "updates": [
    {
      "update_id": 101,
      "update_type": "message",
      "message": {
        "message_id": 202,
        "chat_id": 45,
        "from": {
          "id": 7,
          "username": "alex",
          "first_name": "Alex",
          "last_name": "",
          "date_of_birth": null,
          "info": "",
          "avatar": null
        },
        "text": "Привет",
        "date": "2026-11-23T12:00:00Z"
      }
    }
  ],
  "next_offset": 101
}
```

`update_type`: `message` или `message_read`. Для `message_read` объект `message` описывает сообщение бота, которое прочитал пользователь.

Ответы с ошибками:

- `409 POLLING_NOT_ENABLED` — бот настроен на другой режим доставки.
- `400 INVALID_PAGINATION` — некорректный `offset` или `limit`.
- `401` — отсутствует или недействителен ключ.

### Подтвердить обновление

После обработки обновления подтвердите его, чтобы оно не пришло повторно:

```http
POST /chat/api/bots/api/updates/ack/
Authorization: Bot <api_key>
Content-Type: application/json
```

```json
{"update_id": 101}
```

Ответ `200`:

```json
{"status": "success", "update_id": 101}
```

Если ID некорректен, вернётся `400 INVALID_UPDATE_ID`; если обновление не найдено или уже недоступно — `404 UPDATE_NOT_FOUND`.

### Отправить сообщение

```http
POST /chat/api/bots/api/send-message/
Authorization: Bot <api_key>
Content-Type: application/json
```

Текстовое сообщение:

```json
{"chat_id": 45, "text": "Здравствуйте!"}
```

Для отправки файла, фотографии или голосового сообщения передавайте запрос как `multipart/form-data`. Поля:

| Поле | Обязательное | Описание |
|---|---:|---|
| `chat_id` | да | ID доступного боту чата. |
| `message_type` | да для медиа | `file`, `image` или `voice_message`. Для обычного текста можно не указывать; значение по умолчанию — `text`. |
| `attachment` | да для медиа | Загружаемый файл. |
| `text` | нет для медиа | Подпись/текст до 4096 символов. Для типа `text` это обязательное непустое поле. |

Пример загрузки фотографии:

```bash
curl -X POST "https://<host>/chat/api/bots/api/send-message/" \
  -H "Authorization: Bot <api_key>" \
  -F "chat_id=45" \
  -F "message_type=image" \
  -F "text=Подпись к фото" \
  -F "attachment=@photo.jpg;type=image/jpeg"
```

Для документа установите `message_type=file`, для голосовой записи — `message_type=voice_message`, и передайте соответствующий файл в `attachment`. Тип сообщения определяет клиентская сторона; сервер не проверяет, соответствует ли MIME-тип файла выбранному `message_type`.

Успешная отправка возвращает `201`:

```json
{"status": "success", "chat_id": 45, "message_id": 203}
```

Сообщение появляется в истории чата с заполненными `message_type`, `attachment`, `attachment_name` и `attachment_size`; в поле `text` передаётся подпись или пустая строка.

Ошибки: `400 INVALID_CHAT_ID`, `400 INVALID_MESSAGE_TYPE`, `400 INVALID_TEXT`, `400 ATTACHMENT_REQUIRED` или `400 ATTACHMENT_REQUIRES_MEDIA_MESSAGE_TYPE`. Чат без активного доступа бота возвращает `403 USER_HAS_NOT_STARTED_BOT`.

### Отметить пользовательское сообщение прочитанным

```http
POST /chat/api/bots/api/messages/read/
Authorization: Bot <api_key>
Content-Type: application/json
```

```json
{"chat_id": 45, "message_id": 202}
```

Ответ `200`:

```json
{"status": "success", "message_id": 202, "read_at": "2026-11-23T12:01:00Z"}
```

Для недоступного сообщения возвращается `404 MESSAGE_NOT_ACCESSIBLE`.

## Bot API: WebSocket

Используется вместо polling, если `delivery_mode = "websocket"`.

Подключение:

```text
wss://<host>/ws/bot/
Authorization: Bot <api_key>
```

При желании передайте `?offset=<update_id>`. После подключения сервер отправляет:

```json
{"type": "connection_ready", "scope": "bot", "delivery_mode": "websocket"}
```

События обновлений имеют форму:

```json
{"type": "update", "update": {"update_id": 101, "update_type": "message", "message": {}}}
```

Клиентские события:

```json
{"type": "ack_update", "update_id": 101}
{"type": "send_message", "chat_id": 45, "text": "Ответ", "client_message_id": "local-1"}
{"type": "mark_read", "chat_id": 45, "message_id": 202}
```

Событие `send_message` в WebSocket принимает только текст; для загрузки файлов, изображений и голосовых сообщений используйте REST endpoint `/chat/api/bots/api/send-message/` с `multipart/form-data`.

В ответ на подтверждение приходит `update_acknowledged`, на отправку сообщения — `message_sent`, на отметку прочтения — `message_marked_read`. Ошибка передаётся как `{"type":"error","code":"..."}`; возможные коды: `invalid_payload`, `message_forbidden`, `update_not_found`, `unknown_event`. `message_forbidden` означает, что сообщение или чат недоступны боту.

## Bot API: webhook

Используется, если `delivery_mode = "webhook"` и задан `webhook_url`. Сервер отправляет `POST` с `Content-Type: application/json`:

```json
{
  "type": "update",
  "update": {
    "update_id": 101,
    "update_type": "message",
    "message": {}
  }
}
```

Запрос подписан заголовком:

```http
X-DarkTalk-Signature: sha256=<hex>
```

Подпись вычисляется как HMAC-SHA256 от **точных байтов тела запроса** с ключом бота (UUID в текстовом виде):

```text
sha256=<hex(HMAC_SHA256(api_key, raw_request_body))>
```

Сверяйте подпись в constant-time сравнении и возвращайте успешный HTTP-статус после приёма события. Для отправки ответного сообщения и подтверждения update используйте Bot API endpoints выше.

## WebApp

### Получить URL запуска

Пользователь должен иметь активный диалог с ботом:

```http
POST /chat/api/bots/{bot_pk}/webapp/launch/
Authorization: Token <device_token>
```

Ответ `200`:

```json
{"launch_url": "https://example.com/app#darktalk_launch_token=<one-time-token>"}
```

Токен живёт 5 минут и может быть использован только один раз.

### Обменять launch token на данные запуска

WebApp отправляет запрос с того же origin, который задан в `web_app_url`:

```http
POST /chat/api/webapp/user/
Authorization: Launch <one-time-token>
Origin: https://example.com
Content-Type: application/json
```

Тело может быть пустым JSON-объектом. Ответ `200`:

```json
{
  "user": {
    "id": 7,
    "username": "alex",
    "first_name": "Alex",
    "last_name": "",
    "date_of_birth": null,
    "info": "",
    "avatar": null
  },
  "chat_id": 45,
  "bot": {
    "id": 12,
    "bot_id": "helperbot",
    "name": "Helper",
    "description": "Описание",
    "avatar": null,
    "web_app_url": "https://example.com/app"
  }
}
```

Токен неверен, истёк, уже использован или origin не совпадает — `401 INVALID_LAUNCH_TOKEN`. Нет активного диалога — `403 USER_HAS_NOT_STARTED_BOT`. Если пользователь потерял доступ к тестированию, вернётся `403 BOT_TESTING_REQUIRED`. Для CORS preflight `OPTIONS /chat/api/webapp/user/` разрешён только origin, настроенный в `web_app_url`.

JavaScript SDK доступен без авторизации:

```http
GET /chat/api/webapp.js
```

## Типовые ошибки

| HTTP | Сообщение | Значение |
|---:|---|---|
| `400` | `INVALID_*`, ошибки полей | Некорректные данные запроса. |
| `401` | ошибка аутентификации | Нет/недействителен пользовательский или Bot API ключ; для WebApp — неверный launch token. |
| `403` | `BOT_TESTING_REQUIRED` | У пользователя нет доступа к функциям ботов. |
| `403` | `USER_HAS_NOT_STARTED_BOT` | Бот не имеет активного доступа к этому чату. |
| `404` | `NOT_FOUND` | Бот, чат или обновление не найдено либо недоступно вызывающему. |
| `409` | `POLLING_NOT_ENABLED` | Для бота выбран не polling режим. |

В зависимости от endpoint тело ошибки может содержать `{"status":"error","message":"..."}` либо стандартное DRF-поле `{"detail":"..."}`.
