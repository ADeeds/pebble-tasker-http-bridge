# Tasker HTTP Bridge

A Pebble 2.0 plugin (`.pbw`) for Pebble Index that forwards notes, reminders, list items, Hold-to-Talk transcripts, and custom agent actions to Tasker on Android over local HTTP (`http://127.0.0.1:1821/tasker-http-bridge`). Requests stay on the phone and work while the screen is locked.

## What It Connects

The plugin (`src/plugin/index.js`) implements all four Index plugin hooks:

- **Notes** (`create_note`): sends the verbatim transcript.
- **Reminders & Lists** (`create_reminder`): sends the parsed title, due time (`dueIso`, UTC `deadline`, `dueEpochMs`), `timezone`, and `notify_before_seconds`.
- **Agent / Hold-to-Talk** (`send_to_agent`): sends the verbatim transcript from direct Hold-to-Talk routing or `"Tell Tasker to ..."` commands, and returns Tasker's `HTTP Response` body to Index.
- **Custom MCP Tool** (`trigger_tasker`): lets the Index Agent trigger a Tasker event with `{ event, text, original_utterance, variables }`.

You can also point Index's **Button Switchboard** gestures (Click / Double click / Triple click / Hold webhooks) at `http://127.0.0.1:1821/index-gesture` so button presses and plugin actions share one Tasker listener.

## Tasker Setup

### Quickstart: Import the sample profile

Import [`tasker/Tasker_HTTP_Bridge_Sample.prf.xml`](tasker/Tasker_HTTP_Bridge_Sample.prf.xml) in Tasker (**Profiles → + → Import Profile**). Open the task and replace the placeholder URL (`http://192.0.2.10:8080/webhooks/example`) and `X-Webhook-Token` (`YOUR_WEBHOOK_SECRET`) with your own endpoint.

The sample profile leaves **Only On Wifi** unchecked (so it works on cellular), drops non-localhost requests (`Stop` if `%http_request_ip_address_v4` does not match `127.0.0.1/::ffff:127.0.0.1/::1`), and forwards `%http_request_body` as-is.

### Alternative: Manual setup

1. Create a Profile with **Event → Net → HTTP Request**:
   - **Port:** `1821`
   - **Method:** `POST`
   - **Path:** `*`
   - **Quick Response:** `OK` (or leave blank and finish your Task with an **HTTP Response** action using Request ID `%http_request_id`, Status `200`, and Body `{"text":"Done"}`)
   - **Only On Wifi:** leave **unchecked** so it works off Wi-Fi
2. Make sure to ignore HTTP requests from other machines! Add **Task → Stop** as Action 0 with `If %http_request_ip_address_v4 !~ 127.0.0.1/::ffff:127.0.0.1/::1`.
3. Branch in Tasker on the variables set by `pebble_index_router.js`:
   - `%pebble_type`: `note`, `reminder`, `agent`, `task`, `test`, `click`, `double-click`, `triple-click`, `single-click-hold`, `double-click-hold`
   - `%pebble_source`: `plugin` or `switchboard`
   - `%pebble_text`: primary text / verbatim transcript
   - `%pebble_clicks`: click count (`1`, `2`, `3`)
   - `%pebble_title`, `%pebble_deadline`, `%pebble_due_iso`, `%pebble_due_epoch_ms`, `%pebble_notify_before_seconds`, `%pebble_list`, `%pebble_profile`, `%pebble_event`, `%pebble_timestamp`, `%pebble_payload`

## Security

Tasker's **HTTP Request** Event binds to all network interfaces (`0.0.0.0:1821`), not just loopback! You should probably confirm that Tasker's  `%http_request_ip_address_v4` variable is localhost (`127.0.0.1/::ffff:127.0.0.1/::1`) so other devices on your Wi-Fi or LAN don't trigger your Tasker profile.

Checking the client IP only blocks remote hosts. Any other app installed on the same phone with the `INTERNET` permission can still POST to `127.0.0.1:1821` and pass the localhost check.

If you want to prevent other local apps from triggering Tasker, set a **Bearer Secret** in the plugin's Settings (stored via `Pebble.secureStorage`), add the same `Authorization: Bearer <secret>` header to any Switchboard webhooks, and verify it in Tasker using `%expected_token` / `%pebble_authorized` in [`tasker/pebble_index_router.js`](tasker/pebble_index_router.js) or by checking `%http_request_headers()`.

## Payload Reference

