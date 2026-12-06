// Copyright 2026 ADeeds
// SPDX-License-Identifier: Apache-2.0
//
// Tasker HTTP Bridge Index Plugin (ES2020, runs in QuickJS/JSC inside JsPlugin)
// Sends Index notes, reminders, list items, agent transcripts, and custom triggers
// to Tasker's local HTTP Request event server over loopback/LAN HTTP.

var PLUGIN_VERSION = '0.1.0';
var CONFIG_KEY = 'tasker_http_bridge_config_v1';
var LEGACY_CONFIG_KEY = 'pebble_tasker_config_v1';
var TOKEN_KEY = 'auth_token';
var SOURCE_VALID_MS = 60 * 1000;
var LIST_VALID_MS = 5 * 60 * 1000;
var MAX_REPLY_TEXT = 1000;

var ALL_SOURCES = [
  'notes/configured',
  'notes/destination',
  'reminders/configured',
  'reminders/list',
  'agent/configured',
  'agent/chats',
];

var DEFAULT_CONFIG = {
  enabled: true,
  host: '127.0.0.1',
  port: 1821,
  path: '/tasker-http-bridge',
  enableNotes: true,
  enableReminders: true,
  enableAgent: true,
  reminderLists: ['Shopping', 'Todo'],
  agentProfiles: ['Default', 'Home'],
  tested: false,
};

function shortText(text) {
  return { shortText: { text: String(text) } };
}

function booleanShape(value, label) {
  return {
    boolean: { value: Boolean(value) },
    shortText: { text: label },
  };
}

function normalizePath(raw) {
  var p = typeof raw === 'string' ? raw.trim() : '';
  if (!p) return '/tasker-http-bridge';
  return p.charAt(0) === '/' ? p : '/' + p;
}

function normalizeHost(raw) {
  var h = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!h) return '127.0.0.1';
  return h.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

function isPrivateIpv4(host) {
  var parts = host.split('.');
  if (parts.length !== 4) return false;
  var octets = [];
  for (var i = 0; i < 4; i++) {
    if (!/^\d+$/.test(parts[i])) return false;
    var n = Number(parts[i]);
    if (n < 0 || n > 255) return false;
    octets.push(n);
  }
  if (octets[0] === 10 || octets[0] === 127) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 169 && octets[1] === 254) return true;
  return false;
}

function isLocalHost(host) {
  if (!host) return false;
  if (host === 'localhost' || host === '::1') return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') ||
      host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return true;
  }
  return isPrivateIpv4(host);
}

function validateEndpoint(hostRaw, portRaw, pathRaw) {
  var host = normalizeHost(hostRaw);
  if (!isLocalHost(host)) {
    return {
      ok: false,
      error: 'Host must be localhost, 127.0.0.1, ::1, a private LAN IP, or .local/.internal/.home.arpa.',
    };
  }
  var port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: 'Port must be an integer between 1 and 65535.' };
  }
  var path = normalizePath(pathRaw);
  if (/\s/.test(path)) {
    return { ok: false, error: 'Path cannot contain whitespace.' };
  }
  var urlHost = host.indexOf(':') !== -1 ? '[' + host + ']' : host;
  return {
    ok: true,
    host: host,
    port: port,
    path: path,
    url: 'http://' + urlHost + ':' + port + path,
  };
}

function slugify(name) {
  var slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'item';
}

function normalizeEntries(input, fallback) {
  var rawList;
  if (Array.isArray(input)) {
    rawList = input;
  } else if (typeof input === 'string') {
    rawList = input.split(/\r?\n/);
  } else {
    return fallback.slice();
  }
  var seenNames = Object.create(null);
  var seenIds = Object.create(null);
  var entries = [];
  for (var i = 0; i < rawList.length; i++) {
    var name = String(rawList[i] || '').trim();
    if (!name) continue;
    var key = name.toLowerCase();
    if (seenNames[key]) continue;
    seenNames[key] = true;
    var baseId = slugify(name);
    var id = baseId;
    var suffix = 2;
    while (seenIds[id]) {
      id = baseId + '-' + suffix;
      suffix += 1;
    }
    seenIds[id] = true;
    entries.push({ id: id, name: name });
  }
  return entries;
}

