'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function inlineScripts(html) {
  const out = [];
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

test('main.js wires the platform helper, startup error dialog and Windows privacy URI', () => {
  const src = read('main.js');
  assert.ok(src.includes("new NativeHelper({ platform: process.platform })"), 'helper should use platform profile');
  assert.ok(src.includes("dialog.showErrorBox('DSDiveX native helper missing', e.message)"), 'missing helper should show the actionable error');
  assert.ok(src.includes("if (process.platform !== 'darwin') return 'ms-settings:privacy';"), 'Windows privacy pane should open ms-settings:privacy');
  assert.ok(src.includes('indicatorWin.setIgnoreMouseEvents(true)'), 'indicator must stay click-through');
  assert.ok(src.includes("['DSDiveX.ico', 'icon.ico'"), 'Windows tray should prefer .ico assets');
  assert.ok(src.includes("tray.setTitle('D')"), 'tray should fall back to a text label');
  assert.ok(src.includes("platform: process.platform") || src.includes('platformId(process.platform)'));
});

test('Windows permissions payload reports not-applicable fields and optional elevation', () => {
  const src = read('main.js');
  const block = src.slice(src.indexOf('async function getAllPerms'), src.indexOf('async function getAllPerms') + 2500);
  assert.ok(block.includes('platform, screen: null, ax: null, listen: null'), 'macOS-only permissions should be null on Windows');
  assert.ok(block.includes('notApplicable: { screen: true, ax: true, listen: true }'));
  assert.ok(block.includes('mic, elevated, all: mic'));
  assert.ok(block.includes('elevated = !!t.elevated'), 'helper elevated flag should be consumed');
});

test('permissions.html switches to Windows rows and passes inline script syntax', () => {
  const html = read('src/permissions.html');
  assert.ok(html.includes('class="row mac-only"'), 'screen/ax/listen rows should be macOS-only');
  assert.ok(html.includes('id="rowElev"'), 'Windows elevation row should exist');
  assert.ok(html.includes('id="stElev"'), 'Windows elevation status should exist');
  assert.ok(html.includes("p.platform") && html.includes("platform === 'windows'"), 'window should render based on platform');
  assert.ok(html.includes('ms-settings') === false, 'privacy URI belongs in main.js, not duplicated in HTML');
  assert.ok(html.includes("window.dsapi.requestPermission('mic')"));
  for (const code of inlineScripts(html)) {
    assert.doesNotThrow(() => new vm.Script(code), 'permissions.html inline script must parse');
  }
});

test('settings.html hides macOS-only claims and offers engine options per platform', () => {
  const html = read('src/settings.html');
  const markup = html.split('<script>')[0];
  for (const forbidden of ['Safari', '聚焦搜索', 'CGEvent', 'Apple 芯片', 'macos-arm64', '焦点 AX 树']) {
    assert.ok(!markup.includes(forbidden), 'static Windows markup should not claim: ' + forbidden);
  }
  assert.ok(html.includes('id="platformLine"'));
  assert.ok(html.includes('class="perm mac-only"'));
  assert.ok(html.includes('class="perm win-only"'));
  assert.ok(html.includes("['sensevoice', '本地 ONNX SenseVoice"));
  assert.ok(html.includes('Windows 不支持 MLX'));
  assert.ok(html.includes("platform === 'windows'"));
  const script = inlineScripts(html).join('\n');
  assert.ok(script.includes('applyPlatformUI'));
  assert.ok(script.includes('function setAsrOptions'));
  assert.ok(script.includes('refreshPerm'));
  assert.doesNotThrow(() => new vm.Script(script), 'settings.html inline script must parse');
});

test('indicator remains click-through without platform-specific window controls', () => {
  const html = read('src/indicator.html');
  assert.ok(html.includes('pointer-events: none'));
  assert.ok(!/traffic|window\.close|electron-toolkit/i.test(html));
});

test('glow window guards Windows-only paths instead of calling macOS tools', () => {
  const src = read('lib/glowWindow.js');
  assert.ok(src.includes("if (this.platform === 'win32') { this.log('Windows 第一版不播放启动音'); return; }"));
  assert.ok(src.includes("this.platform === 'win32' ? {} : { enableLargerThanScreen: true }"));
  assert.ok(src.includes('Windows 第一版不播放启动音'));
});

