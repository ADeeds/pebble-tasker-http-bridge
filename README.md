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

Every plugin POST to `/tasker-http-bridge` includes:
- Headers: `Content-Type: application/json`, `X-Pebble-Plugin: tasker-http-bridge`, `X-Pebble-Action: <action>`, and optional `Authorization: Bearer <token>`.
- Common body fields: `source` (`"tasker-http-bridge"`), `pluginVersion`, `deliveryId`, `action`, `messageType` (`"note" | "reminder" | "agent" | "task" | "test"`), `text`, `textOrigin`, `timestamp` (filename-safe ISO with dashes), `timestampIso`, `timestampMs`, `deviceTimezone`, `rawArgs`.
- Action-specific fields:
  - `create_note`: `destinationId`, `location?`
  - `create_reminder`: `title`, `dueIso`, `deadline`, `dueEpochMs`, `timezone`, `notifyBeforeMs`, `notify_before_seconds`, `listId`, `list`, `location?`
  - `send_to_agent`: `message`, `chatId`, `profile`
  - `trigger_tasker`: `event`, `originalUtterance`, `variables`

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