function loadConfig() {
  var cfg = {
    enabled: DEFAULT_CONFIG.enabled,
    host: DEFAULT_CONFIG.host,
    port: DEFAULT_CONFIG.port,
    path: DEFAULT_CONFIG.path,
    enableNotes: DEFAULT_CONFIG.enableNotes,
    enableReminders: DEFAULT_CONFIG.enableReminders,
    enableAgent: DEFAULT_CONFIG.enableAgent,
    reminderLists: DEFAULT_CONFIG.reminderLists.slice(),
    agentProfiles: DEFAULT_CONFIG.agentProfiles.slice(),
    tested: DEFAULT_CONFIG.tested,
  };
  try {
    var raw = localStorage.getItem(CONFIG_KEY) || localStorage.getItem(LEGACY_CONFIG_KEY);
    if (!raw) return cfg;
    var parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return cfg;
    if (typeof parsed.enabled === 'boolean') cfg.enabled = parsed.enabled;
    if (typeof parsed.host === 'string' && parsed.host.trim()) cfg.host = normalizeHost(parsed.host);
    if (Number.isInteger(Number(parsed.port))) cfg.port = Number(parsed.port);
    if (typeof parsed.path === 'string' && parsed.path.trim()) cfg.path = normalizePath(parsed.path);
    if (typeof parsed.enableNotes === 'boolean') cfg.enableNotes = parsed.enableNotes;
    if (typeof parsed.enableReminders === 'boolean') cfg.enableReminders = parsed.enableReminders;
    if (typeof parsed.enableAgent === 'boolean') cfg.enableAgent = parsed.enableAgent;
    if (Array.isArray(parsed.reminderLists)) {
      cfg.reminderLists = normalizeEntries(parsed.reminderLists, []).map(function (e) { return e.name; });
    }
    if (Array.isArray(parsed.agentProfiles)) {
      cfg.agentProfiles = normalizeEntries(parsed.agentProfiles, []).map(function (e) { return e.name; });
    }
    if (typeof parsed.tested === 'boolean') cfg.tested = parsed.tested;
  } catch (e) {
    console.error('Failed to read Tasker config from localStorage');
  }
  return cfg;
}

function saveConfig(cfg) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
}

async function getToken() {
  try {
    if (!Pebble.secureStorage || typeof Pebble.secureStorage.getItem !== 'function') return null;
    var value = await Pebble.secureStorage.getItem(TOKEN_KEY);
    return value && String(value).trim() ? String(value).trim() : null;
  } catch (e) {
    console.error('Failed to read token from secureStorage');
    return null;
  }
}

async function setToken(token) {
  if (!Pebble.secureStorage || typeof Pebble.secureStorage.setItem !== 'function') {
    throw new Error('secureStorage is unavailable');
  }
  var trimmed = String(token || '').trim();
  if (!trimmed) {
    await clearToken();
    return false;
  }
  await Pebble.secureStorage.setItem(TOKEN_KEY, trimmed);
  return true;
}

async function clearToken() {
  if (!Pebble.secureStorage || typeof Pebble.secureStorage.removeItem !== 'function') return;
  await Pebble.secureStorage.removeItem(TOKEN_KEY);
}

async function queryLocalNetworkPermission() {
  try {
    if (Pebble.permissions && typeof Pebble.permissions.query === 'function') {
      var result = await Pebble.permissions.query('LocalNetwork');
      if (result === 'granted' || result === 'prompt' || result === 'denied') return result;
    }
  } catch (e) {
    console.error('Failed to query LocalNetwork permission');
  }
  return 'unknown';
}

function safeTimeZone() {
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (tz) return tz;
    }
  } catch (e) {
    // Ignore Intl errors in minimal JS runtimes.
  }
  return 'UTC';
}

function randomHex(len) {
  var out = '';
  var chars = '0123456789abcdef';
  for (var i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * 16));
  }
  return out;
}

function buildEnvelope(opts) {
  var now = opts.now instanceof Date ? opts.now : new Date();
  var timestampIso = now.toISOString();
  var timestamp = timestampIso.replace(/:/g, '-');
  var timestampMs = now.getTime();
  var envelope = {
    source: 'tasker-http-bridge',
    pluginVersion: PLUGIN_VERSION,
    deliveryId: timestampMs + '-' + randomHex(8),
    action: opts.action,
    messageType: opts.messageType,
    text: opts.text,
    textOrigin: opts.textOrigin,
    timestamp: timestamp,
    timestampIso: timestampIso,
    timestampMs: timestampMs,
    deviceTimezone: safeTimeZone(),
  };
  var fields = opts.fields || {};
  var keys = Object.keys(fields);
  for (var i = 0; i < keys.length; i++) {
    envelope[keys[i]] = fields[keys[i]];
  }
  envelope.rawArgs = opts.rawArgs || {};
  return envelope;
}

