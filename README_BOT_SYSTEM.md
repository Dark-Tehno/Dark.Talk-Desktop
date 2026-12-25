# DarkTalk bots and WebApps

[Client integration handoff](./CLIENT_HANDOFF.md)

## Bot API

Create a bot with an authenticated `POST /chat/api/bots/` request. Supply `name`
and a unique `bot_id` ending in `bot`; the response contains an API key once.
The key can be replaced with `POST /chat/api/bots/<bot_pk>/rotate-key/`.
Do not put this key in a browser or WebApp.

A user must explicitly start the bot with
`POST /chat/api/bots/<bot_id>/start/`. The response contains the private chat
ID. The bot uses its key as `Authorization: Bot <api_key>`:

- `GET /chat/api/bots/api/updates/?offset=<update_id>` polls user messages.
- `POST /chat/api/bots/api/send-message/` with `{"chat_id": 123, "text": "..."}` sends a message.

The update cursor is `next_offset`; pass it as `offset` on the next poll.
`POST /chat/api/bots/<bot_id>/stop/` ends the user's conversation and revokes
the bot's ability to send messages or receive new updates.

The desktop client searches bot results from the optional `bots` array of
`GET /account/api/users/search/` and starts them by `bot_id`. It shows messages
from `sender_bot`, and supports stopping a bot and opening its WebApp from the
chat details. A bot can also be started by entering its `bot_id`.

The client opens `/chat/bots/` in the browser for bot creation and management.
That page uses a Django session, so users may need to sign in there separately.
Bot API keys stay out of the desktop client; the management page is responsible
for their setup and display.

At startup the client requests `GET /chat/api/bots/` to check bot-testing
access. A `200` enables bot features even if the returned bot list is empty; a
`403` hides them. The client rechecks access after a bot operation is denied
and removes a chat and its cached messages when its chat or message endpoint
returns `404`.

For group chats, an active group owner or administrator can add a bot that they
have already started in a private chat with
`POST /chat/api/chats/<chat_id>/bots/` and `{"bot_id": "<bot_id>"}`. The desktop
client displays bots returned with the group and lets administrators remove
them with `DELETE /chat/api/chats/<chat_id>/bots/<bot_pk>/`. Every group member
must have started the bot for it to send messages to the group. Bot read
receipts are displayed on the sender's messages.

## WebApp

Configure the bot's `web_app_url` to an HTTPS URL on the WebApp's origin. From
the authenticated client, request
`POST /chat/api/bots/<bot_pk>/webapp/launch/` and open the returned `launch_url`.
The URL contains a five-minute, single-use token in its fragment; the token is
bound to the starting user, bot, chat, and configured origin.

Load the SDK from the DarkTalk server:

```html
<script src="https://<darktalk-host>/chat/api/webapp.js"></script>
<script>
  DarkTalkWebApp.init().then(function (context) {
    console.log(context.user, context.chat_id);
  });
</script>
```

`init()` returns `user` (`id`, `username`, `first_name`, `last_name`,
`date_of_birth`, `info`, and `avatar`), `chat_id`, and public bot details.
Email, password, and other private account fields are never included. The
avatar is included only when the user has set its access to public (`all`).
The token is consumed on the first successful SDK request and removed from the
page URL.

The `account` and `chat` apps use Django's unmigrated-app synchronization in
this project. Run `python manage.py migrate --run-syncdb` when deploying these
model changes so the bot conversation, update, and launch-token tables exist.
