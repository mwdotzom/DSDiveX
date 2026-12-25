'use strict';
// CLI contract tests for scripts/ctl.mjs. Each test spawns the real CLI against
// a temporary loopback stub implementing the Phase 2 /v1 bridge contract.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const CLI = path.join(__dirname, '..', 'scripts', 'ctl.mjs');
const TOKEN = 'test-control-token';

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) { resolve({}); return; }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function createStub(options = {}) {
  const token = options.token || TOKEN;
  const discoveryToken = options.discoveryToken !== undefined ? options.discoveryToken : token;
  const autoOutcome = options.autoOutcome
    || (options.autoComplete ? { state: 'done', completed: true, finalMessage: '任务完成。', logPath: 'C:/runs/run-1.json' } : null);
  const pollsBeforeIdle = options.pollsBeforeIdle ?? 1;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsdivex-ctl-'));
  const discoveryFile = path.join(tmpDir, 'control.json');
  const record = { startCount: 0, statusPolls: 0, stopCount: 0, interjections: [], helperBodies: [] };
  const snapshot = {
    ok: true,
    active: false,
    running: false,
    runId: null,
    goal: '',
    state: 'idle',
    step: 0,
    maxSteps: 50,
    message: '',
    finalMessage: '',
    result: '',
    error: '',
    completed: false,
    logPath: null,
    interjections: [],
    lastRun: null,
  };
  let seq = 0;
  let pollsUntilIdle = 0;

  function begin(goal) {
    seq += 1;
    record.interjections.length = 0;
    Object.assign(snapshot, {
      active: true,
      running: true,
      runId: `run-${seq}`,
      goal,
      state: 'running',
      step: 1,
      maxSteps: 50,
      message: `working on ${goal}`,
      finalMessage: '',
      result: '',
      error: '',
      completed: false,
      logPath: null,
      interjections: [],
      lastRun: null,
    });
    pollsUntilIdle = autoOutcome ? pollsBeforeIdle : 0;
  }

  function finish(outcome) {
    snapshot.active = false;
    snapshot.running = false;
    snapshot.state = outcome.state;
    snapshot.completed = !!outcome.completed;
    snapshot.finalMessage = outcome.finalMessage || '';
    snapshot.result = outcome.finalMessage || '';
    snapshot.message = outcome.finalMessage || '';
    snapshot.error = outcome.error || '';
    snapshot.logPath = outcome.logPath || snapshot.logPath || null;
    snapshot.lastRun = {
      id: snapshot.runId,
      runId: snapshot.runId,
      goal: snapshot.goal,
      state: snapshot.state,
      completed: snapshot.completed,
      finalMessage: snapshot.finalMessage,
      step: snapshot.step,
      maxSteps: snapshot.maxSteps,
      logPath: snapshot.logPath,
    };
    if (outcome.error) snapshot.lastRun.error = outcome.error;
  }

  async function handle(req, res) {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    if (req.method === 'GET' && pathname === '/v1/status') {
      record.statusPolls += 1;
      if (snapshot.active && autoOutcome) {
        if (pollsUntilIdle > 0) pollsUntilIdle -= 1;
        else finish(autoOutcome);
      }
      sendJson(res, 200, clone(snapshot));
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/start') {
      const body = await readJsonBody(req);
      if (body === null) { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
      if (snapshot.active) {
        sendJson(res, 409, { ok: false, error: 'a run is already active', code: 'busy' });
        return;
      }
      const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
      if (!goal) {
        sendJson(res, 400, { ok: false, error: 'goal is required', code: 'empty_goal' });
        return;
      }
      record.startCount += 1;
      begin(goal);
      sendJson(res, 200, { ok: true, started: true, runId: snapshot.runId, goal, mode: 'mock' });
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/interject') {
      const body = await readJsonBody(req);
      if (body === null) { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
      if (!snapshot.active) {
        sendJson(res, 409, { ok: false, error: 'agent is not running', code: 'not_running' });
        return;
      }
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) {
        sendJson(res, 400, { ok: false, error: 'text is required', code: 'empty' });
        return;
      }
      record.interjections.push(text);
      snapshot.interjections = record.interjections.slice();
      sendJson(res, 200, { ok: true, count: record.interjections.length });
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/stop') {
      record.stopCount += 1;
      if (!snapshot.active) {
        sendJson(res, 200, { ok: true, stopping: false, already_idle: true });
        return;
      }
      finish({
        state: 'stopped',
        completed: false,
        finalMessage: '已由用户终止。',
        logPath: 'C:/runs/run-stop.json',
      });
      sendJson(res, 200, { ok: true, stopping: true });
      return;
    }

    if (req.method === 'POST' && pathname === '/v1/helper') {
      const body = await readJsonBody(req);
      if (body === null) { sendJson(res, 400, { ok: false, error: 'bad_request' }); return; }
      record.helperBodies.push(body);
      if (body.cmd === 'sequence') {
        const steps = Array.isArray(body.steps) ? body.steps : [];
        sendJson(res, 200, {
          ok: true,
          count: steps.length,
          results: steps.map((s, i) => ({ ok: true, step_ms: i + 1, cmd: s && s.cmd })),
          total_ms: steps.length,
        });
        return;
      }
      if (body.cmd === 'bad') {
        sendJson(res, 200, { ok: false, error: 'step_failed', failed_index: 0, results: [] });
        return;
      }
      sendJson(res, 200, { ok: true, echo: body });
      return;
    }

    if (['/v1/status', '/v1/start', '/v1/interject', '/v1/stop', '/v1/helper'].includes(pathname)) {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    Promise.resolve(handle(req, res)).catch(() => {
      if (!res.writableEnded) sendJson(res, 500, { ok: false, error: 'internal_error' });
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}`;
  const discovery = {
    version: 1,
    host: '127.0.0.1',
    port,
    token: discoveryToken,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };
  if (options.includeUrl !== false) discovery.url = url;
  fs.writeFileSync(discoveryFile, JSON.stringify(discovery));

  async function close() {
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch (_) {
        resolve();
      }
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    tmpDir,
    discoveryFile,
    url,
    port,
    token: discoveryToken,
    record,
    snapshot,
    begin,
    finish,
    close,
  };
}

function runCtl(args, options = {}) {
  const env = { ...process.env };
  delete env.DSD_CONTROL_FILE;
  delete env.DSD_CONTROL_URL;
  delete env.DSD_CONTROL_TOKEN;
  Object.assign(env, options.env || {});
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: path.join(__dirname, '..'),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timer = null;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      reject(new Error(`ctl timed out: ${args.join(' ')}`));
    }, options.timeoutMs || 15000);
  });
}

function parseSingleJson(stdout) {
  const trimmed = stdout.trim();
  assert.ok(trimmed.length > 0, 'expected JSON on stdout');
  const lines = trimmed.split(/\r?\n/);
  assert.strictEqual(lines.length, 1, `expected one JSON document line, got: ${stdout}`);
  return JSON.parse(trimmed);
}

test('module exports pure helpers without running the CLI on import', async () => {
  const mod = await import(pathToFileURL(CLI).href);
  for (const name of ['parseArgs', 'resolveDiscovery', 'request', 'waitForIdle', 'main', 'defaultDiscoveryPath', 'isIdleStatus', 'exitCodeForFinalStatus']) {
    assert.strictEqual(typeof mod[name], 'function', `missing export ${name}`);
  }

  const parsed = mod.parseArgs(['start', 'open notepad', '--wait', '--timeout', '0.5', '--json']);
  assert.strictEqual(parsed.command, 'start');
  assert.deepStrictEqual(parsed.args, ['open notepad']);
  assert.strictEqual(parsed.wait, true);
  assert.strictEqual(parsed.json, true);
  assert.strictEqual(parsed.timeoutMs, 500);
  assert.throws(() => mod.parseArgs(['wait', '--timeout', 'nope']), /Invalid --timeout/);
  assert.throws(() => mod.parseArgs(['status', '--bogus']), /Unknown option/);

  assert.strictEqual(
    mod.defaultDiscoveryPath({ platform: 'win32', env: { APPDATA: 'C:/Users/op/AppData/Roaming' }, homedir: 'C:/Users/op' }),
    path.join('C:/Users/op/AppData/Roaming', 'dsdivex-mac', 'control.json'),
  );
  assert.strictEqual(
    mod.defaultDiscoveryPath({ platform: 'darwin', env: {}, homedir: '/home/op' }),
    path.join('/home/op', 'Library', 'Application Support', 'dsdivex-mac', 'control.json'),
  );
  assert.strictEqual(
    mod.defaultDiscoveryPath({ platform: 'linux', env: {}, homedir: '/home/op' }),
    path.join('/home/op', '.config', 'dsdivex-mac', 'control.json'),
  );

  assert.strictEqual(mod.normalizeDiscovery({ host: '127.0.0.1', port: 4555, token: 't' }).url, 'http://127.0.0.1:4555');
  assert.strictEqual(mod.normalizeDiscovery({ url: 'http://localhost:4555', token: 't' }).url, 'http://localhost:4555');
  assert.throws(() => mod.normalizeDiscovery({ host: '192.168.1.5', port: 4555, token: 't' }), /non-loopback/);
  assert.throws(() => mod.normalizeDiscovery({ url: 'https://127.0.0.1:4555', token: 't' }), /protocol/);

  assert.strictEqual(mod.isIdleStatus({ active: false, state: 'idle' }), true);
  assert.strictEqual(mod.isIdleStatus({ active: true, state: 'running' }), false);
  assert.strictEqual(mod.isIdleStatus({ running: false, state: 'done' }), true);
  assert.strictEqual(mod.exitCodeForFinalStatus({ active: false, state: 'done', completed: true }), 0);
  assert.strictEqual(mod.exitCodeForFinalStatus({ active: false, state: 'error', error: 'boom' }), 1);
  assert.strictEqual(mod.exitCodeForFinalStatus({ active: false, state: 'stopped' }), 2);
});

test('--help prints usage and exits 0', async () => {
  const r = await runCtl(['--help']);
  assert.strictEqual(r.code, 0, r.stderr);
  assert.match(r.stdout, /CALLING-SIDE PRESCRIPTIONS/);
  assert.match(r.stdout, /Never ask for or wait on a DeepSeek official API key/);
  assert.match(r.stdout, /Usage:/);
  assert.match(r.stdout, /start "<goal>"/);
  assert.match(r.stdout, /--timeout <seconds>/);
  assert.match(r.stdout, /\/v1\/status|control\.json|DSD_CONTROL_FILE/);
  assert.strictEqual(r.stderr, '');
});

test('status prints human-readable and --json snapshots', async () => {
  const stub = await createStub();
  try {
    const env = { DSD_CONTROL_FILE: stub.discoveryFile };
    const human = await runCtl(['status'], { env });
    assert.strictEqual(human.code, 0, human.stderr);
    assert.match(human.stdout, /ok: true/);
    assert.match(human.stdout, /state: idle/);
    assert.match(human.stdout, /active: false/);
    assert.strictEqual(human.stderr, '');

    const json = await runCtl(['status', '--json'], { env });
    assert.strictEqual(json.code, 0, json.stderr);
    const data = parseSingleJson(json.stdout);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.active, false);
    assert.strictEqual(data.running, false);
    assert.strictEqual(data.state, 'idle');
    assert.strictEqual(json.stderr, '');
  } finally {
    await stub.close();
  }
});

test('start, interject and stop drive the bridge and surface busy/HTTP errors', async () => {
  const stub = await createStub();
  try {
    const env = { DSD_CONTROL_FILE: stub.discoveryFile };

    const started = await runCtl(['start', 'open notepad'], { env });
    assert.strictEqual(started.code, 0, started.stderr);
    assert.match(started.stdout, /ok: true/);
    assert.match(started.stdout, /started: true/);
    assert.match(started.stdout, /goal: open notepad/);
    assert.strictEqual(stub.record.startCount, 1);

    const status = await runCtl(['status', '--json'], { env });
    assert.strictEqual(status.code, 0, status.stderr);
    let data = parseSingleJson(status.stdout);
    assert.strictEqual(data.active, true);
    assert.strictEqual(data.running, true);
    assert.strictEqual(data.state, 'running');
    assert.strictEqual(data.goal, 'open notepad');
    assert.match(data.message, /open notepad/);

    const busyStart = Date.now();
    const busy = await runCtl(['start', 'second task', '--wait', '--timeout', '5'], { env });
    assert.strictEqual(busy.code, 1, busy.stderr);
    assert.match(busy.stderr, /HTTP 409/);
    assert.match(busy.stderr, /a run is already active/);
    assert.match(busy.stderr, /code: busy/);
    assert.ok(Date.now() - busyStart < 3000, 'busy start should exit immediately instead of waiting');

    const interjected = await runCtl(['interject', 'click save', '--json'], { env });
    assert.strictEqual(interjected.code, 0, interjected.stderr);
    data = parseSingleJson(interjected.stdout);
    assert.deepStrictEqual(data, { ok: true, count: 1 });
    assert.deepStrictEqual(stub.record.interjections, ['click save']);

    const stopped = await runCtl(['stop', '--json'], { env });
    assert.strictEqual(stopped.code, 0, stopped.stderr);
    data = parseSingleJson(stopped.stdout);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.stopping, true);

    const finalStatus = await runCtl(['status'], { env });
    assert.strictEqual(finalStatus.code, 0, finalStatus.stderr);
    assert.match(finalStatus.stdout, /state: stopped/);
    assert.match(finalStatus.stdout, /finalMessage: .*终止/);
    assert.match(finalStatus.stdout, /active: false/);

    const lateInterject = await runCtl(['interject', 'too late'], { env });
    assert.strictEqual(lateInterject.code, 1, lateInterject.stderr);
    assert.match(lateInterject.stderr, /HTTP 409/);
    assert.match(lateInterject.stderr, /agent is not running/);
    assert.match(lateInterject.stderr, /code: not_running/);
  } finally {
    await stub.close();
  }
});

test('start --wait polls until done and returns the final status JSON', async () => {
  const stub = await createStub({ autoComplete: true, pollsBeforeIdle: 1 });
  try {
    const env = { DSD_CONTROL_FILE: stub.discoveryFile };
    const r = await runCtl(['start', 'finish task', '--wait', '--json', '--timeout', '5'], { env });
    assert.strictEqual(r.code, 0, r.stderr);
    assert.strictEqual(r.stderr, '');
    const data = parseSingleJson(r.stdout);
    assert.strictEqual(data.active, false);
    assert.strictEqual(data.state, 'done');
    assert.strictEqual(data.completed, true);
    assert.strictEqual(data.finalMessage, '任务完成。');
    assert.strictEqual(data.logPath, 'C:/runs/run-1.json');
    assert.strictEqual(data.lastRun.state, 'done');
    assert.ok(stub.record.statusPolls >= 2, `expected polling, got ${stub.record.statusPolls} status poll(s)`);

    const human = await runCtl(['start', 'human run', '--wait', '--timeout', '5'], { env });
    assert.strictEqual(human.code, 0, human.stderr);
    assert.match(human.stdout, /state: done/);
    assert.match(human.stdout, /completed: true/);
    assert.match(human.stdout, /finalMessage: 任务完成。/);
    assert.match(human.stdout, /logPath: C:\/runs\/run-1\.json/);
  } finally {
    await stub.close();
  }
});

test('wait prints the final status and maps completed/error/stopped outcomes to exit codes', async () => {
  const doneStub = await createStub({ autoComplete: true, pollsBeforeIdle: 0 });
  try {
    doneStub.begin('already running');
    const done = await runCtl(['wait', '--timeout', '5', '--json'], { env: { DSD_CONTROL_FILE: doneStub.discoveryFile } });
    assert.strictEqual(done.code, 0, done.stderr);
    const doneData = parseSingleJson(done.stdout);
    assert.strictEqual(doneData.active, false);
    assert.strictEqual(doneData.state, 'done');
    assert.strictEqual(doneData.completed, true);
    assert.strictEqual(doneData.goal, 'already running');
  } finally {
    await doneStub.close();
  }

  const errorStub = await createStub({
    autoComplete: true,
    pollsBeforeIdle: 0,
    autoOutcome: { state: 'error', completed: false, finalMessage: '运行失败：boom', error: 'boom', logPath: 'C:/runs/run-error.json' },
  });
  try {
    errorStub.begin('failing task');
    const failed = await runCtl(['wait', '--timeout', '5', '--json'], { env: { DSD_CONTROL_FILE: errorStub.discoveryFile } });
    assert.strictEqual(failed.code, 1, failed.stderr);
    const failedData = parseSingleJson(failed.stdout);
    assert.strictEqual(failedData.state, 'error');
    assert.strictEqual(failedData.error, 'boom');
    assert.strictEqual(failedData.finalMessage, '运行失败：boom');
  } finally {
    await errorStub.close();
  }

  const stoppedStub = await createStub({
    autoComplete: true,
    pollsBeforeIdle: 0,
    autoOutcome: { state: 'stopped', completed: false, finalMessage: '已由用户终止。', logPath: 'C:/runs/run-stopped.json' },
  });
  try {
    stoppedStub.begin('stopped task');
    const stopped = await runCtl(['wait', '--timeout', '5', '--json'], { env: { DSD_CONTROL_FILE: stoppedStub.discoveryFile } });
    assert.strictEqual(stopped.code, 2, stopped.stderr);
    const stoppedData = parseSingleJson(stopped.stdout);
    assert.strictEqual(stoppedData.state, 'stopped');
    assert.strictEqual(stoppedData.finalMessage, '已由用户终止。');
  } finally {
    await stoppedStub.close();
  }
});

test('wait times out with exit code 2 and a clear message', async () => {
  const stub = await createStub();
  try {
    stub.begin('long running task');
    const started = Date.now();
    const r = await runCtl(['wait', '--timeout', '0.15', '--json'], { env: { DSD_CONTROL_FILE: stub.discoveryFile } });
    assert.strictEqual(r.code, 2, r.stderr);
    assert.match(r.stderr, /Timed out after 0\.15s \(150ms\) waiting for DSDiveX to become idle/);
    assert.match(r.stderr, /running/);
    assert.strictEqual(r.stdout, '');
    assert.ok(Date.now() - started < 5000, 'timeout should honor the configured seconds');
  } finally {
    await stub.close();
  }
});

test('missing discovery file names the path and suggests starting the app', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsdivex-ctl-missing-'));
  const missingFile = path.join(dir, 'control.json');
  try {
    const r = await runCtl(['status'], { env: { DSD_CONTROL_FILE: missingFile } });
    assert.strictEqual(r.code, 2, r.stderr);
    assert.ok(r.stderr.includes(missingFile), `stderr should name ${missingFile}: ${r.stderr}`);
    assert.match(r.stderr, /not found/i);
    assert.match(r.stderr, /Start DSDiveX/);
    assert.match(r.stderr, /npm start/);
    assert.strictEqual(r.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('401 unauthorized reports a control token mismatch', async () => {
  const stub = await createStub({ token: 'server-token', discoveryToken: 'wrong-token' });
  try {
    const r = await runCtl(['status'], { env: { DSD_CONTROL_FILE: stub.discoveryFile } });
    assert.strictEqual(r.code, 1, r.stderr);
    assert.match(r.stderr, /Unauthorized/i);
    assert.match(r.stderr, /401/);
    assert.match(r.stderr, /control token mismatch/i);
    assert.strictEqual(r.stdout, '');
  } finally {
    await stub.close();
  }
});

test('connection refused reports that DSDiveX is not running', async () => {
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const assigned = srv.address().port;
      srv.close(() => resolve(assigned));
    });
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsdivex-ctl-refused-'));
  const discoveryFile = path.join(dir, 'control.json');
  fs.writeFileSync(discoveryFile, JSON.stringify({
    version: 1,
    host: '127.0.0.1',
    port,
    token: TOKEN,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  }));
  try {
    const r = await runCtl(['status'], { env: { DSD_CONTROL_FILE: discoveryFile } });
    assert.strictEqual(r.code, 2, r.stderr);
    assert.match(r.stderr, /connection refused/i);
    assert.match(r.stderr, /Is DSDiveX running\?/);
    assert.strictEqual(r.stdout, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('helper and sequence commands POST JSON to /v1/helper', async () => {
  const stub = await createStub();
  try {
    const single = await runCtl(['helper', '{"cmd":"capture","fast":true}', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(single.code, 0, single.stderr);
    assert.deepStrictEqual(parseSingleJson(single.stdout), { ok: true, echo: { cmd: 'capture', fast: true } });

    const seq = await runCtl(['sequence', '[{"cmd":"win","action":"focus"},{"cmd":"sleep","ms":5}]', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(seq.code, 0, seq.stderr);
    const seqData = parseSingleJson(seq.stdout);
    assert.strictEqual(seqData.count, 2);
    assert.strictEqual(seqData.results[0].cmd, 'win');
    assert.strictEqual(stub.record.helperBodies.length, 2);
    assert.deepStrictEqual(stub.record.helperBodies[1], {
      cmd: 'sequence',
      steps: [{ cmd: 'win', action: 'focus' }, { cmd: 'sleep', ms: 5 }],
    });

    const seqObj = await runCtl(['sequence', '{"steps":[{"cmd":"sleep","ms":1}],"continue_on_error":true}', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(seqObj.code, 0, seqObj.stderr);
    assert.strictEqual(parseSingleJson(seqObj.stdout).count, 1);
    assert.strictEqual(stub.record.helperBodies[2].continue_on_error, true);

    const seqFile = path.join(stub.tmpDir, 'macro.json');
    fs.writeFileSync(seqFile, JSON.stringify([{ cmd: 'sleep', ms: 1 }]));
    const seqFromFile = await runCtl(['sequence', `@${seqFile}`, '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(seqFromFile.code, 0, seqFromFile.stderr);
    assert.strictEqual(parseSingleJson(seqFromFile.stdout).count, 1);
    assert.deepStrictEqual(stub.record.helperBodies[3], { cmd: 'sequence', steps: [{ cmd: 'sleep', ms: 1 }] });

    const failed = await runCtl(['helper', '{"cmd":"bad"}', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(failed.code, 1);
    assert.strictEqual(parseSingleJson(failed.stdout).error, 'step_failed');
    assert.match(failed.stderr, /step_failed/);

    const invalid = await runCtl(['helper', '{not-json', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(invalid.code, 1);
    assert.match(invalid.stderr, /valid JSON/i);

    const missing = await runCtl(['sequence', '{"steps":"nope"}', '--json'], {
      env: { DSD_CONTROL_FILE: stub.discoveryFile },
    });
    assert.strictEqual(missing.code, 1);
    assert.match(missing.stderr, /steps array/i);
  } finally {
    await stub.close();
  }
});

test('discovery accepts host/port without url and env URL/token overrides', async () => {
  const stub = await createStub({ includeUrl: false });
  try {
    const fromFile = await runCtl(['status', '--json'], { env: { DSD_CONTROL_FILE: stub.discoveryFile } });
    assert.strictEqual(fromFile.code, 0, fromFile.stderr);
    const data = parseSingleJson(fromFile.stdout);
    assert.strictEqual(data.state, 'idle');

    const fromEnv = await runCtl(['status', '--json'], {
      env: { DSD_CONTROL_URL: stub.url, DSD_CONTROL_TOKEN: stub.token },
    });
    assert.strictEqual(fromEnv.code, 0, fromEnv.stderr);
    assert.strictEqual(parseSingleJson(fromEnv.stdout).state, 'idle');

    const missingToken = await runCtl(['status'], { env: { DSD_CONTROL_URL: stub.url } });
    assert.strictEqual(missingToken.code, 2, missingToken.stderr);
    assert.match(missingToken.stderr, /DSD_CONTROL_TOKEN is required/);
  } finally {
    await stub.close();
  }
});
