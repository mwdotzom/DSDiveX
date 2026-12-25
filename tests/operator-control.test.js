'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { OperatorControl } = require('../lib/operator-control');
const { Agent } = require('../lib/agent');

class FakeAgent extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.cfg = Object.assign({ taskPrompt: 'open Notepad', maxSteps: 50, mock: true }, opts.cfg || {});
    this.running = false;
    this.stopFlag = false;
    this.statusObj = { state: 'idle', message: '待机', step: 0, maxSteps: 50 };
    this.interjections = [];
    this.history = [];
    this.userMessages = [];
    this.activeGoal = '';
    this.lastLogPath = null;
    this.resetCalls = [];
    this.stopCalls = 0;
    this.logs = [];
    this._resolvers = [];
    this._autoResolve = opts.autoResolve || null;
  }
  log(msg, level) { this.logs.push({ msg, level }); }
  resetForRun(input) {
    this.resetCalls.push(input);
    this.history = [];
    this.userMessages = [];
    this.interjections = [];
    this.activeGoal = input && input.goal || '';
    this.statusObj = { state: 'idle', message: '待机', step: 0, maxSteps: Number(this.cfg.maxSteps) || 50 };
    if (input && input.goal) this.userMessages.push({ text: input.goal, source: input.source || 'operator', kind: 'goal' });
  }
  addInterjection(text) {
    this.interjections.push({ text, count: this.interjections.length + 1 });
    this.emit('interjection', { text, count: this.interjections.length });
    return { ok: true, count: this.interjections.length };
  }
  stop() { this.stopCalls++; this.stopFlag = true; }
  run() {
    this.running = true; this.stopFlag = false;
    this.statusObj = { state: 'running', step: 1, maxSteps: 50, message: '第 1/50 步' };
    this.emit('status', this.statusObj);
    if (this._autoResolve) {
      const out = typeof this._autoResolve === 'function' ? this._autoResolve(this) : this._autoResolve;
      this.running = false;
      return Promise.resolve(out);
    }
    return new Promise((resolve) => {
      this._resolvers.push((outcome) => {
        this.running = false;
        resolve(outcome || { ok: true, completed: true, finalMessage: '任务完成。', steps: 2 });
      });
    });
  }
  finish(outcome) {
    const r = this._resolvers.shift();
    if (!r) throw new Error('no pending run');
    if (outcome && outcome.state) this.statusObj = Object.assign({}, this.statusObj, { state: outcome.state, step: 2, finalMessage: outcome.finalMessage || '', completed: !!outcome.completed });
    this.lastLogPath = outcome && outcome.logPath || 'C:/runs/run-test.json';
    if (r) r(outcome);
  }
}

function tick(ms = 10) { return new Promise((r) => setTimeout(r, ms)); }

test('operator start requires explicit goal or taskPrompt and rejects whitespace', () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  assert.strictEqual(op.start({ goal: '   ' }).code, 'empty_goal');

  agent.cfg.taskPrompt = '';
  assert.strictEqual(op.start({}).code, 'empty_goal');
  agent.cfg.taskPrompt = 'open Notepad';
  const res = op.start({ goal: '' });
  assert.strictEqual(res.code, 'empty_goal');
  assert.strictEqual(agent.resetCalls.length, 0);
});

test('operator start falls back to taskPrompt and rejects concurrent runs', async () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const res = op.start({});
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.started, true);
  assert.strictEqual(res.goal, 'open Notepad');
  assert.strictEqual(agent.resetCalls[0].goal, 'open Notepad');
  assert.strictEqual(op.status().active, true);
  assert.strictEqual(op.status().state, 'running');
  assert.strictEqual(op.status().step, 1);

  const busy = op.start({ goal: 'second task' });
  assert.strictEqual(busy.ok, false);
  assert.strictEqual(busy.code, 'busy');
  assert.strictEqual(agent.resetCalls.length, 1);

  op.stop('test');
  agent.finish({ ok: false, aborted: true, finalMessage: '已由用户终止。', state: 'stopped' });
  await tick();
  assert.strictEqual(op.status().active, false);
  assert.strictEqual(op.status().state, 'stopped');
  assert.strictEqual(op.status().lastRun.state, 'stopped');
});

test('operator interjections reach an active run and reject empty or idle input', async () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  assert.strictEqual(op.interject('hello').code, 'not_running');
  op.start({ goal: 'open Notepad' });
  assert.strictEqual(op.interject('   ').code, 'empty');
  const r = op.interject('use the File menu instead', 'operator');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.count, 1);
  assert.deepStrictEqual(agent.interjections.map((i) => i.text), ['use the File menu instead']);
  assert.strictEqual(op.status().interjections[0], 'use the File menu instead');
  op.stop('test');
  agent.finish({ ok: false, aborted: true, finalMessage: '已由用户终止。', state: 'stopped' });
  await tick();
});

