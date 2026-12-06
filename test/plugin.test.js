'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_SRC = fs.readFileSync(path.join(ROOT, 'src/plugin/index.js'), 'utf8');
const { routePebbleHttpEvent } = require(path.join(ROOT, 'tasker/pebble_index_router.js'));

function createPluginHarness(options = {}) {
  const localStore = Object.assign({}, options.initialStorage || {});
  const secureStore = Object.assign({}, options.initialSecureStorage || {});
  let permissionState = options.permissionState ?? 'granted';
  let sourceHandler = null;
  let actionHandler = null;
  let configHandler = null;
  const refreshedSources = [];
  const logs = [];

  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const context = {
    console: {
      log: (...a) => logs.push({ level: 'log', msg: a.join(' ') }),
      error: (...a) => logs.push({ level: 'error', msg: a.join(' ') }),
      warn: (...a) => logs.push({ level: 'warn', msg: a.join(' ') }),
    },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(localStore, k) ? localStore[k] : null),
      setItem: (k, v) => { localStore[k] = String(v); },
      removeItem: (k) => { delete localStore[k]; },
    },
    Pebble: {
      registerSourceHandler: (fn) => { sourceHandler = fn; },
      registerActionHandler: (fn) => { actionHandler = fn; },
      registerConfigHandler: (fn) => { configHandler = fn; },
      refreshSources: (list) => { refreshedSources.push(list); },
      secureStorage: {
        getItem: async (k) => (Object.prototype.hasOwnProperty.call(secureStore, k) ? secureStore[k] : null),
        setItem: async (k, v) => { secureStore[k] = String(v); },
        removeItem: async (k) => { delete secureStore[k]; },
      },
      permissions: {
        query: async () => permissionState,
      },
    },
    fetch: fetchImpl,
    Date,
    Intl,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    RegExp,
  };

  vm.createContext(context);
  vm.runInContext(PLUGIN_SRC, context, { filename: 'src/plugin/index.js' });

  async function readSource(category, item) {
    assert.ok(sourceHandler, 'sourceHandler must be registered');
    return new Promise((resolve) => {
      sourceHandler({ category, item }, {
        data: (env) => resolve({ kind: 'data', envelope: env }),
        error: (code, message) => resolve({ kind: 'error', code, message }),
      });
    });
  }

  async function invokeAction(action, args) {
    assert.ok(actionHandler, 'actionHandler must be registered');
    return new Promise((resolve) => {
      actionHandler({ action, args }, {
        ok: (res) => resolve({ ok: true, ...res }),
        error: (code, message) => resolve({ ok: false, code, message }),
      });
    });
  }

  async function sendConfig(message) {
    assert.ok(configHandler, 'configHandler must be registered');
    return new Promise((resolve) => {
      configHandler(message, (reply) => resolve(reply));
    });
  }

  return {
    readSource,
    invokeAction,
    sendConfig,
    setPermission: (next) => { permissionState = next; },
    getRefreshed: () => refreshedSources,
    getLogs: () => logs,
    localStore,
    secureStore,
  };
}

async function withMockTaskerServer(handler) {
  const captured = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(rawBody);
      } catch (_) {
        json = null;
      }
      const record = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        rawBody,
        json,
      };
      captured.push(record);
      handler(record, res);
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    port: addr.port,
    captured,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('sources report configured state and single default destinations', async () => {
  const h = createPluginHarness({ permissionState: 'granted' });

  const notesCfg = await h.readSource('notes', 'configured');
  assert.equal(notesCfg.kind, 'data');
  assert.equal(notesCfg.envelope.instances[0].properties.configured.boolean.value, true);

  const notesDest = await h.readSource('notes', 'destination');
  assert.deepEqual(
    JSON.parse(JSON.stringify(notesDest.envelope.instances.map((i) => ({ id: i.instanceId, name: i.properties.name.shortText.text })))),
    [{ id: 'default', name: 'Tasker HTTP Bridge' }]
  );

  const lists = await h.readSource('reminders', 'list');
  assert.deepEqual(
    JSON.parse(JSON.stringify(lists.envelope.instances.map((i) => ({ id: i.instanceId, name: i.properties.name.shortText.text })))),
    [{ id: 'default', name: 'Tasker HTTP Bridge' }]
  );

  const chats = await h.readSource('agent', 'chats');
  assert.deepEqual(
    JSON.parse(JSON.stringify(chats.envelope.instances.map((i) => ({ id: i.instanceId, name: i.properties.name.shortText.text })))),
    [{ id: 'default', name: 'Tasker HTTP Bridge' }]
  );

  // Permission prompt/denied flips configured to false without network I/O.
  h.setPermission('prompt');
  const remCfg = await h.readSource('reminders', 'configured');
  assert.equal(remCfg.envelope.instances[0].properties.configured.boolean.value, false);

  // Category disable toggle flips only that category's configured source.
  h.setPermission('granted');
  await h.sendConfig({ type: 'saveConfig', config: { enableNotes: false, enableAgent: true } });
  const notesDisabled = await h.readSource('notes', 'configured');
  const agentEnabled = await h.readSource('agent', 'configured');
  assert.equal(notesDisabled.envelope.instances[0].properties.configured.boolean.value, false);
  assert.equal(agentEnabled.envelope.instances[0].properties.configured.boolean.value, true);
});