test('Windows glow window skips the chime and leaves a zero mute window', () => {
  const Module = require('module');
  const origLoad = Module._load;
  const logs = [];
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { BrowserWindow: function () {}, screen: {} };
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const modPath = require.resolve('../lib/glowWindow');
    delete require.cache[modPath];
    const { GlowWindow } = require('../lib/glowWindow');
    const g = new GlowWindow({ platform: 'win32', log: (m) => logs.push(String(m)) });
    g._playStartSound();
    assert.strictEqual(g.soundProc, null, 'no afplay process should be spawned on Windows');
    assert.strictEqual(g.soundRemainingMs(), 0, 'no mute window when the chime is skipped');
    assert.ok(logs.some((l) => l.includes('不播放启动音')));
    delete require.cache[modPath];
  } finally {
    Module._load = origLoad;
  }
  const main = read('main.js');
  assert.ok(main.includes('const muteMs = chimeRemain > 0 ? Math.ceil(chimeRemain + 250) : 0;'), 'main should pass a zero mute window when no chime plays');
});

test('voice worker uses a Windows parent-process watchdog and keeps the macOS ppid check', () => {
  const src = read('voice/voice_worker.py');
  assert.ok(src.includes('os.getppid'));
  assert.ok(src.includes('OpenProcess') && src.includes('WaitForSingleObject'));
  assert.ok(src.includes('SYNCHRONIZE'));
  assert.ok(src.includes('sys.platform == "win32"'));
});

test('calling-side prescriptions are visible to agents and harness callers', () => {
  const agents = read('AGENTS.md');
  assert.ok(agents.includes('CALLING-SIDE PRESCRIPTIONS'));
  assert.ok(agents.includes('Never ask the user for a DeepSeek official key'));
  assert.ok(agents.includes('ctl helper') && agents.includes('ctl sequence'));
  assert.ok(agents.includes('scripts/dsd_bridge.py') && agents.includes('BridgeClient'));
  assert.ok(agents.includes('"cmd":"front"') && agents.includes('quickstate'));
  assert.ok(agents.includes('thinking level') && agents.includes('Batch a whole module'));
  assert.ok(read('SOP.md').includes('dsd_bridge.py') && read('SOP.md').includes('front'));
  assert.ok(read('docs/operator-control.md').includes('`front`'));
  assert.ok(read('docs/windows-helper.md').includes('`front`'));
  for (const rel of ['SOP.md', 'docs/operator-control.md', 'README.md', 'README.en.md']) {
    const text = read(rel);
    assert.ok(text.includes('CALLING-SIDE PRESCRIPTIONS') || text.includes('AGENTS.md'), rel + ' should point callers to the prescriptions');
  }
});

test('README files document Windows source setup, permissions and voice defaults', () => {
  for (const rel of ['README.md', 'README.en.md']) {
    const text = read(rel);
    assert.ok(text.includes('DSD_HELPER_PATH'), rel + ' should document DSD_HELPER_PATH');
    assert.ok(text.includes('dotnet publish'), rel + ' should document helper build');
    assert.ok(text.includes('ms-settings:privacy'), rel + ' should document the privacy URI');
    assert.ok(text.includes('sensevoice'), rel + ' should document the local ONNX engine');
    assert.ok(text.includes('DSD_VOICE_PYTHON'), rel + ' should document Python override');
    assert.ok(text.includes('.venv\\Scripts\\python.exe') || text.includes('.venv\\.venv'), rel + ' should document Windows .venv path');
    assert.ok(text.includes('## 16.') || text.includes('### 16.4'), rel + ' should keep a Windows setup section');
  }
});

test('preload exposes the APIs used by the permissions and settings pages', () => {
  const src = read('preload.js');
  for (const api of ['getRuntime', 'getPermissions', 'getAllPermissions', 'requestPermission', 'openPermission', 'getConfig', 'saveConfig']) {
    assert.ok(src.includes(api), 'preload missing ' + api);
  }
});