### HTTP Headers (`POST /tasker-http-bridge`)

| Header | Value | Notes |
| :--- | :--- | :--- |
| `Content-Type` | `application/json` | |
| `X-Pebble-Plugin` | `tasker-http-bridge` | |
| `X-Pebble-Action` | `create_note` \| `create_reminder` \| `send_to_agent` \| `trigger_tasker` \| `test` | Action invoked by Pebble |
| `Authorization` | `Bearer <token>` | Sent only if a Bearer secret is set in plugin settings |

### Common Fields

Every plugin POST includes these top-level JSON fields:

| Field | Type | Description |
| :--- | :--- | :--- |
| `source` | `string` | `"tasker-http-bridge"` |
| `pluginVersion` | `string` | Version from `package.json` (e.g. `"0.1.0"`) |
| `deliveryId` | `string` | Unique per-request ID (`<epochMs>-<8-hex-chars>`) |
| `action` | `string` | `"create_note"`, `"create_reminder"`, `"send_to_agent"`, `"trigger_tasker"`, or `"test"` |
| `messageType` | `string` | `"note"`, `"reminder"`, `"agent"`, `"task"`, or `"test"` |
| `text` | `string` | Main text for the event (`text`, `title`, `message`, or `event`) |
| `textOrigin` | `string` | Where `text` came from: `"verbatim_transcript"` (`create_note`), `"parsed_title"` (`create_reminder`), `"agent_or_verbatim"` (`send_to_agent`), `"llm_tool"` (`trigger_tasker`), or `"config_test"` (`test`) |
| `timestamp` | `string` | Filename-safe UTC timestamp (`YYYY-MM-DDTHH-MM-SS.sssZ`) |
| `timestampIso` | `string` | UTC RFC3339 timestamp (`YYYY-MM-DDTHH:MM:SS.sssZ`) |
| `timestampMs` | `number` | Epoch milliseconds |
| `deviceTimezone` | `string` | Phone IANA timezone (e.g. `"America/Los_Angeles"`), or `"UTC"` |
| `rawArgs` | `object` | Unmodified `request.args` from the Pebble host |

### Action-Specific Fields

#### `create_note`

Receives the verbatim spoken transcript from Index Notes.

| Field | Type | Description |
| :--- | :--- | :--- |
| `destinationId` | `string` | Resolved from `args.instanceId` against `notes/destination`; defaults to `"default"` (the plugin exposes a single note destination) |
| `location` | `object?` | `{ latitude, longitude, label? }` if passed by an MCP caller |

#### `create_reminder`

Receives a parsed reminder or list item from Index Reminders & Lists.

| Field | Type | Description |
| :--- | :--- | :--- |
| `title` | `string` | Parsed reminder or list item title |
| `dueIso` | `string \| null` | RFC3339 due time with local offset (e.g. `"2026-12-06T14:30:00-08:00"`), or `null` |
| `deadline` | `string \| null` | UTC ISO-8601 equivalent of `dueIso`, or `null` |
| `dueEpochMs` | `number \| null` | Epoch milliseconds of `dueIso`, or `null` |
| `timezone` | `string` | IANA timezone from `args.timezone`, falling back to `deviceTimezone` |
| `notifyBeforeMs` | `number \| null` | Early-notification lead time in ms (only when `dueIso` is set), or `null` |
| `notify_before_seconds` | `number \| null` | Lead time in whole seconds (`Math.floor(notifyBeforeMs / 1000)`), or `null` |
| `destinationId` | `string` | Resolved from `args.instanceId`; defaults to `"default"` |
| `location` | `object?` | `{ latitude, longitude, label? }` if passed by an MCP caller |

#### `send_to_agent`

Receives Hold-to-Talk direct routing or `"Tell Tasker ..."` commands.

| Field | Type | Description |
| :--- | :--- | :--- |
| `message` | `string` | Verbatim transcript (direct Hold route) or LLM-extracted message |
| `chatId` | `string` | Resolved from `args.chat_id`; defaults to `"default"` |

#### `trigger_tasker`

Custom MCP tool callable by the Index Agent.

| Field | Type | Description |
| :--- | :--- | :--- |
| `event` | `string` | Tasker event or task identifier (e.g. `"camera_shutter"`) |
| `originalUtterance` | `string \| null` | Original spoken phrase when supplied by the LLM, or `null` |
| `variables` | `object \| null` | Key/value map extracted by the LLM, or `null` |

