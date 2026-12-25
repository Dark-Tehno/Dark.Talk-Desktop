# Звонки (WebRTC, 1-на-1 и групповые)

Аудио, видео и демонстрация экрана идут напрямую между устройствами (peer-to-peer). Сервер Django только:
1. пересылает сигналинг (SDP/ICE) по уже существующему сокету `/ws/chats/`;
2. хранит состояние вызова (`call.models.Call`) и пишет в чат системное сообщение (`message_type=system`, `metadata.call`);
3. выдаёт STUN/TURN: `GET /call/api/ice-servers/` (нужен `Authorization: Token ...`).

Секретный ключ приложения (`Dark-Talk-Secret-Key`) больше не проверяется.

## Протокол (клиент -> сервер, в `/ws/chats/`)

| `type` | Поля |
|---|---|
| `call_invite` | `chat_id`, `media` (`audio`/`video`), `client_call_id` (необязательно, вернётся в `call_ringing`) |
| `call_accept` / `call_reject` | `call_id` |
| `call_end` | `call_id` (отмена, пока звонок не принят, или завершение) |
| `call_offer` / `call_answer` | `call_id`, `sdp` |
| `call_ice` | `call_id`, `candidate`, `sdp_mid`, `sdp_mline_index` |
| `call_media_state` | `call_id`, `video`, `screen_share`, `audio_muted` (bool) |
| `call_ping` | `call_id`. Клиент шлёт каждые ~8 с во время звонка: «я на связи» (переживает переподключение сокета) |

## События (сервер -> клиент)

| `type` | Кому | Поля |
|---|---|---|
| `call_ringing` | звонящему | `call_id`, `chat_id`, `media`, `client_call_id`, `timeout` |
| `call_incoming` | адресату | `call_id`, `chat_id`, `media`, `caller`, `timeout`, `created_at` |
| `call_accepted` | обоим (все устройства) | `call_id`, `chat_id`, `media`, `user_id` (кто принял) |
| `call_offer`, `call_answer`, `call_ice`, `call_media_state` | второму участнику | как выше + `user_id` отправителя |
| `call_ended` | обоим | `call_id`, `chat_id`, `status` (`ended`/`rejected`/`cancelled`/`missed`), `reason`, `duration`, `user_id` |
| `call_error` | отправителю | `code`, `call_id` |

Коды `call_error`: `invalid_media`, `chat_not_found`, `group_calls_unsupported`, `unavailable`, `already_in_call`, `busy`, `call_not_found`, `invalid_payload`, `unknown_event`.

Порядок: звонящий `call_invite` -> адресат получает `call_incoming` -> `call_accept` -> звонящему приходит `call_accepted`, он создаёт offer (`call_offer`) -> адресат отвечает `call_answer` -> обмен `call_ice`.

## Групповые звонки (чаты `chat_type=group`)

Топология mesh: каждый участник держит прямое WebRTC-соединение с каждым другим (N·(N-1)/2 соединений, каждый шлёт свой поток N-1 раз), поэтому лимит `CALL_GROUP_MAX_PARTICIPANTS` (по умолчанию 6; для аудио можно поднять, для видео/экрана лучше не больше 4-6).

**Кто создаёт offer.** Тот, кто присоединился позже, создаёт offer каждому, кто уже был в звонке (список приходит в `call_accepted.participants`). Остальные ждут offer после `call_participant_joined`. Так у каждой пары ровно один «звонящий», встречных offer не бывает. Все `call_offer/answer/ice` в группе обязаны содержать `to_user_id`; в ответе у получателя `user_id` — отправитель.

| Клиент -> сервер | Поведение в группе |
|---|---|
| `call_invite` (`chat_id` группы) | создаёт звонок, приглашает всех участников чата. Создатель сразу «в звонке» |
| `call_accept` (`call_id`) | войти: принять приглашение, зайти позже по кнопке «Присоединиться» или вернуться после выхода |
| `call_reject` (`call_id`) | отказаться от приглашения; звонок продолжается |
| `call_end` (`call_id`) | выйти из звонка. Когда в звонке никого не осталось, он завершается |
| `call_offer` / `call_answer` / `call_ice` | + `to_user_id` (адресат, обязан быть в звонке) |
| `call_media_state` | уходит всем остальным участникам без `to_user_id` |
| `call_ping` | как раньше; участник, молчащий дольше `CALL_RECONNECT_GRACE`, после обрыва сокета выходит из звонка |

