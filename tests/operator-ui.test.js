'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HTML = read('src/operator.html');

function inlineScripts(html) {
  const out = [];
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function tagForId(html, id) {
  const m = html.match(new RegExp('<[^>]*\\bid="' + id + '"[^>]*>'));
  return m ? m[0] : '';
}

function createHarness(html, bridge) {
  const elements = new Map();
  const documentHandlers = {};
  let document;

  function makeElement(tag, id) {
    let text = '';
    const classSet = new Set();
    const handlers = {};
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      id: id || '',
      title: '',
      value: '',
      hidden: false,
      disabled: false,
      className: '',
      children: [],
      _focused: false,
      classList: {
        add(...names) { names.forEach((name) => classSet.add(name)); },
        remove(...names) { names.forEach((name) => classSet.delete(name)); },
        toggle(name, force) {
          const on = force === undefined ? !classSet.has(name) : !!force;
          if (on) classSet.add(name); else classSet.delete(name);
          return on;
        },
        contains(name) { return classSet.has(name); }
      },
      addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
      dispatch(type, event) {
        const ev = Object.assign({ type, preventDefault() {}, stopPropagation() {} }, event || {});
        for (const fn of handlers[type] || []) fn(ev);
      },
      focus() { el._focused = true; document.activeElement = el; },
      appendChild(child) { el.children.push(child); return child; }
    };
    Object.defineProperty(el, 'textContent', {
      get() { return text; },
      set(v) {
        text = v == null ? '' : String(v);
        if (text === '') el.children = [];
      }
    });
    return el;
  }

  document = {
    activeElement: null,
    body: makeElement('body'),
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeElement(tag),
    addEventListener: (type, fn) => { (documentHandlers[type] = documentHandlers[type] || []).push(fn); }
  };

  const idRe = /\bid="([^"]+)"/g;
  let m;
  while ((m = idRe.exec(html))) {
    if (!elements.has(m[1])) elements.set(m[1], makeElement('div', m[1]));
  }
  const hintMatch = html.match(/<div[^>]*id="hint"[^>]*>([\s\S]*?)<\/div>/);
  if (hintMatch && elements.has('hint')) elements.get('hint').textContent = hintMatch[1].trim();

  const windowHandlers = {};
  const windowObj = {
    addEventListener(type, fn) { (windowHandlers[type] = windowHandlers[type] || []).push(fn); },
    dispatch(type, event) {
      const ev = Object.assign({ type, preventDefault() {}, stopPropagation() {} }, event || {});
      for (const fn of windowHandlers[type] || []) fn(ev);
    }
  };
  windowObj.window = windowObj;
  if (bridge) windowObj.dsapi = { operator: bridge };
  document.defaultView = windowObj;

  const sandbox = {
    window: windowObj,
    document,
    console,
    setTimeout: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
      return timer;
    },
    clearTimeout
  };
  const code = inlineScripts(html).join('\n');
  vm.runInNewContext(code, sandbox, { filename: 'src/operator.html' });

  return {
    elements,
    window: windowObj,
    document,
    $: (id) => elements.get(id),
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
}

