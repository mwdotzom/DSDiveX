'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execRules } = require('../lib/agent');
const platform = require('../lib/platform');
const { buildHotwords } = require('../lib/hotwords');
const { NativeHelper, dipToPhysical, physicalToDip } = require('../lib/native');

test('macOS profile keeps the original prompt and window controls', () => {
  const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'macos-rules-golden.json'), 'utf8'));
  const a = execRules(1024, 640, 100, { split: true, prevShots: ['上一步截图（本次操作前的画面）'], platform: 'darwin' });
  const b = execRules(1024, 640, 100, { platform: 'darwin' });
  const c = execRules(1280, 800, 0, { split: true, prevShots: [], platform: 'darwin' });
  assert.strictEqual(a.staticPart, g.split.staticPart);
  assert.strictEqual(b, g.full);
  assert.strictEqual(c.staticPart, g.splitEmpty.staticPart);
});

test('Windows profile describes Windows controls and exposes UI Automation tools by default', () => {
  const r = execRules(1024, 640, 100, { platform: 'win32' });
  for (const must of ['Windows 窗口操作', '右上角', '最小化', '最大化', 'ctrl+a', 'win fill', 'win close', 'win minimize',
    'press eN', 'set eN', 'focus eN', 'UI Automation', '截图坐标']) {
    assert.ok(r.includes(must), 'missing: ' + must);
  }
  for (const forbidden of ['macOS 窗口', 'Spotlight', '聚焦搜索', '访达', '程序坞', 'Dock', 'Safari', 'cmd+',
    'control_center', 'win tile', 'win arrange', '三个并排的小圆点', '第一版没有控件树']) {
    assert.ok(!r.includes(forbidden), 'unexpected macOS term: ' + forbidden);
  }
});

test('Windows instructions drop unavailable tools when helper reports fewer capabilities', () => {
  const caps = ['capture', 'input', 'type', 'key', 'windows', 'apps', 'quickstate', 'perms'];
  const r = execRules(1024, 640, 100, { platform: 'win32', caps });
  assert.ok(!r.includes('spotlight'));
  assert.ok(!r.includes('press eN'));
  assert.ok(!r.includes('set eN'));
  assert.ok(!r.includes('focus eN'));
  assert.ok(!r.includes('UI Automation'));
  assert.ok(r.includes('win fill'));
  assert.ok(r.includes('未报告控件树能力'));
});

test('capability handshake filters unsupported tools per platform', () => {
  assert.strictEqual(platform.supports(null, 'search'), true);
  assert.strictEqual(platform.supports(platform.WINDOWS_CAPABILITIES, 'search'), false);
  assert.strictEqual(platform.supports(platform.WINDOWS_CAPABILITIES, 'capture'), true);
  assert.strictEqual(platform.isToolSupported({ type: 'spotlight' }, platform.WINDOWS_CAPABILITIES), false);
  assert.strictEqual(platform.isToolSupported({ type: 'mouse' }, platform.WINDOWS_CAPABILITIES), true);
  assert.strictEqual(platform.isToolSupported({ type: 'ax', act: 'press' }, platform.WINDOWS_CAPABILITIES), true);
  assert.strictEqual(platform.isToolSupported({ type: 'win', action: 'tile' }, platform.WINDOWS_CAPABILITIES), false);
});

test('Windows prompt includes semantic control instructions when caps include axtree/axact', () => {
  const r = execRules(1024, 640, 100, { platform: 'win32', caps: platform.WINDOWS_CAPABILITIES });
  assert.ok(r.includes('press eN=按控件树 ref 点按'));
  assert.ok(r.includes('set eN "文字"=设置控件值'));
  assert.ok(r.includes('focus eN=聚焦控件'));
  assert.ok(r.includes('优先用 press/set/focus'));
  assert.ok(r.includes('浏览器、Electron 内容、游戏、画布'));
  assert.ok(r.includes('截图坐标点击'));
});

test('helper path and build hint come from the platform profile', () => {
  const root = path.join(__dirname, '..');
  assert.strictEqual(platform.helperPath(root, 'darwin', {}), path.join(root, 'native', 'helper'));
  assert.strictEqual(platform.helperPath(root, 'win32', {}), path.join(root, 'native', 'helper.exe'));
  assert.strictEqual(platform.helperPath(root, 'win32', { DSD_HELPER_PATH: 'X:/custom.exe' }), 'X:/custom.exe');
  assert.match(platform.helperBuildHint('darwin'), /swiftc/);
  assert.match(platform.helperBuildHint('win32'), /dotnet publish/);
});

test('missing helper error includes an actionable build hint', () => {
  const h = new NativeHelper({ platform: 'win32', bin: path.join(__dirname, 'does-not-exist.exe') });
  assert.throws(() => h.start(), /build it:.*dotnet publish/);
  const hm = new NativeHelper({ platform: 'darwin', bin: path.join(__dirname, 'does-not-exist') });
  assert.throws(() => hm.start(), /build it:.*swiftc/);
});

test('hotwords use platform system terms', () => {
  const win = buildHotwords({ platform: 'win32' });
  assert.ok(win.terms.includes('任务栏'));
  assert.ok(win.terms.includes('文件资源管理器'));
  assert.ok(!win.terms.includes('Spotlight'));
  assert.ok(!win.terms.includes('程序坞'));
  const mac = buildHotwords({ platform: 'darwin' });
  assert.ok(mac.terms.includes('Spotlight'));
});

test('Windows voice resolution looks for a Windows Python runtime', { skip: process.platform !== 'win32' }, () => {
  const { VoiceService } = require('../lib/voice');
  const res = new VoiceService()._resolve();
  assert.ok(res.python, 'no python candidate resolved on Windows');
  assert.match(res.python, /python(\.exe)?$/i);
});

test('DIP <-> physical conversion covers 100%, 125%, 150% scales', () => {
  assert.strictEqual(dipToPhysical(800, 1.0), 800);
  assert.strictEqual(dipToPhysical(800, 1.25), 1000);
  assert.strictEqual(dipToPhysical(800, 1.5), 1200);
  assert.strictEqual(physicalToDip(800, 1.0), 800);
  assert.strictEqual(physicalToDip(1000, 1.25), 800);
  assert.strictEqual(physicalToDip(1200, 1.5), 800);
  assert.strictEqual(dipToPhysical(10, 0), 10);
  assert.strictEqual(physicalToDip(10, null), 10);
  const h = new NativeHelper({ platform: 'win32', bin: 'x.exe' });
  h.scaleFactor = 1.5;
  assert.strictEqual(h.dipToPhysical(640), 960);
  assert.strictEqual(h.physicalToDip(960), 640);
});