test('create_note sends verbatim text and complete metadata over local HTTP', async () => {
  const srv = await withMockTaskerServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: 'Saved to Obsidian' }));
  });

  try {
    const h = createPluginHarness();
    await h.sendConfig({ type: 'saveConfig', config: { port: srv.port } });

    const res = await h.invokeAction('create_note', {
      text: 'Remember to check tire pressure tomorrow morning',
      instanceId: 'default',
    });

    assert.equal(res.ok, true);
    assert.equal(res.text, 'Saved to Obsidian');
    assert.equal(srv.captured.length, 1);

    const req = srv.captured[0];
    assert.equal(req.url, '/tasker-http-bridge');
    assert.equal(req.headers['x-pebble-plugin'], 'tasker-http-bridge');
    assert.equal(req.headers['x-pebble-action'], 'create_note');

    const body = req.json;
    assert.equal(body.source, 'tasker-http-bridge');
    assert.equal(body.action, 'create_note');
    assert.equal(body.messageType, 'note');
    assert.equal(body.text, 'Remember to check tire pressure tomorrow morning');
    assert.equal(body.textOrigin, 'verbatim_transcript');
    assert.equal(body.destinationId, 'default');
    assert.match(body.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/);
    assert.match(body.timestampIso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(typeof body.timestampMs, 'number');
    assert.equal(typeof body.deviceTimezone, 'string');
    assert.ok(body.deliveryId.length > 8);
    assert.equal(body.rawArgs.text, 'Remember to check tire pressure tomorrow morning');
  } finally {
    await srv.close();
  }
});

test('create_reminder sends due_iso, UTC deadline, and lead time', async () => {
  const srv = await withMockTaskerServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Reminder added');
  });

  try {
    const h = createPluginHarness();
    await h.sendConfig({
      type: 'saveConfig',
      config: { port: srv.port },
    });

    const bad = await h.invokeAction('create_reminder', {
      title: 'Test',
      due_iso: 'not-a-date',
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'INVALID_ARGS');

    const res = await h.invokeAction('create_reminder', {
      title: 'Buy oat milk',
      due_iso: '2026-12-06T14:30:00-08:00',
      timezone: 'America/Los_Angeles',
      notify_before_ms: 900000,
      instanceId: 'default',
    });

    assert.equal(res.ok, true);
    assert.equal(res.text, 'Reminder added');

    const body = srv.captured[0].json;
    assert.equal(body.action, 'create_reminder');
    assert.equal(body.messageType, 'reminder');
    assert.equal(body.text, 'Buy oat milk');
    assert.equal(body.title, 'Buy oat milk');
    assert.equal(body.dueIso, '2026-12-06T14:30:00-08:00');
    assert.equal(body.deadline, '2026-12-06T22:30:00.000Z');
    assert.equal(body.dueEpochMs, Date.parse('2026-12-06T14:30:00-08:00'));
    assert.equal(body.timezone, 'America/Los_Angeles');
    assert.equal(body.notifyBeforeMs, 900000);
    assert.equal(body.notify_before_seconds, 900);
    assert.equal(body.destinationId, 'default');
  } finally {
    await srv.close();
  }
});

test('send_to_agent and trigger_tasker route variables and Bearer auth', async () => {
  const srv = await withMockTaskerServer((req, res) => {
    if (req.headers['authorization'] !== 'Bearer super-secret') {
      res.writeHead(401);
      res.end('Unauthorized');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: 'Car climate started at 70F' }));
  });

  try {
    const h = createPluginHarness();
    await h.sendConfig({
      type: 'saveConfig',
      config: { port: srv.port },
    });

    const unauth = await h.invokeAction('send_to_agent', { message: 'Warm up the car' });
    assert.equal(unauth.ok, false);
    assert.equal(unauth.code, 'AUTH_REQUIRED');

    await h.sendConfig({ type: 'setToken', token: 'super-secret' });

    const agentRes = await h.invokeAction('send_to_agent', {
      message: 'Turn on defroster',
      chat_id: 'default',
    });
    assert.equal(agentRes.ok, true);
    assert.equal(agentRes.text, 'Car climate started at 70F');
    assert.equal(srv.captured[1].json.chatId, 'default');

    const toolRes = await h.invokeAction('trigger_tasker', {
      event: 'camera_shutter',
      text: 'Take photo',
      original_utterance: 'snap a picture on my phone',
      variables: { timerSec: 3 },
    });
    assert.equal(toolRes.ok, true);
    const toolBody = srv.captured[2].json;
    assert.equal(toolBody.messageType, 'task');
    assert.equal(toolBody.event, 'camera_shutter');
    assert.equal(toolBody.originalUtterance, 'snap a picture on my phone');
    assert.deepEqual(toolBody.variables, { timerSec: 3 });

    // Confirm logs never leak Bearer secrets or user text.
    const allLogs = h.getLogs().map((l) => l.msg).join('\n');
    assert.equal(allLogs.includes('super-secret'), false);
    assert.equal(allLogs.includes('Turn on defroster'), false);
  } finally {
    await srv.close();
  }
});