function parseTaskerReply(rawText, defaultText) {
  var trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) return { ok: true, text: defaultText, semanticResult: null };
  try {
    var parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.ok === false) {
        return {
          ok: false,
          code: typeof parsed.code === 'string' ? parsed.code : 'PLUGIN_UNAVAILABLE',
          message: typeof parsed.message === 'string' ? parsed.message : 'Tasker returned an error.',
        };
      }
      var text = typeof parsed.text === 'string' && parsed.text.trim()
        ? parsed.text.trim()
        : (typeof parsed.message === 'string' && parsed.message.trim() ? parsed.message.trim() : defaultText);
      var semanticResult = null;
      if (parsed.semanticResult !== undefined && parsed.semanticResult !== null) {
        semanticResult = typeof parsed.semanticResult === 'string'
          ? parsed.semanticResult
          : JSON.stringify(parsed.semanticResult);
      }
      return { ok: true, text: text.slice(0, MAX_REPLY_TEXT), semanticResult: semanticResult };
    }
  } catch (e) {
    // Plain text response from Tasker's HTTP Response action.
  }
  return { ok: true, text: trimmed.slice(0, MAX_REPLY_TEXT), semanticResult: null };
}

async function postToTasker(endpoint, envelope, defaultReplyText) {
  var headers = {
    'Content-Type': 'application/json',
    'X-Pebble-Plugin': 'tasker-http-bridge',
    'X-Pebble-Action': envelope.action,
  };
  var token = await getToken();
  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }

  var response;
  try {
    response = await fetch(endpoint.url, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(envelope),
    });
  } catch (err) {
    var errName = err && err.name ? String(err.name) : '';
    console.error('Tasker HTTP fetch failed for action ' + envelope.action + ': ' + (errName || 'network_error'));
    if (errName === 'NotAllowedError') {
      return {
        ok: false,
        code: 'PERMISSION_DENIED',
        message: 'Allow Local Network permission for Tasker in Pebble settings.',
      };
    }
    return {
      ok: false,
      code: 'PLUGIN_UNAVAILABLE',
      message: 'Could not reach Tasker at ' + endpoint.url + '. Ensure Tasker HTTP Request profile is active.',
    };
  }

  var bodyText = '';
  try {
    bodyText = await response.text();
  } catch (e) {
    bodyText = '';
  }

  if (response.status === 401 || response.status === 403) {
    console.error('Tasker HTTP auth failed for action ' + envelope.action + ': status ' + response.status);
    return {
      ok: false,
      code: 'AUTH_REQUIRED',
      message: 'Tasker rejected the Bearer token (HTTP ' + response.status + '). Check plugin settings.',
    };
  }

  if (!response.ok) {
    console.error('Tasker HTTP non-2xx for action ' + envelope.action + ': status ' + response.status);
    return {
      ok: false,
      code: 'PLUGIN_UNAVAILABLE',
      message: 'Tasker returned HTTP ' + response.status + '.',
    };
  }

  var parsedReply = parseTaskerReply(bodyText, defaultReplyText);
  if (!parsedReply.ok) {
    return parsedReply;
  }
  return {
    ok: true,
    status: response.status,
    text: parsedReply.text,
    semanticResult: parsedReply.semanticResult,
  };
}

function isCategoryEnabled(cfg, category) {
  if (!cfg.enabled) return false;
  if (category === 'notes') return cfg.enableNotes;
  if (category === 'reminders') return cfg.enableReminders;
  if (category === 'agent') return cfg.enableAgent;
  return false;
}

function resolveReminderList(cfg, instanceId) {
  var entries = normalizeEntries(cfg.reminderLists, []);
  if (!instanceId) {
    return { listId: null, list: null };
  }
  var needle = String(instanceId).trim();
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].id === needle || entries[i].name.toLowerCase() === needle.toLowerCase()) {
      return { listId: entries[i].id, list: entries[i].name };
    }
  }
  return { listId: needle, list: needle };
}

