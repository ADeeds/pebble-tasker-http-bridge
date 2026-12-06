# Tasker HTTP Bridge (Index Plugin)

An Index-only Pebble 2.0 plugin (`.pbw`) that routes Pebble Index notes, reminders, list items, direct Hold-to-Talk transcripts, and custom agent triggers to **Tasker** on Android over local loopback HTTP (`http://127.0.0.1:1821/tasker-http-bridge`) — with zero cloud dependencies and full support for background execution while the phone is locked.

## How It Works

1. **Pebble App (`src/plugin/index.js`)** exposes Index's four plugin integration surfaces:
   - **Notes** (`create_note` + `notes/configured` + `notes/destination`): receives the **100% verbatim** spoken transcript.
   - **Reminders & Lists** (`create_reminder` + `reminders/configured` + `reminders/list`): receives the parsed title, RFC3339 due time (`dueIso`, UTC `deadline`, `dueEpochMs`), `timezone`, `notify_before_seconds`, and user-configured named `list`.
   - **Agent / Direct Hold-to-Talk** (`send_to_agent` + `agent/configured` + `agent/chats`): receives the **100% verbatim** transcript when Hold & Talk / Double-click & hold routes directly to Tasker, or targeted `"Tell Tasker <profile> to ..."` commands, and returns Tasker's `HTTP Response` text back to Index.
   - **Custom MCP Tool** (`trigger_tasker`): lets the Index Agent invoke arbitrary Tasker automations with `{ event, text, original_utterance, variables }`.
2. **Instant Single / Double / Triple Clicks:** In **Index Settings → Button Switchboard**, point Click / Double click / Triple click **Webhook** to `http://127.0.0.1:1821/index-gesture`. Both the plugin and Button Switchboard hit the **same** local Tasker `HTTP Request` listener.

## JSON Metadata Reference

### HTTP Headers (`POST /tasker-http-bridge`)

| Header | Value | Notes |
| :--- | :--- | :--- |
| `Content-Type` | `application/json` | Always JSON |
| `X-Pebble-Plugin` | `tasker-http-bridge` | Identifies the plugin |
| `X-Pebble-Action` | `create_note` \| `create_reminder` \| `send_to_agent` \| `trigger_tasker` \| `test` | Exact Pebble action invoked |
| `Authorization` | `Bearer <token>` | Optional; sent only when a Bearer secret is saved in plugin settings |

### Common Envelope Fields

Every plugin POST includes these top-level JSON fields:

| Field | Type | Description |
| :--- | :--- | :--- |
| `source` | `string` | Always `"tasker-http-bridge"` |
| `pluginVersion` | `string` | Plugin version from `package.json` (e.g., `"0.1.0"`) |
| `deliveryId` | `string` | Unique per-request ID (`<epochMs>-<8-hex-chars>`) |
| `action` | `string` | `"create_note"`, `"create_reminder"`, `"send_to_agent"`, `"trigger_tasker"`, or `"test"` |
| `messageType` | `string` | Short category label: `"note"`, `"reminder"`, `"agent"`, `"task"`, or `"test"` |
| `text` | `string` | Normalized primary text across all actions (`text`, `title`, `message`, or `event`) |
| `textOrigin` | `string` | Provenance of `text`: `"verbatim_transcript"` (`create_note`), `"parsed_title"` (`create_reminder`), `"agent_or_verbatim"` (`send_to_agent`), `"llm_tool"` (`trigger_tasker`), or `"config_test"` (`test`) |
| `timestamp` | `string` | Filename-safe UTC ISO-8601 (`YYYY-MM-DDTHH-MM-SS.sssZ`, colons replaced with `-`) |
| `timestampIso` | `string` | Standard UTC RFC3339 (`YYYY-MM-DDTHH:MM:SS.sssZ`) |
| `timestampMs` | `number` | Epoch milliseconds |
| `deviceTimezone` | `string` | Phone IANA timezone (e.g., `"America/Los_Angeles"`, or `"UTC"` fallback) |
| `rawArgs` | `object` | Exact unmodified `request.args` received from the Pebble host |

### Action-Specific Fields

- **`create_note`** (Index Notes destination — receives raw spoken transcript):
  | Field | Type | Description |
  | :--- | :--- | :--- |
  | `destinationId` | `string` | Resolved from `args.instanceId` against the `notes/destination` source; defaults to `"default"` since the plugin exposes a single note destination |
  | `location` | `object?` | Optional `{ latitude, longitude, label? }` if supplied by an MCP caller |