test('error mapping handles NotAllowedError and unreachable Tasker', async () => {
  const hDenied = createPluginHarness({
    fetchImpl: async () => {
      const err = new Error('Blocked by permission policy');
      err.name = 'NotAllowedError';
      throw err;
    },
  });
  const denied = await hDenied.invokeAction('create_note', { text: 'hello' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'PERMISSION_DENIED');

  const hDown = createPluginHarness();
  await hDown.sendConfig({ type: 'saveConfig', config: { port: 1 } });
  const down = await hDown.invokeAction('create_note', { text: 'hello' });
  assert.equal(down.ok, false);
  assert.equal(down.code, 'PLUGIN_UNAVAILABLE');
});

test('config handler locks host to 127.0.0.1, validates port/path, and runs sendTestEvent', async () => {
  const srv = await withMockTaskerServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: 'Tasker listener active!' }));
  });

  try {
    const h = createPluginHarness();
    const badPort = await h.sendConfig({
      type: 'saveConfig',
      config: { port: 70000 },
    });
    assert.equal(badPort.ok, false);

    const badPath = await h.sendConfig({
      type: 'saveConfig',
      config: { port: srv.port, path: '/bad path' },
    });
    assert.equal(badPath.ok, false);

    // Any supplied host override is ignored; endpoint always targets 127.0.0.1.
    const saved = await h.sendConfig({
      type: 'saveConfig',
      config: { host: 'example.com', port: srv.port },
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.url, `http://127.0.0.1:${srv.port}/tasker-http-bridge`);

    const testReply = await h.sendConfig({
      type: 'sendTestEvent',
      host: '192.168.1.99',
      port: srv.port,
      path: '/tasker-http-bridge',
    });
    assert.equal(testReply.ok, true);
    assert.equal(testReply.url, `http://127.0.0.1:${srv.port}/tasker-http-bridge`);
    assert.equal(testReply.status, 200);
    assert.equal(testReply.replyText, 'Tasker listener active!');
    assert.equal(srv.captured[0].json.messageType, 'test');
    assert.equal(srv.captured[0].json.test, true);
  } finally {
    await srv.close();
  }
});

test('tasker router normalizes both plugin events and Switchboard click/double-click/triple-click events', () => {
  const noteVars = routePebbleHttpEvent({
    path: '/tasker-http-bridge',
    headers: { 'X-Pebble-Plugin': 'tasker-http-bridge', Authorization: 'Bearer tok123' },
    expectedToken: 'tok123',
    clientIp: '127.0.0.1',
    body: JSON.stringify({
      source: 'tasker-http-bridge',
      action: 'create_note',
      messageType: 'note',
      text: 'Buy coffee beans',
      timestamp: '2026-12-05T18-10-00.000Z',
    }),
  });
  assert.equal(noteVars.pebble_source, 'plugin');
  assert.equal(noteVars.pebble_type, 'note');
  assert.equal(noteVars.pebble_text, 'Buy coffee beans');
  assert.equal(noteVars.pebble_authorized, 'true');
  assert.equal(noteVars.pebble_is_localhost, 'true');

  const doubleClickVars = routePebbleHttpEvent({
    path: '/index-gesture',
    headers: { 'X-Index-Trigger': 'double-click' },
    body: JSON.stringify({
      event: 'button',
      gesture: 'double-click',
      clicks: 2,
      pressedAt: 1796522749000,
      client: 'ring',
      payload: { mode: 'shutter' },
    }),
  });
  assert.equal(doubleClickVars.pebble_source, 'switchboard');
  assert.equal(doubleClickVars.pebble_type, 'double-click');
  assert.equal(doubleClickVars.pebble_clicks, '2');
  assert.equal(doubleClickVars.pebble_payload, '{"mode":"shutter"}');

  const holdVars = routePebbleHttpEvent({
    path: '/index-gesture',
    headers: { 'X-Index-Trigger': 'double-click-hold' },
    body: JSON.stringify({
      transcription: 'Start preconditioning the IONIQ 5',
      recordedAt: 1796522749000,
      client: 'ring',
    }),
  });
  assert.equal(holdVars.pebble_source, 'switchboard');
  assert.equal(holdVars.pebble_type, 'double-click-hold');
  assert.equal(holdVars.pebble_text, 'Start preconditioning the IONIQ 5');

  const badAuth = routePebbleHttpEvent({
    path: '/tasker-http-bridge',
    headers: { Authorization: 'Bearer wrong' },
    expectedToken: 'tok123',
    clientIp: '192.168.1.50',
    body: JSON.stringify({ source: 'tasker-http-bridge', messageType: 'note', text: 'x' }),
  });
  assert.equal(badAuth.pebble_authorized, 'false');
  assert.equal(badAuth.pebble_is_localhost, 'false');
});