function resolveAgentProfile(cfg, chatId) {
  var entries = normalizeEntries(cfg.agentProfiles, []);
  if (chatId === undefined || chatId === null || !String(chatId).trim()) {
    return { chatId: null, profile: entries.length > 0 ? entries[0].name : null };
  }
  var needle = String(chatId).trim();
  for (var i = 0; i < entries.length; i++) {
    if (entries[i].id === needle || entries[i].name.toLowerCase() === needle.toLowerCase()) {
      return { chatId: entries[i].id, profile: entries[i].name };
    }
  }
  return { chatId: needle, profile: needle };
}

Pebble.registerSourceHandler(async function (request, respond) {
  var cfg = loadConfig();
  var endpoint = validateEndpoint(cfg.host, cfg.port, cfg.path);

  if (request.item === 'configured' &&
      (request.category === 'notes' || request.category === 'reminders' || request.category === 'agent')) {
    var perm = await queryLocalNetworkPermission();
    var categoryOn = isCategoryEnabled(cfg, request.category);
    var permOk = perm === 'granted' || (perm === 'unknown' && cfg.tested === true);
    var configured = Boolean(categoryOn && endpoint.ok && permOk);
    var label = configured ? 'Ready' : (!categoryOn ? 'Disabled' : 'Setup');
    respond.data({
      validUntilMs: Date.now() + SOURCE_VALID_MS,
      instances: [{
        instanceId: 'tasker-' + request.category,
        properties: {
          name: shortText('Tasker HTTP Bridge'),
          configured: booleanShape(configured, label),
        },
      }],
    });
    return;
  }

  if (request.category === 'notes' && request.item === 'destination') {
    respond.data({
      validUntilMs: Date.now() + LIST_VALID_MS,
      instances: [{
        instanceId: 'default',
        properties: { name: shortText('Tasker HTTP Bridge') },
      }],
    });
    return;
  }

  if (request.category === 'reminders' && request.item === 'list') {
    var lists = normalizeEntries(cfg.reminderLists, []);
    respond.data({
      validUntilMs: Date.now() + LIST_VALID_MS,
      instances: lists.map(function (entry) {
        return {
          instanceId: entry.id,
          properties: { name: shortText(entry.name) },
        };
      }),
    });
    return;
  }

  if (request.category === 'agent' && request.item === 'chats') {
    var profiles = normalizeEntries(cfg.agentProfiles, []);
    respond.data({
      validUntilMs: Date.now() + LIST_VALID_MS,
      instances: profiles.map(function (entry) {
        return {
          instanceId: entry.id,
          properties: { name: shortText(entry.name) },
        };
      }),
    });
    return;
  }

  console.error('Unsupported source requested: ' + request.category + '/' + request.item);
  respond.error('INVALID_REQUEST', 'Unsupported source: ' + request.category + '/' + request.item);
});