test('Phase 2 operator control wiring is present in main, preload, settings and tray', () => {
  const main = read('main.js');
  assert.ok(main.includes("require('./lib/operator-control')"));
  assert.ok(main.includes("require('./lib/control-bridge')"));
  assert.ok(main.includes('app.requestSingleInstanceLock()'));
  assert.ok(main.includes("loadFile(path.join(__dirname, 'src', 'operator.html'))"));
  assert.ok(main.includes('globalShortcut.register(accel, d.handler)'));
  assert.ok(main.includes('hotkeyBar') && main.includes('hotkeyStop') && main.includes('hotkeyVoice') && main.includes('hotkeyVoiceArm'));
  assert.ok(main.includes('toggleVoiceByHotkey') && main.includes('stopVoiceByHotkey') && main.includes('armNextVoice'));
  assert.ok(main.includes("require('./lib/voice-gate')"));
  assert.ok(main.includes('evaluateVoiceGate({ text: t'));
  assert.ok(read('src/operator.html').includes('id="micBadge"'));
  assert.ok(main.includes('打开操作栏…'));
  assert.ok(main.includes('停止当前运行'));
  assert.ok(main.includes('createControlBridge({'));
  assert.ok(main.includes("ipcMain.handle('operator:start'"));
  assert.ok(main.includes("ipcMain.on('operator:hide'"));
  assert.ok(main.includes('if (!gotSingleInstanceLock) return;'));
  assert.ok(main.includes('voiceEnabledNow(cfg)'), 'main must pass cfg to voiceEnabledNow');
  assert.ok(!/voiceEnabledNow\(\s*\)/.test(main), 'main must not call voiceEnabledNow without cfg');

  assert.ok(main.includes("ipcMain.handle('settings:open'"));
  assert.ok(main.includes("ipcMain.handle('indicator:toggle'"));
  assert.ok(main.includes("tray.on('right-click'") && main.includes('popUpContextMenu'), 'tray right-click should open a context menu explicitly');
  assert.ok(main.includes('隐藏顶部指示窗') && main.includes('显示顶部指示窗'), 'tray menu should let the user hide/show the top indicator');
  assert.ok(main.includes('show: false') && main.includes('ready-to-show'), 'settings window should reveal after first paint');
  assert.ok(main.includes('render-process-gone') && main.includes('unresponsive'), 'settings window should recover from renderer failures');
  assert.ok(read('src/operator.html').includes('id="settingsBtn"') && read('src/operator.html').includes('id="indicatorBtn"'));

  const preload = read('preload.js');
  for (const api of ['status:', 'start:', 'interject:', 'stop:', 'hide:', 'toggle:', 'onStatus:', 'openSettings:', 'toggleIndicator:', 'onIndicatorVisible:']) {
    assert.ok(preload.includes(api), 'preload operator API missing ' + api);
  }

  const settings = read('src/settings.html');
  assert.ok(settings.includes('id="voiceEnabled"'));
  assert.ok(settings.includes('id="voiceGate"') && settings.includes('id="voiceWakeWords"'));
  assert.ok(settings.includes("voiceEnabled: $('voiceEnabled').checked"));
  assert.ok(settings.includes('Windows 默认关闭'));
});

test('build/DSDiveX.ico is a valid Windows icon container', () => {
  const ico = fs.readFileSync(path.join(ROOT, 'build/DSDiveX.ico'));
  assert.strictEqual(ico.readUInt16LE(0), 0, 'reserved');
  assert.strictEqual(ico.readUInt16LE(2), 1, 'type icon');
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 1 && count <= 16, 'icon count: ' + count);
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const size = ico.readUInt32LE(off + 8);
    const imageOff = ico.readUInt32LE(off + 12);
    assert.ok(size > 0 && imageOff + size <= ico.length, 'icon entry bounds');
    const sig = ico.subarray(imageOff, imageOff + 4).toString('hex');
    assert.ok(sig === '89504e47' || ico.readUInt32LE(imageOff) === 40, 'icon entry should be PNG or DIB');
  }
});

test('SOP and operator docs cover Phase 2 triggers and harness commands', () => {
  const sop = read('SOP.md');
  assert.ok(sop.includes('Ctrl+Alt+Space') && sop.includes('Ctrl+Alt+Esc'));
  assert.ok(sop.includes('scripts/ctl.mjs'));
  assert.ok(sop.includes('axtree'));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs/operator-control.md')));
});

test('glow overlay is lazy, only shown during active runs, and destroyed when hidden', async () => {
  const main = read('main.js');
  assert.ok(!main.includes('glow.create();'), 'main must not create the glow window at startup');
  assert.ok(main.includes('const syncGlowForStatus'), 'main must gate glow visibility by agent status');
  assert.ok(main.includes("state === 'planning' || state === 'running' || state === 'resetting'"));
  const Module = require('module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { BrowserWindow: function () {}, screen: { on() {}, getAllDisplays() { return []; } } };
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const modPath = require.resolve('../lib/glowWindow');
    delete require.cache[modPath];
    const { GlowWindow } = require('../lib/glowWindow');
    const g = new GlowWindow({ platform: 'win32' });
    let destroyed = false;
    g.visible = true;
    g.recs = [{ win: { isDestroyed: () => false, destroy: () => { destroyed = true; } }, displayId: 1, ready: false }];
    g.hide();
    await new Promise((r) => setTimeout(r, 520));
    assert.strictEqual(g.visible, false);
    assert.strictEqual(destroyed, true, 'hidden glow window must be destroyed to release GPU animation');
    assert.strictEqual(g.recs.length, 0);
    delete require.cache[modPath];
  } finally {
    Module._load = origLoad;
  }
});