test('operator.html exposes all required controls with labels, ARIA and dark theme', () => {
  const requiredIds = [
    'dot', 'state', 'step', 'msg', 'micBadge', 'hideBtn', 'goalLine', 'goalText',
    'goal', 'startBtn', 'interject', 'interjectBtn', 'stopBtn',
    'interjections', 'interjectCount', 'interjectList', 'result', 'error', 'hint'
  ];
  for (const id of requiredIds) {
    assert.ok(tagForId(HTML, id), 'operator.html should define #' + id);
  }
  for (const id of ['goal', 'startBtn', 'interject', 'interjectBtn', 'stopBtn', 'hideBtn', 'settingsBtn', 'indicatorBtn']) {
    const tag = tagForId(HTML, id);
    assert.ok(tag.includes('aria-label="'), '#' + id + ' should have an aria-label');
    assert.ok(tag.includes('title="'), '#' + id + ' should have a title');
  }
  const goalTag = tagForId(HTML, 'goal');
  assert.ok(goalTag.includes('placeholder="输入任务目标，Enter 开始…"'));
  assert.ok(goalTag.includes('autofocus'), 'goal input should autofocus');
  assert.ok(HTML.includes('<label class="sr-only" for="goal">任务目标</label>'));
  assert.ok(HTML.includes('<label class="sr-only" for="interject">插话内容</label>'));
  assert.ok(tagForId(HTML, 'hideBtn').includes('type="button"'));
  assert.ok(tagForId(HTML, 'error').includes('role="alert"'));
  assert.ok(HTML.includes('role="status"'));
  assert.ok(HTML.includes('#0a1020'), 'dark background should match settings');
  assert.ok(HTML.includes('#e8eefc'), 'light text should match settings');
  assert.ok(HTML.includes('min-width: 420px') && HTML.includes('max-width: 480px'), 'bar width should stay compact');
  assert.ok(HTML.includes(':focus-visible') && HTML.includes('outline: 2px solid'), 'focus outlines should be visible');
  assert.ok(HTML.includes('Ctrl+Enter'), 'keyboard hint should document Ctrl+Enter');
});

test('operator.html shows a microphone badge driven by operator status and voice events', () => {
  const script = inlineScripts(HTML).join('\n');
  assert.ok(tagForId(HTML, 'micBadge').includes('aria-label="麦克风状态"'));
  assert.ok(script.includes('function applyVoice(voice)'));
  assert.ok(script.includes("if (raw.voice) applyVoice(raw.voice)"));
  assert.ok(script.includes("typeof window.dsapi.onVoice === 'function'"));
  assert.ok(script.includes('麦克风 开') && script.includes('麦克风 关') && script.includes('已武装'));
});

test('operator.html wires settings open and top-indicator visibility toggles', () => {
  const script = inlineScripts(HTML).join('\n');
  assert.ok(tagForId(HTML, 'settingsBtn').includes('aria-label="打开设置"'));
  assert.ok(tagForId(HTML, 'indicatorBtn').includes('aria-label="显示或隐藏顶部指示窗"'));
  assert.ok(script.includes("window.dsapi.openSettings"));
  assert.ok(script.includes("window.dsapi.toggleIndicator"));
  assert.ok(script.includes("window.dsapi.onIndicatorVisible"));
  assert.ok(script.includes('function applyIndicatorVisible'));
});