#### `test`

Sent by the **Send Test Event to Tasker** button in plugin settings.

| Field | Type | Description |
| :--- | :--- | :--- |
| `test` | `boolean` | `true` |

### Button Switchboard (`/index-gesture`) Payload

When Index **Button Switchboard** gestures target `http://127.0.0.1:1821/index-gesture`, the Pebble app sends:

| Field / Header | Type | Description |
| :--- | :--- | :--- |
| `X-Index-Trigger` *(header)* | `string` | `"click"`, `"double-click"`, `"triple-click"`, `"single-click-hold"`, `"double-click-hold"`, or `"test-event"` |
| `event` | `string` | `"button"` on click gestures |
| `gesture` | `string` | Same value as `X-Index-Trigger` on click events |
| `clicks` | `number` | Click count (`1`, `2`, or `3`) |
| `pressedAt` | `number` | Epoch ms when the button was pressed |
| `payload` | `any?` | Custom JSON or string configured in Switchboard |
| `transcription` | `string?` | Verbatim transcript on Hold recording webhooks |
| `recordedAt` | `number?` | Epoch ms when the recording was captured |
| `client` | `string` | `"ring"` |

### Example Payloads

#### `create_note`

```json
{
  "source": "tasker-http-bridge",
  "pluginVersion": "0.1.0",
  "deliveryId": "1796588807913-57df4565",
  "action": "create_note",
  "messageType": "note",
  "text": "This is a test.",
  "textOrigin": "verbatim_transcript",
  "timestamp": "2026-12-06T20-26-47.913Z",
  "timestampIso": "2026-12-06T20:26:47.913Z",
  "timestampMs": 1796588807913,
  "deviceTimezone": "America/Los_Angeles",
  "destinationId": "default",
  "rawArgs": { "text": "This is a test." }
}
```

#### `create_reminder`

```json
{
  "source": "tasker-http-bridge",
  "pluginVersion": "0.1.0",
  "deliveryId": "1796589100000-a1b2c3d4",
  "action": "create_reminder",
  "messageType": "reminder",
  "text": "Buy oat milk",
  "textOrigin": "parsed_title",
  "timestamp": "2026-12-06T20-31-40.000Z",
  "timestampIso": "2026-12-06T20:31:40.000Z",
  "timestampMs": 1796589100000,
  "deviceTimezone": "America/Los_Angeles",
  "title": "Buy oat milk",
  "dueIso": "2026-12-06T14:30:00-08:00",
  "deadline": "2026-12-06T22:30:00.000Z",
  "dueEpochMs": 1796596200000,
  "timezone": "America/Los_Angeles",
  "notifyBeforeMs": 900000,
  "notify_before_seconds": 900,
  "destinationId": "default",
  "rawArgs": {
    "title": "Buy oat milk",
    "due_iso": "2026-12-06T14:30:00-08:00",
    "timezone": "America/Los_Angeles",
    "notify_before_ms": 900000,
    "instanceId": "default"
  }
}
```

## Build & Test

```bash
npm test
npm run build
```

`npm run build` outputs `build/tasker-http-bridge.pbw`.

## Sideloading on Android

1. Push the built `.pbw` to your phone:
   ```bash
   adb push build/tasker-http-bridge.pbw /sdcard/Download/tasker-http-bridge.pbw
   # Optionally, trigger MediaStore scan if Android doesn't recognize the file
   adb shell content call --method scan_file --uri content://media --arg /storage/emulated/0/Download/tasker-http-bridge.pbw
   ```
2. Open `tasker-http-bridge.pbw` from the Files app (or share it to the Pebble app) to install it under **Apps → Plugins**.
3. Open **Apps → Plugins → Tasker HTTP Bridge → Settings**, tap **Send Test Event to Tasker**, and allow the **Local Network** prompt.
4. Watch plugin logs over `adb`:
   ```bash
   adb logcat -s "JsPlugin-Tasker HTTP Bridge:*"
   ```

## Publishing

```bash
uv tool install pebble-tool
npm test
npm run build
npm run build:icons
pebble login
pebble publish \
  --pbw build/tasker-http-bridge.pbw \
  --icon-small build/icon-small.png \
  --icon-large build/icon-large.png \
  --is-published
```

## License

Licensed under the [Apache License, Version 2.0](LICENSE).

This project is an independent community plugin and is not affiliated with or endorsed by Pebble (Core Devices) or Tasker (joaomgcd).