test('operator stop is idempotent on idle and records run outcome/log path', async () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const idle = op.stop('test');
  assert.strictEqual(idle.ok, true);
  assert.strictEqual(idle.already_idle, true);
  assert.strictEqual(agent.stopCalls, 0);

  op.start({ goal: 'do a thing' });
  const s1 = op.stop('hotkey');
  const s2 = op.stop('hotkey');
  assert.strictEqual(s1.ok, true);
  assert.strictEqual(s1.stopping, true);
  assert.strictEqual(s2.already_stopping, true);
  assert.strictEqual(agent.stopCalls, 1);

  agent.finish({ ok: true, completed: true, finalMessage: 'done now', state: 'done', logPath: 'C:/runs/run-1.json' });
  await tick();
  const st = op.status();
  assert.strictEqual(st.active, false);
  assert.strictEqual(st.state, 'done');
  assert.strictEqual(st.finalMessage, 'done now');
  assert.strictEqual(st.completed, true);
  assert.strictEqual(st.step, 2);
  assert.strictEqual(st.logPath, 'C:/runs/run-1.json');
  assert.strictEqual(st.lastRun.id, st.runId);
  assert.strictEqual(st.lastRun.logPath, 'C:/runs/run-1.json');
});

test('operator submit starts when idle and interjects while running (voice path)', async () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const voiceStart = op.submit('open Calculator', { source: 'voice' });
  assert.strictEqual(voiceStart.started, true);
  assert.strictEqual(agent.resetCalls[0].source, 'voice');
  const voiceInter = op.submit('click equals', { source: 'voice' });
  assert.strictEqual(voiceInter.started, false);
  assert.strictEqual(voiceInter.count, 1);
  op.stop('test');
  agent.finish({ ok: false, aborted: true, finalMessage: 'stopped', state: 'stopped' });
  await tick();
});

test('operator status reports failed run and emits status on state changes', async () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent });
  const events = [];
  op.on('status', (s) => events.push(s));
  op.start({ goal: 'impossible task' });
  agent.finish({ ok: false, error: 'missing API key', finalMessage: '运行失败：missing API key', state: 'error' });
  await tick();
  const st = op.status();
  assert.strictEqual(st.active, false);
  assert.strictEqual(st.state, 'error');
  assert.strictEqual(st.error, 'missing API key');
  assert.match(st.finalMessage, /missing API key/);
  assert.ok(events.length >= 2);
});

test('operator status exposes voice runtime state for harness and operator UI', () => {
  const agent = new FakeAgent();
  const op = new OperatorControl({ agent, getVoice: () => ({ state: 'listening', running: true, gate: 'wake', armed: false, message: '正在监听…' }) });
  const st = op.status();
  assert.deepStrictEqual(st.voice, { state: 'listening', running: true, gate: 'wake', armed: false, message: '正在监听…' });
  const plain = new OperatorControl({ agent });
  assert.strictEqual(plain.status().voice, null);
});

test('Agent resetForRun clears goals, interjections, actions, screenshots and log path', () => {
  const agent = new Agent({ cfg: { taskPrompt: 'old', maxSteps: 50 }, helper: { capabilities: async () => ({ capabilities: [] }) }, logDir: 'C:/runs' });
  agent.activeGoal = 'old goal';
  agent.history.push({ text: 'old action' });
  agent.userMessages.push({ seq: 1, text: 'old goal' });
  agent.interjections.push({ text: 'old interjection' });
  agent.shotHistory.push({ b64: 'old' });
  agent.lastLogPath = 'C:/runs/old.json';
  agent.statusObj = { state: 'done', step: 3, maxSteps: 50, finalMessage: 'old done' };
  agent.resetForRun({ goal: 'new goal', source: 'operator' });
  assert.deepStrictEqual(agent.history.map((h) => h.text), ['用户指令(operator)：new goal']);
  assert.deepStrictEqual(agent.userMessages.map((m) => m.text), ['new goal']);
  assert.deepStrictEqual(agent.interjections, []);
  assert.deepStrictEqual(agent.shotHistory, []);
  assert.strictEqual(agent.goalOverride, 'new goal');
  assert.strictEqual(agent.activeGoal, 'new goal');
  assert.strictEqual(agent.lastLogPath, null);
  assert.strictEqual(agent.statusObj.state, 'idle');
  assert.strictEqual(agent.statusObj.finalMessage, '');
});