test('operator.html uses window.dsapi.operator with window.dsd.operator fallback and preview stub', () => {
  const script = inlineScripts(HTML).join('\n');
  assert.ok(script.includes('window.dsapi'), 'primary contextBridge name should be window.dsapi');
  assert.ok(script.includes('window.dsd'), 'window.dsd.operator fallback should exist');
  assert.ok(script.indexOf('window.dsapi') < script.indexOf('window.dsd'), 'window.dsapi should be preferred');
  assert.ok(script.includes('dsapi.operator') && script.includes('dsd.operator'));
  assert.ok(script.includes('function createPreviewOperator()'));
  assert.ok(script.includes('bridge || createPreviewOperator()'), 'missing bridge should fall back to in-memory stub');
  for (const method of ['operator.status()', 'operator.start(', 'operator.interject(', 'operator.stop()', 'operator.hide()', 'operator.onStatus(']) {
    assert.ok(script.includes(method), 'renderer should call ' + method);
  }
  assert.ok(script.includes('refreshStatus();'), 'status should refresh on load');
  assert.ok(script.includes('operator.onStatus((status) => applyStatus(status))'), 'status updates should subscribe');
  assert.ok(!/\brequire\s*\(/.test(script), 'renderer must not use Node require');
  assert.ok(!script.includes('ipcRenderer'), 'renderer must not use ipcRenderer directly');
  assert.ok(!/\balert\s*\(/.test(script), 'errors must render in #error without alert()');
});

test('operator.html binds Enter/Ctrl+Enter, Escape and button clicks to the operator contract', () => {
  const script = inlineScripts(HTML).join('\n');
  assert.ok(script.includes("e.key !== 'Enter'"));
  assert.ok(script.includes("e.key !== 'Escape'"));
  assert.ok(script.includes('e.preventDefault()'));
  assert.ok(script.includes('e.isComposing'), 'IME composition should not submit');
  assert.ok(script.includes("bindEnter($('goal')"));
  assert.ok(script.includes("bindEnter($('interject')"));
  assert.ok(script.includes('if (running)') && script.includes('handleInterject(text'));
  assert.ok(script.includes("$('startBtn').addEventListener('click'"));
  assert.ok(script.includes("$('interjectBtn').addEventListener('click'"));
  assert.ok(script.includes("$('stopBtn').addEventListener('click'"));
  assert.ok(script.includes("$('hideBtn').addEventListener('click'"));
  assert.ok(script.includes("window.addEventListener('keydown'"));
  assert.ok(script.includes('hideBar();'));
  assert.ok(script.includes("showHint('请输入任务目标后再按 Enter')"));
  for (const pendingKey of ['pending.start', 'pending.interject', 'pending.stop']) {
    assert.ok(script.includes(pendingKey), 'request in-flight guard should track ' + pendingKey);
  }
  assert.ok(script.includes('.disabled = pending.'), 'buttons should disable while request is in flight');
});

test('operator.html renders status, goal, interjections, result and error hooks', () => {
  const script = inlineScripts(HTML).join('\n');
  assert.ok(script.includes('function applyStatus(raw)'));
  assert.ok(script.includes("$('dot').className = dotClass("));
  assert.ok(script.includes("$('state').textContent ="));
  assert.ok(script.includes("$('msg').textContent ="));
  assert.ok(script.includes("$('result')") && script.includes('resultEl.textContent = resultText'));
  assert.ok(script.includes("$('error')") && script.includes('function renderError()'));
  assert.ok(script.includes("$('goalText').textContent = goal"));
  assert.ok(script.includes("$('interjectCount').textContent"));
  assert.ok(script.includes('function renderInterjections()'));
  assert.ok(script.includes('showError(errorMessage(res'), 'API {ok:false,error} should surface in #error');
  assert.ok(script.includes('raw.running') && script.includes('raw.active'), 'status should tolerate running/active');
  assert.ok(script.includes('raw.result') && script.includes('raw.finalMessage'), 'status should tolerate result/finalMessage');
  assert.ok(script.includes('Array.isArray(raw.interjections)'), 'status should accept interjections list');
  assert.ok(script.includes("typeof raw.interjections === 'number'"), 'status should accept interjection count');
  assert.ok(script.includes('res.count'), 'interject response count should be consumed');
});

test('operator.html is self-contained with no remote assets, scripts or network calls', () => {
  assert.ok(!/https?:\/\//i.test(HTML), 'no remote URLs');
  assert.ok(!/<script[^>]+src=/i.test(HTML), 'no external scripts');
  assert.ok(!/<link\b/i.test(HTML), 'no external stylesheets');
  assert.ok(!/@import|@font-face|url\(/i.test(HTML), 'no external fonts or CSS assets');
  assert.ok(!/<img\b/i.test(HTML), 'no external images');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|new Image\b/.test(HTML), 'no network calls');
  assert.ok(!/<iframe\b|<object\b|<embed\b/i.test(HTML), 'no embedded content');
  const scripts = inlineScripts(HTML);
  assert.strictEqual(scripts.length, 1, 'exactly one inline script');
  assert.strictEqual((HTML.match(/<script(?:\s[^>]*)?>/g) || []).length, 1, 'script tag should be inline without attributes');
  assert.strictEqual((HTML.match(/<style(?:\s[^>]*)?>/g) || []).length, 1, 'exactly one inline style block');
});

test('operator.html inline script parses', () => {
  for (const code of inlineScripts(HTML)) {
    assert.doesNotThrow(() => new vm.Script(code), 'operator.html inline script must parse');
  }
});

test('operator bar preview stub renders and handles idle Enter, running Enter, Stop and final result', async () => {
  const h = createHarness(HTML);
  await h.flush();
  assert.strictEqual(h.$('state').textContent, '待机');
  assert.ok(h.$('msg').textContent.includes('预览'));
  assert.strictEqual(h.$('goalLine').hidden, true);
  assert.strictEqual(h.$('result').hidden, true);
  assert.strictEqual(h.$('error').hidden, true);

  // Empty goal does nothing and shows a hint.
  h.$('goal').value = '   ';
  h.$('goal').dispatch('keydown', { key: 'Enter' });
  assert.ok(h.$('hint').textContent.includes('请输入任务目标'));
  assert.strictEqual(h.$('state').textContent, '待机');

  // Idle Enter starts with the trimmed goal and clears the input.
  h.$('goal').value = '  open Notepad  ';
  h.$('goal').dispatch('keydown', { key: 'Enter' });
  assert.strictEqual(h.$('startBtn').disabled, true, 'start button disabled in flight');
  await h.flush();
  assert.strictEqual(h.$('goal').value, '');
  assert.strictEqual(h.$('state').textContent, '运行中');
  assert.strictEqual(h.$('goalText').textContent, 'open Notepad');
  assert.strictEqual(h.$('goalLine').hidden, false);
  assert.ok(h.$('dot').className.includes('running'));
  assert.strictEqual(h.$('startBtn').disabled, false);

  // Running Enter on an empty goal input focuses the interject input.
  h.$('goal').dispatch('keydown', { key: 'Enter' });
  assert.strictEqual(h.document.activeElement, h.$('interject'));

  // Running Enter in #interject adds an interjection.
  h.$('interject').value = 'click Save';
  h.$('interject').dispatch('keydown', { key: 'Enter' });
  assert.strictEqual(h.$('interjectBtn').disabled, true, 'interject button disabled in flight');
  await h.flush();
  assert.strictEqual(h.$('interject').value, '');
  assert.strictEqual(h.$('interjectCount').textContent, '1');
  assert.strictEqual(h.$('interjections').hidden, false);
  assert.strictEqual(h.$('interjectList').children.length, 1);
  assert.strictEqual(h.$('interjectList').children[0].textContent, 'click Save');
  assert.strictEqual(h.$('interjectBtn').disabled, false);

  // Running Enter in #goal with non-empty text interjects through that input.
  h.$('goal').value = 'use the File menu';
  h.$('goal').dispatch('keydown', { key: 'Enter' });
  await h.flush();
  assert.strictEqual(h.$('goal').value, '');
  assert.strictEqual(h.$('interjectCount').textContent, '2');
  assert.strictEqual(h.$('interjectList').children.length, 2);
  assert.strictEqual(h.$('interjectList').children[1].textContent, 'use the File menu');

  // Stop ends the run and shows the final result.
  h.$('stopBtn').dispatch('click');
  await h.flush();
  assert.strictEqual(h.$('state').textContent, '已停止');
  assert.strictEqual(h.$('result').hidden, false);
  assert.ok(h.$('result').textContent.includes('停止'));
  assert.ok(h.$('dot').className.includes('stopped'));

  // Ctrl+Enter can start a new run consistently with Enter.
  h.$('goal').value = 'second task';
  h.$('goal').dispatch('keydown', { key: 'Enter', ctrlKey: true });
  await h.flush();
  assert.strictEqual(h.$('state').textContent, '运行中');
  assert.strictEqual(h.$('goalText').textContent, 'second task');
  assert.strictEqual(h.$('goal').value, '');
  assert.strictEqual(h.$('interjectCount').textContent, '0');
});

test('operator bar uses window.dsapi.operator, renders API/status errors and handles Esc/hide', async () => {
  const calls = { status: 0, start: [], interject: [], stop: 0, hide: 0 };
  const listeners = new Set();
  const initialStatus = {
    running: false, state: 'idle', message: '待机', goal: '',
    startedAt: null, endedAt: null, result: '', error: '', interjections: []
  };
  const bridge = {
    status: async () => { calls.status += 1; return initialStatus; },
    start: async (goal) => { calls.start.push(goal); return { ok: false, error: '任务运行中', code: 'busy' }; },
    interject: async (text) => { calls.interject.push(text); return { ok: true, count: 2 }; },
    stop: async () => { calls.stop += 1; return { ok: true }; },
    hide: () => { calls.hide += 1; },
    onStatus: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }
  };
  const h = createHarness(HTML, bridge);
  await h.flush();
  assert.strictEqual(calls.status, 1, 'status refreshed on load');
  assert.strictEqual(h.$('state').textContent, '待机');

  // Start failure from {ok:false,error} renders in #error and keeps the goal text.
  h.$('goal').value = '  do thing  ';
  h.$('goal').dispatch('keydown', { key: 'Enter' });
  assert.strictEqual(h.$('startBtn').disabled, true);
  await h.flush();
  assert.deepStrictEqual(calls.start, ['do thing']);
  assert.strictEqual(h.$('startBtn').disabled, false);
  assert.strictEqual(h.$('error').hidden, false);
  assert.strictEqual(h.$('error').textContent, '任务运行中');
  assert.strictEqual(h.$('goal').value, '  do thing  ');

  // Ctrl+Enter in #interject calls interject, clears input and reflects count.
  h.$('interject').value = 'next step';
  h.$('interject').dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.strictEqual(h.$('interjectBtn').disabled, true);
  await h.flush();
  assert.deepStrictEqual(calls.interject, ['next step']);
  assert.strictEqual(h.$('interjectBtn').disabled, false);
  assert.strictEqual(h.$('interject').value, '');
  assert.strictEqual(h.$('interjectCount').textContent, '2');
  assert.strictEqual(h.$('error').hidden, true, 'previous API error clears on a successful action');

  // onStatus subscription renders step count, final result, goal and interjection list.
  for (const cb of listeners) {
    cb({
      running: false, state: 'done', goal: 'do thing', message: '完成', step: 3, maxSteps: 5,
      result: '全部完成', error: '', interjections: ['next step']
    });
  }
  assert.strictEqual(h.$('state').textContent, '完成');
  assert.strictEqual(h.$('step').textContent, '3/5');
  assert.strictEqual(h.$('step').hidden, false);
  assert.strictEqual(h.$('result').textContent, '全部完成');
  assert.strictEqual(h.$('result').hidden, false);
  assert.strictEqual(h.$('goalText').textContent, 'do thing');
  assert.strictEqual(h.$('interjectCount').textContent, '1');
  assert.strictEqual(h.$('interjectList').children[0].textContent, 'next step');
  assert.ok(h.$('dot').className.includes('done'));

  // status.error renders in #error and suppresses the duplicate result/finalMessage.
  for (const cb of listeners) cb({ running: false, state: 'error', error: '模型超时', result: '运行失败：模型超时' });
  assert.strictEqual(h.$('error').textContent, '模型超时');
  assert.strictEqual(h.$('error').hidden, false);
  assert.strictEqual(h.$('result').hidden, true);
  assert.ok(h.$('dot').className.includes('error'));

  // Stop button calls stop; Esc and hide button call hide.
  h.$('stopBtn').dispatch('click');
  await h.flush();
  assert.strictEqual(calls.stop, 1);
  h.window.dispatch('keydown', { key: 'Escape' });
  assert.strictEqual(calls.hide, 1);
  h.$('hideBtn').dispatch('click');
  assert.strictEqual(calls.hide, 2);

  // IME composition must not submit or hide.
  h.$('goal').value = 'composing';
  h.$('goal').dispatch('keydown', { key: 'Enter', isComposing: true });
  h.window.dispatch('keydown', { key: 'Escape', isComposing: true });
  await h.flush();
  assert.deepStrictEqual(calls.start, ['do thing']);
  assert.strictEqual(calls.hide, 2);
});
