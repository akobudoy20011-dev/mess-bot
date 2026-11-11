# Isolated ws3-fca 3.5.2 smoke test

This service tests the transport library without starting the full Hev Abi bot,
loading production databases, registering production commands, or attaching
the production dashboard.

## Safety requirements

- Use a separate, disposable Facebook test session/account. Never copy the
  production bot's cookies or appState into this service.
- Use a private test group and a private test recipient that have explicitly
  agreed to receive test messages.
- Configure only those exact thread IDs. The service has no endpoint that
  accepts arbitrary recipient IDs.
- Keep the admin token and appState in Render environment variables only.
- Sending is manual and requires `confirm: true`. The listener is also started
  manually. The service does not send messages at startup.

## Render configuration

Create a separate **Web Service** from branch
`test/ws3-fca-3.5.2-isolated-harness` in this repository.

- Runtime: Node
- Build command: `npm ci --ignore-scripts && node scripts/patch-ws3-fca.js`
- Start command: `node tools/ws3-fca-smoke/server.js`
- Health check path: `/health`
- Instance: Free is sufficient for short manual tests (it may spin down).

Set these environment variables in Render:

| Variable | Purpose |
|---|---|
| `WS3_TEST_ADMIN_TOKEN` | Random secret, at least 32 characters |
| `WS3_TEST_APP_STATE` | JSON appState for the separate test session |
| `WS3_TEST_GROUP_THREAD_ID` | Exact private test-group thread ID |
| `WS3_TEST_PRIVATE_THREAD_ID` | Exact consenting test recipient thread ID |

Do not put credentials in GitHub, chat messages, or logs.

## Endpoints

All endpoints except `GET /health` require
`Authorization: Bearer <WS3_TEST_ADMIN_TOKEN>`.

- `GET /status` — connection and listener counters; no cookies or message text.
- `POST /login` — retry login after configuring the test session.
- `POST /test/group-send` — standard `sendMessage(message, threadID, replyToMessageID, false)`.
- `POST /test/private-send` — private `sendMessageMqtt(message, threadID, replyToMessageID)`.
- `POST /test/listener/start` — start one MQTT listener and count received events.

Example group send body:

```json
{ "message": "ws3-fca 3.5.2 group delivery test", "confirm": true }
```

Example private send body:

```json
{ "message": "ws3-fca 3.5.2 private delivery test", "confirm": true }
```

A successful API response is not proof of recipient-side delivery. Confirm
both test messages on the recipient devices, then test replies, incoming
events, disconnect/reconnect behavior, and inspect Render logs. Message text,
thread IDs, cookies, and appState are not logged by this harness.

## Current limitation

This first harness validates login, standard group send, MQTT private send,
and incoming listener initialization. Message editing and reactions should be
added only after the library's exact 3.5.2 signatures are verified against the
installed package and the basic transport checks pass.