Pebble.registerActionHandler(async function (request, respond) {
  var cfg = loadConfig();
  var endpoint = validateEndpoint(cfg.host, cfg.port, cfg.path);
  if (!endpoint.ok) {
    respond.error('INVALID_REQUEST', endpoint.error);
    return;
  }

  var args = request.args && typeof request.args === 'object' ? request.args : {};
  var action = request.action;
  var envelope;
  var defaultReply = 'Sent to Tasker.';

  if (action === 'create_note') {
    if (!cfg.enabled || !cfg.enableNotes) {
      respond.error('PLUGIN_UNAVAILABLE', 'Tasker notes destination is disabled in settings.');
      return;
    }
    var noteText = typeof args.text === 'string' ? args.text.trim() : '';
    if (!noteText) {
      respond.error('INVALID_ARGS', 'text must be a non-empty string.');
      return;
    }
    var noteFields = {
      destinationId: typeof args.instanceId === 'string' && args.instanceId.trim() ? args.instanceId.trim() : 'default',
    };
    if (args.location && typeof args.location === 'object') {
      noteFields.location = args.location;
    }
    envelope = buildEnvelope({
      action: 'create_note',
      messageType: 'note',
      text: noteText,
      textOrigin: 'verbatim_transcript',
      fields: noteFields,
      rawArgs: args,
    });
    defaultReply = 'Sent note to Tasker.';
  } else if (action === 'create_reminder') {
    if (!cfg.enabled || !cfg.enableReminders) {
      respond.error('PLUGIN_UNAVAILABLE', 'Tasker reminders destination is disabled in settings.');
      return;
    }
    var title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) {
      respond.error('INVALID_ARGS', 'title must be a non-empty string.');
      return;
    }
    var dueIso = null;
    var deadline = null;
    var dueEpochMs = null;
    if (args.due_iso !== undefined && args.due_iso !== null && args.due_iso !== '') {
      if (typeof args.due_iso !== 'string') {
        respond.error('INVALID_ARGS', 'due_iso must be an ISO-8601 date-time string.');
        return;
      }
      var parsedDue = new Date(args.due_iso);
      if (isNaN(parsedDue.getTime())) {
        respond.error('INVALID_ARGS', 'due_iso is not a valid date-time.');
        return;
      }
      dueIso = args.due_iso;
      deadline = parsedDue.toISOString();
      dueEpochMs = parsedDue.getTime();
    }
    var notifyBeforeMs = null;
    var notifyBeforeSeconds = null;
    if (dueIso && args.notify_before_ms !== undefined && args.notify_before_ms !== null) {
      if (typeof args.notify_before_ms !== 'number' || !isFinite(args.notify_before_ms) || args.notify_before_ms < 0) {
        respond.error('INVALID_ARGS', 'notify_before_ms must be a non-negative number.');
        return;
      }
      notifyBeforeMs = Math.floor(args.notify_before_ms);
      notifyBeforeSeconds = Math.floor(notifyBeforeMs / 1000);
    }
    var listInfo = resolveReminderList(cfg, args.instanceId);
    var reminderFields = {
      title: title,
      dueIso: dueIso,
      deadline: deadline,
      dueEpochMs: dueEpochMs,
      timezone: typeof args.timezone === 'string' && args.timezone.trim() ? args.timezone.trim() : safeTimeZone(),
      notifyBeforeMs: notifyBeforeMs,
      notify_before_seconds: notifyBeforeSeconds,
      listId: listInfo.listId,
      list: listInfo.list,
    };
    if (args.location && typeof args.location === 'object') {
      reminderFields.location = args.location;
    }
    envelope = buildEnvelope({
      action: 'create_reminder',
      messageType: 'reminder',
      text: title,
      textOrigin: 'parsed_title',
      fields: reminderFields,
      rawArgs: args,
    });
    defaultReply = 'Sent reminder to Tasker.';
  } else if (action === 'send_to_agent') {
    if (!cfg.enabled || !cfg.enableAgent) {
      respond.error('PLUGIN_UNAVAILABLE', 'Tasker agent destination is disabled in settings.');
      return;
    }
    var message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!message) {
      respond.error('INVALID_ARGS', 'message must be a non-empty string.');
      return;
    }
    var profileInfo = resolveAgentProfile(cfg, args.chat_id);
    envelope = buildEnvelope({
      action: 'send_to_agent',
      messageType: 'agent',
      text: message,
      textOrigin: 'agent_or_verbatim',
      fields: {
        message: message,
        chatId: profileInfo.chatId,
        profile: profileInfo.profile,
      },
      rawArgs: args,
    });
    defaultReply = profileInfo.profile ? 'Sent to Tasker (' + profileInfo.profile + ').' : 'Sent to Tasker.';
  } else if (action === 'trigger_tasker') {
    if (!cfg.enabled) {
      respond.error('PLUGIN_UNAVAILABLE', 'Tasker plugin is disabled in settings.');
      return;
    }
    var eventName = typeof args.event === 'string' ? args.event.trim() : '';
    if (!eventName) {
      respond.error('INVALID_ARGS', 'event must be a non-empty string.');
      return;
    }
    var triggerText = typeof args.text === 'string' && args.text.trim()
      ? args.text.trim()
      : (typeof args.original_utterance === 'string' && args.original_utterance.trim()
        ? args.original_utterance.trim()
        : eventName);
    envelope = buildEnvelope({
      action: 'trigger_tasker',
      messageType: 'task',
      text: triggerText,
      textOrigin: 'llm_tool',
      fields: {
        event: eventName,
        originalUtterance: typeof args.original_utterance === 'string' && args.original_utterance.trim()
          ? args.original_utterance.trim()
          : null,
        variables: args.variables && typeof args.variables === 'object' && !Array.isArray(args.variables)
          ? args.variables
          : null,
      },
      rawArgs: args,
    });
    defaultReply = 'Triggered Tasker event: ' + eventName + '.';
  } else {
    console.error('Unsupported action requested: ' + action);
    respond.error('INVALID_REQUEST', 'Unsupported action: ' + action);
    return;
  }

  var outcome = await postToTasker(endpoint, envelope, defaultReply);
  if (!outcome.ok) {
    respond.error(outcome.code, outcome.message);
    return;
  }
  var okPayload = { text: outcome.text };
  if (outcome.semanticResult) {
    okPayload.semanticResult = outcome.semanticResult;
  }
  respond.ok(okPayload);
});