| Сервер -> клиент | Кому | Поля |
|---|---|---|
| `call_ringing` | создателю | как раньше + `group: true`, `participants: [id]` |
| `call_incoming` | приглашённым, не занятым другим звонком | как раньше + `group: true`, `chat_title`, `participants` (объекты аккаунтов тех, кто уже в звонке), `max_participants` |
| `call_accepted` | вошедшему (все его устройства) | `user_id` = он сам, `participants` (аккаунты тех, кто был в звонке до него: им он шлёт offer) |
| `call_participant_joined` | остальным в звонке | `user_id` (новый), `participants` (id всех в звонке) |
| `call_participant_left` | оставшимся и вышедшему | `user_id` (кто вышел), `participants` (id оставшихся) |
| `call_declined` | своим устройствам отказавшегося | `user_id`, `call_id` (закрыть окно входящего) |
| `call_group_state` | всем участникам чата | `chat_id`, `call_id`, `active`, `participants` (id в звонке), `media`, `max_participants`. Приходит при старте, входе/выходе, завершении и при подключении сокета: по нему показывают баннер «Идёт звонок · Присоединиться» |
| `call_ended` | всем приглашённым | как раньше + `group: true` (`cancelled`, пока никто не ответил; `ended` после) |

Новые коды `call_error`: `call_full` (достигнут лимит), `not_in_call` (отправитель или адресат не в звонке).

REST: `GET /call/api/active/?chat_id=<id>` возвращает `{active, call_id, participants, media, max_participants}` (баннер при открытии чата).

В чат пишется одно системное сообщение при завершении: `metadata.call = {group: true, participants: [id...], duration, status, ...}`, текст «Групповой видеозвонок · 3:20» или «Пропущенный групповой звонок».

## Ограничения

- Групповые звонки идут по mesh (см. раздел ниже) и ограничены `CALL_GROUP_MAX_PARTICIPANTS` (6). Для больших групп нужен SFU (LiveKit и т. п.).
- Нет таймаута «нет ответа» дольше `CALL_RING_TIMEOUT` (45 с): звонок становится пропущенным.
- Вызов, который ещё звонит, отменяется при обрыве сокета звонящего. Идущий звонок переживает обрыв: сервер ждёт `CALL_RECONNECT_GRACE` (25 с) и завершает его, только если от участника не было `call_ping` (`reason=disconnected`).
- Если адресат подключился к `/ws/chats/` во время вызова, сервер сразу присылает ему `call_incoming` с оставшимся временем.
- Push (FCM) для входящих при закрытом приложении не реализован: звонок приходит, пока процесс приложения жив и сокет подключён.
- Состояние хранится в БД, таймер вызова живёт в процессе Daphne, держащем сокет звонящего. Зависшие записи подчищаются при следующем звонке (`expire_stale_calls`).

## TURN (coturn)

Без TURN около 15-20% звонков (мобильные сети, симметричный NAT) не соединятся.

```
apt install coturn
```

`/etc/turnserver.conf`:

```
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=<длинная_случайная_строка>
realm=vsp210.ru
total-quota=100
no-multicast-peers
no-cli
```

В `/etc/default/coturn` включить `TURNSERVER_ENABLED=1`, открыть порты 3478 (udp/tcp) и диапазон 49152-65535/udp.

Окружение Django: `CALL_TURN_SECRET=<та же строка>`, а в `settings.py`:

```python
CALL_TURN_URLS = ['turn:vsp210.ru:3478?transport=udp', 'turn:vsp210.ru:3478?transport=tcp']
```

Эндпоинт выдаёт временные логин/пароль (`<expiry>:<user_id>` и HMAC-SHA1), срок `CALL_TURN_TTL` (1 час).

## Миграции и тесты

```
python manage.py migrate call   # 0001, 0002 и 0003 (групповые звонки)
python manage.py test call
```

## Боты в звонках

