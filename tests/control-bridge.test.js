'use strict';
// Control bridge contract suite: loopback-only HTTP bridge exposing /v1 routes
// with bearer auth, discovery JSON, and status/start/interject/stop mapping.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { createControlBridge } = require('../lib/control-bridge');

function makeTempDiscovery() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsdivex-control-bridge-'));
  return { dir, file: path.join(dir, 'control.json') };
}

function makeControl(overrides = {}) {
  const calls = [];
  const control = {
    status() {
      calls.push({ method: 'status' });
      return { ok: true, running: false, phase: 'idle', goal: null, version: 1 };
    },
    start(arg) {
      calls.push({ method: 'start', arg });
      return { ok: true, started: true, goal: arg && arg.goal };
    },
    interject(text) {
      calls.push({ method: 'interject', text });
      return { ok: true, delivered: true };
    },
    stop() {
      calls.push({ method: 'stop' });
      return { ok: true, running: false };
    },
    ...overrides,
  };
  return { control, calls };
}

function request(base, route, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.token !== undefined) headers.Authorization = 'Bearer ' + options.token;
  let body;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers['Content-Type'] = 'application/json';
  }
  return fetch(base + route, { method: options.method || 'GET', headers, body });
}

test('start writes discovery JSON with generated token and reports bound address', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const logs = [];
  const bridge = createControlBridge({
    control,
    port: 0,
    discoveryPath: file,
    log: (line) => logs.push(line),
  });
  try {
    assert.match(bridge.token, /^[0-9a-f]{48}$/);
    const started = await bridge.start();
    assert.deepStrictEqual(started, {
      url: `http://127.0.0.1:${bridge.port}`,
      host: '127.0.0.1',
      port: bridge.port,
      token: bridge.token,
    });
    assert.ok(started.port > 0);
    assert.strictEqual(bridge.host, '127.0.0.1');
    assert.strictEqual(bridge.url, started.url);
    assert.strictEqual(bridge.discoveryPath, file);

    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(record.version, 1);
    assert.strictEqual(record.host, '127.0.0.1');
    assert.strictEqual(record.port, started.port);
    assert.strictEqual(record.url, started.url);
    assert.strictEqual(record.token, bridge.token);
    assert.strictEqual(record.pid, process.pid);
    assert.ok(!Number.isNaN(Date.parse(record.startedAt)), 'startedAt should be ISO timestamp');
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
    }
    for (const line of logs) {
      assert.ok(!line.includes(bridge.token), 'log lines must not contain the token');
    }
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('status requires bearer token and returns control.status() unchanged', async () => {
  const { dir, file } = makeTempDiscovery();
  const statusObject = { ok: true, running: true, phase: 'running', goal: 'demo', version: 1 };
  const { control } = makeControl({ status: () => statusObject });
  const bridge = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();

    const missing = await request(started.url, '/v1/status');
    assert.strictEqual(missing.status, 401);
    assert.deepStrictEqual(await missing.json(), { ok: false, error: 'unauthorized' });

    const wrong = await request(started.url, '/v1/status', { token: 'wrong-token' });
    assert.strictEqual(wrong.status, 401);

    const wrongScheme = await request(started.url, '/v1/status', {
      headers: { Authorization: 'Basic ' + bridge.token },
    });
    assert.strictEqual(wrongScheme.status, 401);

    const ok = await request(started.url, '/v1/status', { token: bridge.token });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), statusObject);
    assert.strictEqual(ok.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.strictEqual(ok.headers.get('cache-control'), 'no-store');
    assert.strictEqual(ok.headers.get('access-control-allow-origin'), null);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('uses supplied token when provided', async () => {
  const { control } = makeControl();
  const bridge = createControlBridge({ control, port: 0, token: 'fixed-token-123' });
  try {
    assert.strictEqual(bridge.token, 'fixed-token-123');
    const started = await bridge.start();
    assert.strictEqual(started.token, 'fixed-token-123');
    const ok = await request(started.url, '/v1/status', { token: 'fixed-token-123' });
    assert.strictEqual(ok.status, 200);
    const missing = await request(started.url, '/v1/status');
    assert.strictEqual(missing.status, 401);
  } finally {
    await bridge.close();
  }
});

test('start, interject and stop forward to control on success', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control, calls } = makeControl();
  const bridge = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();

    const startRes = await request(started.url, '/v1/start', {
      method: 'POST',
      token: bridge.token,
      body: { goal: 'open settings' },
    });
    assert.strictEqual(startRes.status, 200);
    assert.deepStrictEqual(await startRes.json(), { ok: true, started: true, goal: 'open settings' });

    const startDefault = await request(started.url, '/v1/start', {
      method: 'POST',
      token: bridge.token,
      body: {},
    });
    assert.strictEqual(startDefault.status, 200);

    const interjectRes = await request(started.url, '/v1/interject', {
      method: 'POST',
      token: bridge.token,
      body: { text: 'stop clicking there' },
    });
    assert.strictEqual(interjectRes.status, 200);
    assert.deepStrictEqual(await interjectRes.json(), { ok: true, delivered: true });

    const stopRes1 = await request(started.url, '/v1/stop', {
      method: 'POST',
      token: bridge.token,
      body: {},
    });
    assert.strictEqual(stopRes1.status, 200);
    const stopRes2 = await request(started.url, '/v1/stop', {
      method: 'POST',
      token: bridge.token,
      body: {},
    });
    assert.strictEqual(stopRes2.status, 200);

    assert.deepStrictEqual(calls, [
      { method: 'start', arg: { goal: 'open settings', source: 'harness' } },
      { method: 'start', arg: { goal: '', source: 'harness' } },
      { method: 'interject', text: 'stop clicking there' },
      { method: 'stop' },
      { method: 'stop' },
    ]);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('start maps busy/running to 409, validation to 400 and other failures to 500', async () => {
  const { control } = makeControl({
    start(arg) {
      if (arg.goal === 'busy') return { ok: false, code: 'busy' };
      if (arg.goal === 'running') return { ok: false, code: 'running' };
      if (arg.goal === 'empty') return { ok: false, code: 'empty_goal' };
      if (arg.goal === 'bad') return { ok: false, code: 'bad_request' };
      if (arg.goal === 'other') return { ok: false, code: 'internal' };
      if (arg.goal === 'throw') throw new Error('boom');
      return { ok: true };
    },
  });
  const bridge = createControlBridge({ control, port: 0 });
  try {
    const started = await bridge.start();
    const post = (goal) => request(started.url, '/v1/start', {
      method: 'POST',
      token: bridge.token,
      body: { goal },
    });

    const busy = await post('busy');
    assert.strictEqual(busy.status, 409);
    assert.deepStrictEqual(await busy.json(), { ok: false, code: 'busy' });

    const running = await post('running');
    assert.strictEqual(running.status, 409);

    const empty = await post('empty');
    assert.strictEqual(empty.status, 400);

    const bad = await post('bad');
    assert.strictEqual(bad.status, 400);

    const other = await post('other');
    assert.strictEqual(other.status, 500);
    assert.strictEqual(other.headers.get('content-type'), 'application/json; charset=utf-8');

    const thrown = await post('throw');
    assert.strictEqual(thrown.status, 500);
    const thrownBody = await thrown.json();
    assert.strictEqual(thrownBody.ok, false);
  } finally {
    await bridge.close();
  }
});

test('interject maps not_running/busy to 409, empty to 400 and other failures to 500', async () => {
  const received = [];
  const { control } = makeControl({
    interject(text) {
      received.push(text);
      if (text === 'not_running') return { ok: false, code: 'not_running' };
      if (text === 'busy') return { ok: false, code: 'busy' };
      if (text === 'empty') return { ok: false, code: 'empty' };
      if (text === '') return { ok: false, code: 'empty' };
      if (text === 'bad') return { ok: false, code: 'bad_request' };
      if (text === 'other') return { ok: false, code: 'internal' };
      if (text === 'throw') throw new Error('boom');
      return { ok: true };
    },
  });
  const bridge = createControlBridge({ control, port: 0 });
  try {
    const started = await bridge.start();
    const post = (text) => request(started.url, '/v1/interject', {
      method: 'POST',
      token: bridge.token,
      body: { text },
    });

    assert.strictEqual((await post('fine')).status, 200);
    assert.strictEqual((await post('not_running')).status, 409);
    assert.strictEqual((await post('busy')).status, 409);
    assert.strictEqual((await post('empty')).status, 400);
    assert.strictEqual((await post('bad')).status, 400);
    assert.strictEqual((await post('other')).status, 500);
    assert.strictEqual((await post('throw')).status, 500);
    assert.deepStrictEqual(received, ['fine', 'not_running', 'busy', 'empty', 'bad', 'other', 'throw']);

    const missingText = await request(started.url, '/v1/interject', {
      method: 'POST',
      token: bridge.token,
      body: {},
    });
    assert.strictEqual(missingText.status, 400);
    assert.strictEqual(received[received.length - 1], '');
  } finally {
    await bridge.close();
  }
});

test('stop is idempotent on idle and maps thrown errors to 500 JSON', async () => {
  const idleControl = makeControl({
    stop: () => ({ ok: false, code: 'not_running' }),
  }).control;
  const idleBridge = createControlBridge({ control: idleControl, port: 0 });
  try {
    const started = await idleBridge.start();
    const res = await request(started.url, '/v1/stop', {
      method: 'POST',
      token: idleBridge.token,
      body: {},
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual((await res.json()).ok, true);
  } finally {
    await idleBridge.close();
  }

  const throwControl = makeControl({
    stop: () => { throw new Error('stop failed'); },
  }).control;
  const throwBridge = createControlBridge({ control: throwControl, port: 0 });
  try {
    const started = await throwBridge.start();
    const res = await request(started.url, '/v1/stop', {
      method: 'POST',
      token: throwBridge.token,
      body: {},
    });
    assert.strictEqual(res.status, 500);
    assert.strictEqual(res.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.strictEqual((await res.json()).ok, false);
  } finally {
    await throwBridge.close();
  }
});

test('concurrent bridges isolate ports, tokens and discovery files', async () => {
  const temp = makeTempDiscovery();
  const fileA = path.join(temp.dir, 'a.json');
  const fileB = path.join(temp.dir, 'b.json');
  const a = makeControl({ status: () => ({ ok: true, who: 'A' }) });
  const b = makeControl({ status: () => ({ ok: true, who: 'B' }) });
  const bridgeA = createControlBridge({ control: a.control, port: 0, discoveryPath: fileA });
  const bridgeB = createControlBridge({ control: b.control, port: 0, discoveryPath: fileB });
  try {
    const [startedA, startedB] = await Promise.all([bridgeA.start(), bridgeB.start()]);
    assert.notStrictEqual(startedA.port, startedB.port);
    assert.notStrictEqual(startedA.token, startedB.token);

    const resA = await request(startedA.url, '/v1/status', { token: startedA.token });
    assert.strictEqual(resA.status, 200);
    assert.deepStrictEqual(await resA.json(), { ok: true, who: 'A' });

    const resB = await request(startedB.url, '/v1/status', { token: startedB.token });
    assert.strictEqual(resB.status, 200);
    assert.deepStrictEqual(await resB.json(), { ok: true, who: 'B' });

    const crossAtoB = await request(startedB.url, '/v1/status', { token: startedA.token });
    assert.strictEqual(crossAtoB.status, 401);
    const crossBtoA = await request(startedA.url, '/v1/status', { token: startedB.token });
    assert.strictEqual(crossBtoA.status, 401);

    assert.strictEqual(JSON.parse(fs.readFileSync(fileA, 'utf8')).token, bridgeA.token);
    assert.strictEqual(JSON.parse(fs.readFileSync(fileB, 'utf8')).token, bridgeB.token);
  } finally {
    await Promise.all([bridgeA.close(), bridgeB.close()]);
    assert.strictEqual(fs.existsSync(fileA), false);
    assert.strictEqual(fs.existsSync(fileB), false);
    fs.rmSync(temp.dir, { recursive: true, force: true });
  }
});

test('close removes discovery only when token and pid match and is safe twice', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const bridge = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();
    assert.strictEqual(fs.existsSync(file), true);

    await bridge.close();
    assert.strictEqual(fs.existsSync(file), false);
    await bridge.close();
    await assert.rejects(request(started.url, '/v1/status', { token: bridge.token }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const second = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    await second.start();
    fs.writeFileSync(file, JSON.stringify({ token: 'someone-else', pid: process.pid }));
    await second.close();
    assert.strictEqual(fs.existsSync(file), true, 'discovery owned by another token must survive');
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects unknown routes, unsupported methods, malformed and oversized JSON bodies', async () => {
  const { control, calls } = makeControl();
  const bridge = createControlBridge({ control, port: 0 });
  try {
    const started = await bridge.start();
    const token = bridge.token;

    const putStatus = await request(started.url, '/v1/status', { method: 'PUT', token });
    assert.strictEqual(putStatus.status, 405);
    assert.deepStrictEqual(await putStatus.json(), { ok: false, error: 'method_not_allowed' });
    assert.strictEqual(putStatus.headers.get('allow'), 'GET');

    const postStatus = await request(started.url, '/v1/status', { method: 'POST', token, body: {} });
    assert.strictEqual(postStatus.status, 405);

    const getStart = await request(started.url, '/v1/start', { token });
    assert.strictEqual(getStart.status, 405);

    const getUnknown = await request(started.url, '/v1/unknown', { token });
    assert.strictEqual(getUnknown.status, 404);
    assert.deepStrictEqual(await getUnknown.json(), { ok: false, error: 'not_found' });

    const postUnknown = await request(started.url, '/unknown', { method: 'POST', token, body: {} });
    assert.strictEqual(postUnknown.status, 404);

    const unauthenticatedUnknown = await request(started.url, '/v1/unknown');
    assert.strictEqual(unauthenticatedUnknown.status, 401);

    const malformed = await request(started.url, '/v1/start', {
      method: 'POST',
      token,
      rawBody: '{"goal":',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.strictEqual(malformed.status, 400);
    assert.deepStrictEqual(await malformed.json(), { ok: false, error: 'bad_request' });

    const nonObject = await request(started.url, '/v1/start', {
      method: 'POST',
      token,
      rawBody: '[]',
      headers: { 'Content-Type': 'application/json' },
    });
    assert.strictEqual(nonObject.status, 400);

    const oversized = await request(started.url, '/v1/start', {
      method: 'POST',
      token,
      rawBody: JSON.stringify({ goal: 'x'.repeat(70 * 1024) }),
      headers: { 'Content-Type': 'application/json' },
    });
    assert.strictEqual(oversized.status, 413);
    assert.deepStrictEqual(await oversized.json(), { ok: false, error: 'payload_too_large' });

    // Malformed and oversized bodies must never reach control or crash the server.
    assert.deepStrictEqual(calls, []);
    const stillAlive = await request(started.url, '/v1/status', { token });
    assert.strictEqual(stillAlive.status, 200);
  } finally {
    await bridge.close();
  }
});

test('falls back to ephemeral port when preferred port is in use, strictPort rejects', async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const occupiedPort = blocker.address().port;
  const { control } = makeControl();
  const bridge = createControlBridge({ control, port: occupiedPort });
  const strict = createControlBridge({ control, port: occupiedPort, strictPort: true });
  try {
    const started = await bridge.start();
    assert.notStrictEqual(started.port, occupiedPort);
    assert.ok(started.port > 0);
    assert.strictEqual(bridge.port, started.port);

    await assert.rejects(strict.start(), (err) => err && err.code === 'EADDRINUSE');
  } finally {
    await bridge.close();
    await strict.close();
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('helper route requires auth and forwards allowlisted helper commands', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const helperCalls = [];
  const helper = {
    async send(command, timeoutMs) {
      helperCalls.push({ command, timeoutMs });
      if (command.cmd === 'status') throw new Error('helper exploded');
      return { ok: true, echo: command };
    },
  };
  const bridge = createControlBridge({ control, helper, helperTimeoutMs: 12345, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();

    const missingAuth = await request(started.url, '/v1/helper', { method: 'POST', body: { cmd: 'capture' } });
    assert.strictEqual(missingAuth.status, 401);

    const getHelper = await request(started.url, '/v1/helper', { token: bridge.token });
    assert.strictEqual(getHelper.status, 405);

    const capture = await request(started.url, '/v1/helper', {
      method: 'POST',
      token: bridge.token,
      body: { id: 'caller-id', cmd: 'capture', fast: true, no_snapshot: true },
    });
    assert.strictEqual(capture.status, 200);
    assert.deepStrictEqual(await capture.json(), {
      ok: true,
      echo: { cmd: 'capture', fast: true, no_snapshot: true },
    });
    assert.strictEqual(helperCalls.length, 1);
    assert.strictEqual(helperCalls[0].timeoutMs, 12345);
    assert.strictEqual(helperCalls[0].command.id, undefined, 'bridge must strip caller-supplied id');

    const sequence = {
      cmd: 'sequence',
      steps: [
        { cmd: 'win', action: 'focus', owner_contains: 'Notepad' },
        { cmd: 'click', x: 100, y: 100, wait: true },
      ],
    };
    const seq = await request(started.url, '/v1/helper', { method: 'POST', token: bridge.token, body: sequence });
    assert.strictEqual(seq.status, 200);
    assert.deepStrictEqual((await seq.json()).echo, sequence);

    const badCmd = await request(started.url, '/v1/helper', {
      method: 'POST',
      token: bridge.token,
      body: { cmd: 'quit' },
    });
    assert.strictEqual(badCmd.status, 400);
    assert.deepStrictEqual(await badCmd.json(), { ok: false, error: 'unsupported_helper_command', cmd: 'quit' });

    const missingCmd = await request(started.url, '/v1/helper', {
      method: 'POST',
      token: bridge.token,
      body: { x: 1 },
    });
    assert.strictEqual(missingCmd.status, 400);
    assert.deepStrictEqual(await missingCmd.json(), { ok: false, error: 'bad_request' });

    const boom = await request(started.url, '/v1/helper', {
      method: 'POST',
      token: bridge.token,
      body: { cmd: 'status' },
    });
    assert.strictEqual(boom.status, 502);
    const boomBody = await boom.json();
    assert.strictEqual(boomBody.ok, false);
    assert.strictEqual(boomBody.error, 'helper_error');
    assert.match(boomBody.message, /helper exploded/);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('helper route reports 503 when no helper is attached', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const bridge = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();
    const res = await request(started.url, '/v1/helper', {
      method: 'POST',
      token: bridge.token,
      body: { cmd: 'status' },
    });
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(await res.json(), { ok: false, error: 'helper_unavailable' });
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vision route requires auth, forwards one request, and maps errors', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const visionCalls = [];
  const vision = async (body) => {
    visionCalls.push(body);
    if (body.mode === 'missing') return { ok: false, code: 'missing_api_key', error: 'no key' };
    if (body.mode === 'boom') throw new Error('vision exploded');
    return { ok: true, text: '{"cards":[]}', model: 'm', latency_ms: 12 };
  };
  const bridge = createControlBridge({ control, vision, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();
    const missingAuth = await request(started.url, '/v1/vision', { method: 'POST', body: { path: 'x.png', prompt: 'p' } });
    assert.strictEqual(missingAuth.status, 401);
    const getVision = await request(started.url, '/v1/vision', { token: bridge.token });
    assert.strictEqual(getVision.status, 405);
    const ok = await request(started.url, '/v1/vision', { method: 'POST', token: bridge.token, body: { path: 'x.png', prompt: 'read' } });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(await ok.json(), { ok: true, text: '{"cards":[]}', model: 'm', latency_ms: 12 });
    assert.deepStrictEqual(visionCalls[0], { path: 'x.png', prompt: 'read' });
    const missing = await request(started.url, '/v1/vision', { method: 'POST', token: bridge.token, body: { mode: 'missing' } });
    assert.strictEqual(missing.status, 400);
    assert.strictEqual((await missing.json()).error, 'no key');
    const boom = await request(started.url, '/v1/vision', { method: 'POST', token: bridge.token, body: { mode: 'boom' } });
    assert.strictEqual(boom.status, 502);
    const boomBody = await boom.json();
    assert.strictEqual(boomBody.error, 'vision_error');
    assert.match(boomBody.message, /vision exploded/);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vision route reports 503 when no vision handler is attached', async () => {
  const { dir, file } = makeTempDiscovery();
  const { control } = makeControl();
  const bridge = createControlBridge({ control, port: 0, discoveryPath: file });
  try {
    const started = await bridge.start();
    const res = await request(started.url, '/v1/vision', { method: 'POST', token: bridge.token, body: { path: 'x.png', prompt: 'p' } });
    assert.strictEqual(res.status, 503);
    assert.deepStrictEqual(await res.json(), { ok: false, error: 'vision_unavailable' });
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects any non-loopback host and missing control', () => {
  const { control } = makeControl();
  assert.throws(() => createControlBridge({ control, host: '0.0.0.0' }), /loopback/);
  assert.throws(() => createControlBridge({ control, host: 'localhost' }), /loopback/);
  assert.throws(() => createControlBridge({ control, host: '::1' }), /loopback/);
  assert.throws(() => createControlBridge({}), /control/);
});