test('pack-plugin-pbw.py builds a valid manifestVersion 2 plugin-only .pbw', () => {
  execFileSync('python3', ['scripts/pack-plugin-pbw.py', '.'], { cwd: ROOT, stdio: 'pipe' });
  const pbwPath = path.join(ROOT, 'build/tasker-http-bridge.pbw');
  assert.ok(fs.existsSync(pbwPath), 'build/tasker-http-bridge.pbw should exist');

  const listOut = execFileSync('unzip', ['-Z1', pbwPath], { encoding: 'utf8' }).trim().split('\n');
  assert.ok(listOut.includes('appinfo.json'));
  assert.ok(listOut.includes('src/plugin/index.js'));
  assert.ok(listOut.includes('src/config.html'));

  const appinfo = JSON.parse(execFileSync('unzip', ['-p', pbwPath, 'appinfo.json'], { encoding: 'utf8' }));
  assert.equal(appinfo.manifestVersion, 2);
  assert.equal(appinfo.projectType, 'plugin');
  assert.equal(appinfo.displayName, 'Tasker HTTP Bridge');
  assert.equal(appinfo.usesPermissions[0].name, 'LocalNetwork');
  assert.equal(appinfo.plugin.sources.length, 6);
  assert.equal(appinfo.plugin.actions.length, 4);
});

test('Tasker_HTTP_Bridge_Sample.tsk.xml is valid and sanitized', () => {
  const xmlPath = path.join(ROOT, 'tasker/Tasker_HTTP_Bridge_Sample.tsk.xml');
  assert.ok(fs.existsSync(xmlPath), 'tasker/Tasker_HTTP_Bridge_Sample.tsk.xml should exist');
  const xml = fs.readFileSync(xmlPath, 'utf8');
  assert.ok(xml.includes('<TaskerData'));
  assert.ok(xml.includes('<code>339</code>'));
  assert.ok(xml.includes('<Bundle sr="arg0">'));
  assert.ok(xml.includes('<Int sr="arg1" val="1"/>'));
  assert.ok(xml.includes('<Str sr="arg2" ve="3">http://192.0.2.10:8080/webhooks/example</Str>'));
  assert.ok(xml.includes('<Str sr="arg3" ve="3">'));
  assert.ok(xml.includes('<Str sr="arg5" ve="3">%http_request_body</Str>'));
  assert.ok(xml.includes('<Int sr="arg12" val="1"/>'));
  assert.ok(xml.includes('YOUR_WEBHOOK_SECRET'));
  assert.equal(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(xml), false);
});

test('Tasker_HTTP_Bridge_Sample.prf.xml has Event 2089, Only On Wifi=0, localhost guard, and is sanitized', () => {
  const prfPath = path.join(ROOT, 'tasker/Tasker_HTTP_Bridge_Sample.prf.xml');
  assert.ok(fs.existsSync(prfPath), 'tasker/Tasker_HTTP_Bridge_Sample.prf.xml should exist');
  const xml = fs.readFileSync(prfPath, 'utf8');
  assert.ok(xml.includes('<Profile'));
  assert.ok(xml.includes('<code>2089</code>'));
  assert.ok(xml.includes('<Int sr="arg1" val="1821"/>'));
  assert.ok(xml.includes('<Int sr="arg6" val="0"/>'));
  assert.ok(xml.includes('<code>137</code>'));
  assert.ok(xml.includes('%http_request_ip_address_v4'));
  assert.ok(xml.includes('<op>3</op>'));
  assert.ok(xml.includes('<code>339</code>'));
  assert.ok(xml.includes('%http_request_body'));
  assert.ok(xml.includes('192.0.2.10'));
  assert.ok(xml.includes('YOUR_WEBHOOK_SECRET'));
  assert.equal(/\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(xml), false);
});
