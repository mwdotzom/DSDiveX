'use strict';
// Shared operator control: UI bar, tray, global hotkeys, voice, and the loopback
// harness all call this wrapper instead of driving the Agent directly.
const { EventEmitter } = require('events');

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max || 500);
}

function nowMs() { return Date.now(); }

class OperatorControl extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.getAgent = typeof opts.getAgent === 'function' ? opts.getAgent : () => opts.agent || null;
    this.getVoice = typeof opts.getVoice === 'function' ? opts.getVoice : () => opts.voice || null;
    this.agent = null;
    this.runSeq = 0;
    this.currentRunId = null;
    this.goal = '';
    this.startedAt = null;
    this.endedAt = null;
    this.result = '';
    this.error = '';
    this.completed = false;
    this.state = 'idle';
    this.lastRun = null;
    this._runPromise = null;
    this._stopping = false;
    this._attached = false;
    this._log = typeof opts.log === 'function' ? opts.log : () => {};
    const a = this._agentOrNull();
    if (a) this.attach(a);
  }

  _agentOrNull() {
    try { const a = this.getAgent(); return a || null; } catch (_) { return null; }
  }

  _requireAgent() {
    const a = this._agentOrNull();
    if (!a) throw new Error('agent not ready');
    return a;
  }

  attach(agent) {
    if (!agent || this._attached) return this;
    this.agent = agent;
    this._attached = true;
    if (typeof agent.on === 'function') {
      agent.on('status', () => { if (this._listening !== false) this.emit('status', this.status()); });
      agent.on('interjection', () => { this.emit('status', this.status()); });
    }
    return this;
  }

  status() {
    const a = this._agentOrNull();
    const st = (a && a.statusObj) || {};
    const active = !!(a && a.running);
    const state = active ? (st.state && st.state !== 'idle' ? st.state : 'planning')
      : (this.endedAt ? (this.state || st.state || 'idle') : (st.state || 'idle'));
    const finalMessage = this.endedAt ? this.result : (st.finalMessage || this.result || '');
    const completed = this.endedAt ? !!this.completed : !!st.completed;
    const interjections = a && Array.isArray(a.interjections)
      ? a.interjections.map((i) => (i && typeof i === 'object' ? String(i.text || '') : String(i || ''))).filter(Boolean)
      : [];
    const lastRun = this.lastRun ? Object.assign({}, this.lastRun) : null;
    let voice = null;
    try { const v = this.getVoice(); if (v && typeof v === 'object') voice = Object.assign({}, v); } catch (_) {}
    const cfg = (a && a.cfg) || {};
    return {
      ok: true,
      active,
      running: active,
      hasApiKey: !!String(cfg.apiKey || '').trim(),
      mock: !!cfg.mock,
      model: String(cfg.model || ''),
      baseUrl: String(cfg.baseUrl || ''),
      runId: this.currentRunId,
      goal: this.goal || (a && a.activeGoal) || '',
      state,
      step: Number(st.step) || 0,
      maxSteps: Number(st.maxSteps) || 0,
      message: String(st.message || this.error || finalMessage || ''),
      finalMessage: String(finalMessage || ''),
      result: String(finalMessage || ''),
      error: String(this.error || ''),
      completed,
      logPath: (a && a.lastLogPath) || (this.lastRun && this.lastRun.logPath) || null,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      interjections,
      lastRun,
      voice,
    };
  }

  start(opts = {}) {
    const a = this._requireAgent();
    let goal;
    if (Object.prototype.hasOwnProperty.call(opts, 'goal') && opts.goal != null) {
      goal = cleanText(opts.goal);
      if (!goal) return { ok: false, code: 'empty_goal', error: 'goal is required' };
    } else {
      goal = cleanText(a.cfg && a.cfg.taskPrompt);
      if (!goal) return { ok: false, code: 'empty_goal', error: 'goal is required (no taskPrompt configured)' };
    }
    if (a.running || this._runPromise) return { ok: false, code: 'busy', error: 'a run is already active' };

    const source = cleanText(opts.source, 32) || 'operator';
    const runId = `run-${nowMs().toString(36)}-${++this.runSeq}`;
    this.currentRunId = runId;
    this.goal = goal;
    this.startedAt = nowMs();
    this.endedAt = null;
    this.result = '';
    this.error = '';
    this.completed = false;
    this.state = 'planning';
    this._stopping = false;

    if (typeof a.resetForRun === 'function') a.resetForRun({ goal, source });
    else {
      if (Array.isArray(a.history)) a.history.length = 0;
      if (Array.isArray(a.userMessages)) a.userMessages.length = 0;
      if (Array.isArray(a.interjections)) a.interjections.length = 0;
      a.activeGoal = goal;
    }
    try { if (typeof a.log === 'function') a.log(`收到任务目标(${source})：${goal}`, 'user'); } catch (_) {}
    this.emit('status', this.status());

    let p;
    try { p = Promise.resolve(a.run()); }
    catch (e) { p = Promise.reject(e); }
    this._runPromise = p;
    p.then((outcome) => this._finishRun(runId, outcome, null))
      .catch((e) => this._finishRun(runId, null, e))
      .finally(() => {
        if (this.currentRunId === runId) this._runPromise = null;
      });
    return { ok: true, started: true, runId, goal, mode: a.cfg && a.cfg.mock ? 'mock' : 'live' };
  }

  _finishRun(runId, outcome, thrown) {
    if (this.currentRunId !== runId) return;
    const a = this._agentOrNull();
    const st = (a && a.statusObj) || {};
    const endedAt = nowMs();
    let completed = false;
    let state = st.state || 'idle';
    let finalMessage = '';
    let error = '';

    if (thrown) {
      error = String((thrown && thrown.message) || thrown || 'run failed');
      finalMessage = `运行失败：${error}`;
      state = 'error';
    } else if (outcome && outcome.ok) {
      completed = !!outcome.completed;
      finalMessage = String(outcome.finalMessage || st.finalMessage || st.message || '');
      state = st.state || (completed ? 'done' : (this._stopping ? 'stopped' : 'idle'));
      if (this._stopping && !completed) state = 'stopped';
    } else if (outcome) {
      const aborted = !!(outcome.aborted || this._stopping);
      if (aborted) {
        state = 'stopped';
        finalMessage = String(outcome.finalMessage || '已由用户终止。');
      } else {
        state = 'error';
        error = String(outcome.error || outcome.finalMessage || 'run failed');
        finalMessage = String(outcome.finalMessage || error);
      }
    }
    if (!finalMessage) finalMessage = String(st.finalMessage || st.message || '');

    this.endedAt = endedAt;
    this.state = state;
    this.completed = completed;
    this.result = finalMessage;
    this.error = error;
    this._stopping = false;
    const logPath = (a && a.lastLogPath) || null;
    this.lastRun = {
      id: runId, runId, goal: this.goal, startedAt: this.startedAt, endedAt,
      state, completed, finalMessage, step: Number(st.step) || 0,
      maxSteps: Number(st.maxSteps) || 0, logPath, error: error || undefined,
    };
    this.emit('status', this.status());
  }

  interject(text, source = 'operator') {
    const a = this._requireAgent();
    const t = cleanText(text);
    if (!t) return { ok: false, code: 'empty', error: 'text is required' };
    if (!a.running) return { ok: false, code: 'not_running', error: 'agent is not running' };
    const r = a.addInterjection(t);
    if (!r || !r.ok) return { ok: false, code: 'interject_failed', error: 'interjection failed' };
    try { if (typeof a.log === 'function') a.log(`收到插话(${cleanText(source, 32) || 'operator'})：${t}`, 'user'); } catch (_) {}
    this.emit('status', this.status());
    return { ok: true, count: r.count };
  }

  stop(source = 'operator') {
    const a = this._requireAgent();
    if (!a.running) return { ok: true, stopping: false, already_idle: true };
    if (this._stopping) return { ok: true, stopping: true, already_stopping: true };
    this._stopping = true;
    try { if (typeof a.log === 'function') a.log(`收到停止请求(${cleanText(source, 32) || 'operator'})`, 'warn'); } catch (_) {}
    // Agent.stop is idempotent; abort the current request and pending helper work.
    a.stop();
    this.emit('status', this.status());
    return { ok: true, stopping: true };
  }

  // Voice text and UI text use the same rule: interject when active, otherwise start.
  submit(text, opts = {}) {
    const t = cleanText(text);
    if (!t) return { ok: false, code: 'empty', error: 'text is required' };
    const source = cleanText(opts.source, 32) || 'text';
    const a = this._requireAgent();
    if (a.running) {
      const r = this.interject(t, source);
      return r.ok ? Object.assign({ started: false }, r) : r;
    }
    return this.start({ goal: t, source });
  }

  waitForIdle(opts = {}) {
    const timeoutMs = Math.max(1, Number(opts.timeoutMs) || 600000);
    const pollMs = Math.max(10, Number(opts.pollMs) || 100);
    const started = nowMs();
    return new Promise((resolve, reject) => {
      const tick = () => {
        const s = this.status();
        if (!s.active) return resolve(s);
        if (nowMs() - started >= timeoutMs) {
          const err = new Error('timeout waiting for idle');
          err.code = 'timeout';
          return reject(err);
        }
        setTimeout(tick, pollMs);
      };
      tick();
    });
  }
}

module.exports = { OperatorControl, cleanText };