async function buildConfigState() {
  var cfg = loadConfig();
  var endpoint = validateEndpoint(cfg.host, cfg.port, cfg.path);
  var hasToken = Boolean(await getToken());
  var perm = await queryLocalNetworkPermission();
  return {
    config: cfg,
    hasToken: hasToken,
    permission: perm,
    url: endpoint.ok ? endpoint.url : null,
    endpointError: endpoint.ok ? null : endpoint.error,
  };
}

function refreshAllSources() {
  if (typeof Pebble.refreshSources === 'function') {
    Pebble.refreshSources(ALL_SOURCES);
  }
}

Pebble.registerConfigHandler(async function (message, respond) {
  var type = message && message.type;
  try {
    if (type === 'getState') {
      respond(await buildConfigState());
      return;
    }

    if (type === 'saveConfig') {
      var incoming = message.config && typeof message.config === 'object' ? message.config : {};
      var current = loadConfig();
      var nextHost = incoming.host !== undefined ? incoming.host : current.host;
      var nextPort = incoming.port !== undefined ? incoming.port : current.port;
      var nextPath = incoming.path !== undefined ? incoming.path : current.path;
      var endpoint = validateEndpoint(nextHost, nextPort, nextPath);
      if (!endpoint.ok) {
        respond({ ok: false, error: endpoint.error });
        return;
      }
      var nextCfg = {
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : current.enabled,
        host: endpoint.host,
        port: endpoint.port,
        path: endpoint.path,
        enableNotes: typeof incoming.enableNotes === 'boolean' ? incoming.enableNotes : current.enableNotes,
        enableReminders: typeof incoming.enableReminders === 'boolean' ? incoming.enableReminders : current.enableReminders,
        enableAgent: typeof incoming.enableAgent === 'boolean' ? incoming.enableAgent : current.enableAgent,
        reminderLists: incoming.reminderLists !== undefined
          ? normalizeEntries(incoming.reminderLists, []).map(function (e) { return e.name; })
          : current.reminderLists,
        agentProfiles: incoming.agentProfiles !== undefined
          ? normalizeEntries(incoming.agentProfiles, []).map(function (e) { return e.name; })
          : current.agentProfiles,
        tested: current.tested,
      };
      saveConfig(nextCfg);
      refreshAllSources();
      var savedState = await buildConfigState();
      savedState.ok = true;
      respond(savedState);
      return;
    }

    if (type === 'setToken') {
      var saved = await setToken(message.token);
      var tokenState = await buildConfigState();
      tokenState.ok = true;
      tokenState.tokenSaved = saved;
      respond(tokenState);
      return;
    }

    if (type === 'clearToken') {
      await clearToken();
      var clearedState = await buildConfigState();
      clearedState.ok = true;
      respond(clearedState);
      return;
    }

    if (type === 'sendTestEvent') {
      var cfg = loadConfig();
      var testEndpoint = validateEndpoint(
        message.host !== undefined ? message.host : cfg.host,
        message.port !== undefined ? message.port : cfg.port,
        message.path !== undefined ? message.path : cfg.path
      );
      if (!testEndpoint.ok) {
        respond({ ok: false, error: testEndpoint.error, permission: await queryLocalNetworkPermission() });
        return;
      }
      var testEnvelope = buildEnvelope({
        action: 'test',
        messageType: 'test',
        text: 'Tasker HTTP Bridge test event',
        textOrigin: 'config_test',
        fields: { test: true },
        rawArgs: { test: true },
      });
      var outcome = await postToTasker(testEndpoint, testEnvelope, 'Tasker responded OK.');
      if (outcome.ok) {
        cfg.tested = true;
        saveConfig(cfg);
        refreshAllSources();
      }
      respond({
        ok: outcome.ok,
        status: outcome.status || null,
        replyText: outcome.ok ? outcome.text : null,
        error: outcome.ok ? null : outcome.message,
        code: outcome.ok ? null : outcome.code,
        permission: await queryLocalNetworkPermission(),
        url: testEndpoint.url,
      });
      return;
    }

    respond({ ok: false, error: 'Unknown config request.' });
  } catch (err) {
    console.error('Config handler failed: ' + (err && err.message ? err.message : 'unknown'));
    respond({ ok: false, error: 'Failed to handle settings request.' });
  }
});