- **`create_reminder`** (Index Reminders & Lists destination):
  | Field | Type | Description |
  | :--- | :--- | :--- |
  | `title` | `string` | Cleaned reminder or list item title |
  | `dueIso` | `string \| null` | RFC3339 due time with local offset from Index (e.g., `"2026-12-06T14:30:00-08:00"`), or `null` |
  | `deadline` | `string \| null` | UTC ISO-8601 equivalent of `dueIso`, or `null` |
  | `dueEpochMs` | `number \| null` | Epoch milliseconds of `dueIso`, or `null` |
  | `timezone` | `string` | IANA timezone from `args.timezone`, falling back to `deviceTimezone` |
  | `notifyBeforeMs` | `number \| null` | Early-notification lead time in ms (only when `dueIso` is present), or `null` |
  | `notify_before_seconds` | `number \| null` | Whole-second lead time (`Math.floor(notifyBeforeMs / 1000)`), or `null` |
  | `listId` | `string \| null` | Matched list `instanceId` (or raw `args.instanceId`), or `null` |
  | `list` | `string \| null` | Human-readable list name from settings, or `null` |
  | `location` | `object?` | Optional `{ latitude, longitude, label? }` if supplied by an MCP caller |

- **`send_to_agent`** (Hold & Talk / Double-click & hold direct route or `"Tell Tasker ..."`):
  | Field | Type | Description |
  | :--- | :--- | :--- |
  | `message` | `string` | Verbatim transcript (direct Hold route) or LLM-extracted message |
  | `chatId` | `string \| null` | Matched profile `instanceId` from `agent/chats`, or `null` |
  | `profile` | `string \| null` | Human-readable profile name from settings (defaults to first configured profile) |

- **`trigger_tasker`** (Custom MCP tool for Index Agent):
  | Field | Type | Description |
  | :--- | :--- | :--- |
  | `event` | `string` | Short Tasker event/task identifier (e.g., `"camera_shutter"`) |
  | `originalUtterance` | `string \| null` | Original spoken phrasing when supplied by the LLM, or `null` |
  | `variables` | `object \| null` | Optional key/value map extracted by the LLM, or `null` |

- **`test`** (Settings page **"Send Test Event to Tasker"** button):
  | Field | Type | Description |
  | :--- | :--- | :--- |
  | `test` | `boolean` | Always `true` |

### Button Switchboard (`/index-gesture`) Payload

When you point Index **Button Switchboard** gestures to `http://127.0.0.1:1821/index-gesture`, the Pebble app sends:

| Field / Header | Type | Description |
| :--- | :--- | :--- |
| `X-Index-Trigger` *(header)* | `string` | `"click"`, `"double-click"`, `"triple-click"`, `"single-click-hold"`, `"double-click-hold"`, or `"test-event"` |
| `event` | `string` | `"button"` on click gestures |
| `gesture` | `string` | Same gesture string as `X-Index-Trigger` (on click events) |
| `clicks` | `number` | Click count (`1`, `2`, or `3`) |
| `pressedAt` | `number` | Epoch ms when click occurred |
| `payload` | `any?` | Optional custom JSON/string configured in Switchboard |
| `transcription` | `string?` | Verbatim speech transcript (on Hold recording webhooks) |
| `recordedAt` | `number?` | Epoch ms when recording was made (on Hold recording webhooks) |
| `client` | `string` | `"ring"` |

### Example Payloads

**`create_note`:**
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

