// Copyright 2026 ADeeds
// SPDX-License-Identifier: Apache-2.0
//
// Tasker JavaScriptlet router for Pebble Index events.
// Normalizes both:
//   1) Plugin requests (POST http://127.0.0.1:1821/tasker-http-bridge)
//   2) Button Switchboard gesture webhooks (POST http://127.0.0.1:1821/index-gesture)
// into uniform %pebble_* Tasker local variables.

function parseHeaders(rawHeaders) {
  var map = {};
  if (!rawHeaders) return map;
  if (typeof rawHeaders === 'object') {
    var keys = Object.keys(rawHeaders);
    for (var i = 0; i < keys.length; i++) {
      map[keys[i].toLowerCase()] = String(rawHeaders[keys[i]]);
    }
    return map;
  }
  var lines = String(rawHeaders).split(/\r?\n/);
  for (var j = 0; j < lines.length; j++) {
    var idx = lines[j].indexOf(':');
    if (idx <= 0) continue;
    var k = lines[j].slice(0, idx).trim().toLowerCase();
    var v = lines[j].slice(idx + 1).trim();
    if (k) map[k] = v;
  }
  return map;
}

function toSafeTimestamp(epochMs) {
  var d = typeof epochMs === 'number' && isFinite(epochMs) ? new Date(epochMs) : new Date();
  return d.toISOString().replace(/:/g, '-');
}

function isLoopbackIp(ip) {
  var s = String(ip || '').trim().toLowerCase();
  return s === '127.0.0.1' || s === '::1' || s === '::ffff:127.0.0.1';
}

function routePebbleHttpEvent(input) {
  var rawBody = input && input.body ? String(input.body) : '';
  var headers = parseHeaders(input && input.headers);
  var reqPath = input && input.path ? String(input.path) : '';
  var expectedToken = input && input.expectedToken ? String(input.expectedToken).trim() : '';
  var clientIp = input && input.clientIp !== undefined && input.clientIp !== null
    ? String(input.clientIp).trim()
    : '';

  var authorized = true;
  if (expectedToken) {
    var auth = headers['authorization'] || '';
    authorized = auth === 'Bearer ' + expectedToken;
  }

  var data = {};
  try {
    data = rawBody ? JSON.parse(rawBody) : {};
  } catch (e) {
    data = { text: rawBody };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    data = { text: String(data) };
  }

  var triggerHeader = headers['x-index-trigger'] || '';
  var isPlugin = data.source === 'tasker-http-bridge' ||
    data.source === 'pebble-tasker-plugin' ||
    Boolean(headers['x-pebble-plugin']);

  var out = {
    pebble_type: 'unknown',
    pebble_source: isPlugin ? 'plugin' : (reqPath.indexOf('index-gesture') !== -1 || triggerHeader || data.client === 'ring' ? 'switchboard' : 'http'),
    pebble_text: '',
    pebble_clicks: '0',
    pebble_title: '',
    pebble_deadline: '',
    pebble_due_iso: '',
    pebble_due_epoch_ms: '',
    pebble_notify_before_seconds: '',
    pebble_list: '',
    pebble_profile: '',
    pebble_event: '',
    pebble_timestamp: '',
    pebble_payload: '',
    pebble_authorized: authorized ? 'true' : 'false',
    pebble_client_ip: clientIp,
    pebble_is_localhost: clientIp ? (isLoopbackIp(clientIp) ? 'true' : 'false') : '',
    pebble_raw_json: rawBody,
  };

  if (isPlugin) {
    out.pebble_type = String(data.messageType || data.action || 'unknown');
    out.pebble_text = data.text !== undefined && data.text !== null ? String(data.text) : '';
    out.pebble_title = data.title !== undefined && data.title !== null ? String(data.title) : '';
    out.pebble_deadline = data.deadline !== undefined && data.deadline !== null ? String(data.deadline) : '';
    out.pebble_due_iso = data.dueIso !== undefined && data.dueIso !== null ? String(data.dueIso) : '';
    out.pebble_due_epoch_ms = data.dueEpochMs !== undefined && data.dueEpochMs !== null ? String(data.dueEpochMs) : '';
    out.pebble_notify_before_seconds = data.notify_before_seconds !== undefined && data.notify_before_seconds !== null
      ? String(data.notify_before_seconds)
      : '';
    out.pebble_list = data.list !== undefined && data.list !== null ? String(data.list) : '';
    out.pebble_profile = data.profile !== undefined && data.profile !== null ? String(data.profile) : '';
    out.pebble_event = data.event !== undefined && data.event !== null ? String(data.event) : String(data.action || '');
    out.pebble_timestamp = data.timestamp ? String(data.timestamp) : toSafeTimestamp(data.timestampMs);
    if (data.variables !== undefined && data.variables !== null) {
      out.pebble_payload = JSON.stringify(data.variables);
    }
    return out;
  }

  // Index Button Switchboard webhook payload (/index-gesture)
  var gesture = String(data.gesture || triggerHeader || '');
  if (data.event === 'button' || gesture === 'click' || gesture === 'double-click' || gesture === 'triple-click') {
    out.pebble_type = gesture || 'button';
    out.pebble_event = gesture || 'button';
    out.pebble_clicks = data.clicks !== undefined && data.clicks !== null ? String(data.clicks) : '1';
    out.pebble_timestamp = toSafeTimestamp(data.pressedAt);
    if (data.payload !== undefined && data.payload !== null) {
      out.pebble_payload = typeof data.payload === 'string' ? data.payload : JSON.stringify(data.payload);
      out.pebble_text = out.pebble_payload;
    }
    return out;
  }

  // Recording webhook copy (single-click-hold / double-click-hold / test-event)
  if (data.transcription !== undefined || gesture) {
    out.pebble_type = gesture || 'recording';
    out.pebble_event = gesture || 'recording';
    out.pebble_text = data.transcription !== undefined && data.transcription !== null ? String(data.transcription) : '';
    out.pebble_timestamp = toSafeTimestamp(data.recordedAt);
    return out;
  }

  return out;
}

if (typeof local === 'function' && typeof setLocal === 'function') {
  var routed = routePebbleHttpEvent({
    body: local('http_request_body'),
    headers: local('http_request_headers'),
    path: local('http_request_path'),
    expectedToken: local('expected_token'),
    clientIp: local('http_request_ip_address_v4'),
  });
  var outKeys = Object.keys(routed);
  for (var i = 0; i < outKeys.length; i++) {
    setLocal(outKeys[i], routed[outKeys[i]]);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { routePebbleHttpEvent: routePebbleHttpEvent };
}