Бот может звонить, принимать звонки и входить в групповые. Только аудио (`video` -> `call_error: invalid_media`) и только для ботов с `delivery_mode = websocket`: сигналинг идёт по `/ws/bot/` (`Authorization: Bot <api_key>`), потому что обмен SDP/ICE двусторонний и быстрый.

**Протокол тот же, что у пользователей** (таблицы выше): одинаковые `type` и поля в обе стороны. Отличия:

- Бот адресуется **отрицательным id**: `-bot.pk` (положительные id — пользователи). Так он приходит в `user_id`, `to_user_id` и `participants`. `bot.pk` — числовое поле `id` из карточки бота (`chat.bot.id`).
- В `caller` и в объектах `participants` бот выглядит как аккаунт: `{id: -pk, username: <имя бота>, avatar, is_online: true, is_bot: true, bot_id}`.
- Звонки бота не ограничены одним: бот может быть сразу в нескольких звонках. Человек по-прежнему в одном.
- После `call_ping` и обрыва сокета действует тот же `CALL_RECONNECT_GRACE`: бот возвращается и снова шлёт `call_ping`.

### Личный чат с ботом (`chat_type = bot`)

| Кто звонит | Что происходит |
|---|---|
| Человек | `call_invite` в чате с ботом. Боту приходит `call_incoming` (`caller` = человек, `chat_id`, `timeout`). Бот отвечает `call_accept` или `call_reject`. Обоим приходит `call_accepted` (`user_id` = -bot.pk), **offer создаёт человек**. |
| Бот | `call_invite {chat_id, media: "audio"}`. Боту приходит `call_ringing`, человеку `call_incoming` с карточкой бота в `caller` (+ push). Человек принимает, обоим приходит `call_accepted` (`user_id` = человек), **offer создаёт бот**. |

Условия: у человека `bot_testing` и активная переписка с этим ботом (он нажал «Запустить»). Ошибки: `chat_not_found`, `unavailable` (бот не в websocket-режиме или переписка остановлена), `already_in_call` (человек уже в звонке, если звонит он), `busy` (человек в звонке, если звонит бот), `invalid_media`.

### Групповые звонки

Бот видит и может присоединиться к звонку группы, только если **каждый активный участник группы запустил этого бота** (то же правило, что для сообщений бота в группу: бот не должен слышать тех, кто не давал согласия). Иначе звонок для бота невидим, а `call_accept` и `call_invite` дают `call_not_found` / `unavailable`.

- Звонок в группе начал человек: боту приходят `call_incoming` (`group: true`, `chat_title`, `participants`) и `call_group_state`. `call_accept {call_id}` — войти: в ответ `call_accepted` с `participants` (те, кому бот шлёт offer, как любой «вошедший позже»), остальные получают `call_participant_joined`. Вход бота в звонок, начатый человеком, считается ответом.
- Бот начинает звонок: `call_invite {chat_id группы}`, участникам приходит `call_incoming` с ботом в `caller`. Пока никто из людей не ответил, звонок остаётся вызовом (таймаут `CALL_RING_TIMEOUT`). В чате может идти один групповой звонок: если он уже идёт, нужно войти в него (`already_in_call`).
- `call_offer` / `call_answer` / `call_ice` — с `to_user_id`, у бота-адресата это `-bot.pk`.
- Звонок завершается, когда в нём не осталось людей: боты звонок не удерживают. Бот выходит по `call_end`.
- При подключении сокета бот получает `call_group_state` по идущим звонкам своих групп, так он может войти в уже идущий.

### REST для бота

`GET /call/api/bot/ice-servers/` с `Authorization: Bot <api_key>`: тот же ответ, что у `/call/api/ice-servers/` (STUN и временные TURN-доступы).

### Что в системном сообщении

Звонок начал бот: автором системного сообщения будет бот (`sender_bot`, `sender` пуст). В `metadata.call` добавлены `bot_id` и `bot_initiated`.

### Что нужно клиентам

Чат `chat_type = bot` показывает кнопки аудиозвонка, `caller.is_bot` / отрицательный id означают бота, видео и демонстрацию экрана в таких звонках не предлагать. В групповых звонках неизвестный клиенту отрицательный `user_id` — это бот (сам звук идёт по WebRTC как обычно).

Миграция: `python manage.py migrate call` (0004_bot_calls). Тесты: `python manage.py test call.tests_bot`.