**`create_reminder`:**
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
  "listId": "shopping",
  "list": "Shopping",
  "rawArgs": {
    "title": "Buy oat milk",
    "due_iso": "2026-12-06T14:30:00-08:00",
    "timezone": "America/Los_Angeles",
    "notify_before_ms": 900000,
    "instanceId": "shopping"
  }
}
```

## Tasker Setup

**Fastest setup (one-tap Profile + Task import):**
- Import [`tasker/Tasker_HTTP_Bridge_Sample.prf.xml`](tasker/Tasker_HTTP_Bridge_Sample.prf.xml) in Tasker (**Profiles tab → tap + → Import Profile**), then replace the placeholder URL (`http://192.0.2.10:8080/webhooks/example`) and `X-Webhook-Token` (`YOUR_WEBHOOK_SECRET`) with your own endpoint.
- It comes pre-configured with **Only On Wifi** unchecked (so it works on cellular too), a **localhost IP guard** (`Stop` if `%http_request_ip_address_v4` doesn't match `127.0.0.1/::ffff:127.0.0.1/::1`), and forwards `%http_request_body` verbatim.

**Manual setup:**
1. Create a Profile: **Event → Net → HTTP Request**
   - **Port:** `1821`
   - **Method:** `POST`
   - **Path:** `*`
   - **Quick Response:** `OK` (or leave blank and end your Task with an **HTTP Response** action using Request ID `%http_request_id`, Status `200`, and Body `{"text":"Done"}`).
   - **Only On Wifi:** leave **unchecked** so it works away from Wi-Fi.
   - *(Optional security)* Add **Action 0: Task → Stop** with `If %http_request_ip_address_v4 !~ 127.0.0.1/::ffff:127.0.0.1/::1` so LAN devices cannot trigger it.
2. Add a **Code → JavaScriptlet** action at the top of your Task and paste [`tasker/pebble_index_router.js`](tasker/pebble_index_router.js) (or reference it as a file).
   - Or import [`tasker/Tasker_HTTP_Bridge_Sample.tsk.xml`](tasker/Tasker_HTTP_Bridge_Sample.tsk.xml) for the Task alone. If your downstream webhook expects a minimal `{"message": "..."}` body instead of the full envelope, send `{"message": "%http_request_body.text"}` (or run `tasker/pebble_index_router.js` first and send `{"message": "%pebble_text"}`).
3. Branch on the normalized local variables set by the router:
   - `%pebble_type`: `note`, `reminder`, `agent`, `task`, `test`, `click`, `double-click`, `triple-click`, `single-click-hold`, `double-click-hold`
   - `%pebble_source`: `plugin` or `switchboard`
   - `%pebble_text`: primary text / verbatim transcript
   - `%pebble_clicks`: click count (`1`, `2`, `3`)
   - `%pebble_title`, `%pebble_deadline`, `%pebble_due_iso`, `%pebble_due_epoch_ms`, `%pebble_notify_before_seconds`, `%pebble_list`, `%pebble_profile`, `%pebble_event`, `%pebble_timestamp`, `%pebble_payload`

## Security Considerations

- **Network exposure:** Tasker's **HTTP Request** Event binds to all interfaces (`0.0.0.0:1821`), not just loopback. Keep the `%http_request_ip_address_v4` localhost guard (`Stop` if `!~ 127.0.0.1/::ffff:127.0.0.1/::1`) so other devices on your Wi-Fi/LAN cannot hit your Tasker endpoint.
- **Same-device limitation:** Checking the client IP alone does **not** isolate callers on the same phone — **any other installed Android app** with `INTERNET` permission can send HTTP requests to `127.0.0.1:1821` and pass the localhost check.
- **Recommended mitigation:** Set a **Bearer Secret** in the plugin's Settings (stored encrypted via `Pebble.secureStorage`), add the matching `Authorization: Bearer <secret>` header to any Button Switchboard webhooks, and verify it in Tasker (via `%expected_token` + `%pebble_authorized` in [`tasker/pebble_index_router.js`](tasker/pebble_index_router.js) or by checking `%http_request_headers()`).

## Development, Testing, and Packaging

```bash
# Run unit + local HTTP integration + PBW packaging tests
npm test

# Build build/tasker-http-bridge.pbw (manifestVersion 2 plugin-only archive)
npm run build
```

## Sideloading & Debugging on Android

1. Push `build/tasker-http-bridge.pbw` to your phone:
   ```bash
   adb push build/tasker-http-bridge.pbw /sdcard/Download/tasker-http-bridge.pbw
   ```
2. Open `tasker-http-bridge.pbw` from the Android Files app (or share it to the Pebble app) to install it into **Apps → Plugins**.
3. Open **Apps → Plugins → Tasker HTTP Bridge → Settings**, tap **Send Test Event to Tasker**, and approve the **Local Network** permission prompt.
4. Tail plugin logs live over `adb`:
   ```bash
   adb logcat -s "JsPlugin-Tasker HTTP Bridge:*"
   ```

## Publishing to the Pebble App Store

```bash
pebble login
pebble publish build/tasker-http-bridge.pbw
```

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
