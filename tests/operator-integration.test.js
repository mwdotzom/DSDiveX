'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { OperatorControl } = require('../lib/operator-control');
const { createControlBridge } = require('../lib/control-bridge');

const CTL = path.join(__dirname, '..', 'scripts', 'ctl.mjs');

class FakeAgent extends EventEmitter {
  constructor() {
    super();
    this.cfg = { taskPrompt: 'default task', maxSteps: 50, mock: true };
    this.running = false;
    this.stopFlag = false;
    this.statusObj = { state: 'idle', message: '待机', step: 0, maxSteps: 50 };
    this.interjections = [];
    this.history = [];
    this.userMessages = [];
    this.activeGoal = '';
    this.lastLogPath = null;
    this.resetCalls = [];
    this.logs = [];
    this._resolve = null;
  }
  log(msg, level) { this.logs.push({ msg, level }); }
  resetForRun(input) {
    this.resetCalls.push(input);
    this.history = [];
    this.userMessages = [];
    this.interjections = [];
    this.activeGoal = input.goal || '';
    this.lastLogPath = null;
    this.statusObj = { state: 'idle', message: '待机', step: 0, maxSteps: 50 };
  }
  addInterjection(text) {
    this.interjections.push({ text });
    this.emit('interjection', { text });
    return { ok: true, count: this.interjections.length };
  }
  stop() { this.stopFlag = true; this.stopCalls = (this.stopCalls || 0) + 1; }
  run() {
    this.running = true;
    this.statusObj = { state: 'running', step: 1, maxSteps: 50, message: '第 1/50 步' };
    return new Promise((resolve) => { this._resolve = resolve; });
  }
  finish(extra = {}) {
    this.running = false;
    this.statusObj = { state: 'done', step: 2, maxSteps: 50, message: '完成', finalMessage: '任务完成。', completed: true };
    this.lastLogPath = 'C:/runs/run-test.json';
    const r = this._resolve; this._resolve = null;
    if (r) r(Object.assign({ ok: true, completed: true, finalMessage: '任务完成。' }, extra));
  }
}

function runCtl(args, env) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CTL, ...args], { env: Object.assign({}, process.env, env) }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

test('operator control + bridge + CLI drive one run end to end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsd-op-int-'));
  const discoveryPath = path.join(dir, 'control.json');
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const bridge = createControlBridge({ control: op, discoveryPath, log: () => {} });
  await bridge.start();
  const env = { DSD_CONTROL_FILE: discoveryPath };
  try {
    const start = await runCtl(['start', 'open Notepad and type hello', '--json'], env);
    assert.strictEqual(start.code, 0, start.stderr + start.stdout);
    const startJson = JSON.parse(start.stdout);
    assert.strictEqual(startJson.ok, true);
    assert.strictEqual(agent.resetCalls.length, 1);
    assert.strictEqual(agent.resetCalls[0].goal, 'open Notepad and type hello');
    assert.strictEqual(agent.resetCalls[0].source, 'harness');

    const status = await runCtl(['status', '--json'], env);
    assert.strictEqual(status.code, 0, status.stderr + status.stdout);
    const st = JSON.parse(status.stdout);
    assert.strictEqual(st.active, true);
    assert.strictEqual(st.goal, 'open Notepad and type hello');

    const busy = await runCtl(['start', 'second', '--json'], env);
    assert.notStrictEqual(busy.code, 0);
    assert.match(busy.stderr + busy.stdout, /busy|already|active/i);

    const inter = await runCtl(['interject', 'use the File menu', '--json'], env);
    assert.strictEqual(inter.code, 0, inter.stderr + inter.stdout);
    assert.strictEqual(JSON.parse(inter.stdout).ok, true);
    assert.deepStrictEqual(agent.interjections.map((i) => i.text), ['use the File menu']);

    const timeout = await runCtl(['wait', '--timeout', '0.2', '--json'], env);
    assert.strictEqual(timeout.code, 2, timeout.stderr + timeout.stdout);

    agent.finish();
    await new Promise((r) => setTimeout(r, 20));

    const wait = await runCtl(['wait', '--timeout', '5', '--json'], env);
    assert.strictEqual(wait.code, 0, wait.stderr + wait.stdout);
    const finalStatus = JSON.parse(wait.stdout);
    assert.strictEqual(finalStatus.active, false);
    assert.strictEqual(finalStatus.lastRun.state, 'done');
    assert.strictEqual(finalStatus.lastRun.finalMessage, '任务完成。');

    const stop = await runCtl(['stop', '--json'], env);
    assert.strictEqual(stop.code, 0, stop.stderr + stop.stdout);
    assert.strictEqual(JSON.parse(stop.stdout).ok, true);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('operator control + bridge + CLI reject unauthorized access and report idle stop', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsd-op-int-'));
  const discoveryPath = path.join(dir, 'control.json');
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const bridge = createControlBridge({ control: op, discoveryPath, log: () => {} });
  await bridge.start();
  try {
    const disc = JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
    assert.strictEqual(disc.host, '127.0.0.1');
    assert.ok(disc.token && disc.token.length >= 32);

    const status = await runCtl(['status', '--json'], { DSD_CONTROL_FILE: discoveryPath });
    assert.strictEqual(status.code, 0, status.stderr + status.stdout);

    const unauth = await new Promise((resolve) => {
      const http = require('http');
      const req = http.request({ host: disc.host, port: disc.port, path: '/v1/status', method: 'GET' }, (res) => {
        let body = ''; res.on('data', (c) => body += c); res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', (e) => resolve({ error: e }));
      req.end();
    });
    assert.strictEqual(unauth.status, 401);
    assert.deepStrictEqual(JSON.parse(unauth.body), { ok: false, error: 'unauthorized' });

    const stop = await runCtl(['stop', '--json'], { DSD_CONTROL_FILE: discoveryPath });
    assert.strictEqual(stop.code, 0, stop.stderr + stop.stdout);
    const stopJson = JSON.parse(stop.stdout);
    assert.strictEqual(stopJson.ok, true);
    assert.strictEqual(stopJson.already_idle, true);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
