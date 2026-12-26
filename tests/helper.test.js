'use strict';
// Windows helper contract suite: runs against the built native helper when present
// (skipped on machines without a Windows helper binary). Mirrors the macOS helper
// transcript expectations without requiring macOS.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { NativeHelper } = require('../lib/native');

function findHelper() {
  const root = path.join(__dirname, '..');
  const candidates = [
    process.env.DSD_HELPER_PATH,
    path.join(root, 'native', 'helper.exe'),
    path.join(root, 'native', 'windows', 'bin', 'helper.exe'),
    path.join(root, 'native', 'windows', 'bin', 'Release', 'net8.0-windows10.0.19041.0', 'win-x64', 'helper.exe'),
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch (_) {} }
  return null;
}

const HELPER = process.platform === 'win32' ? findHelper() : null;
const skip = HELPER ? false : 'Windows helper binary not built';

function makeHelper() {
  const h = new NativeHelper({ platform: 'win32', bin: HELPER });
  return h;
}

test('helper protocol: interleaved requests all resolve with matching ids', { skip }, async () => {
  const h = makeHelper();
  try {
    const [a, b, c] = await Promise.all([h.quickState(), h.perms(), h.watchStatus()]);
    assert.strictEqual(a.ok, true);
    assert.strictEqual(b.ok, true);
    assert.strictEqual(c.ok, true);
    assert.notStrictEqual(a.id, b.id);
    assert.notStrictEqual(b.id, c.id);
  } finally { h.stop(); }
});

test('helper front command is a fast foreground snapshot', { skip }, async () => {
  const h = makeHelper();
  try {
    await h.front(); // warm the helper process (spawn cost is not the command cost)
    const t0 = Date.now();
    const r = await h.front();
    const ms = Date.now() - t0;
    assert.strictEqual(r.ok, true);
    assert.ok(r.front && typeof r.front.name === 'string' && r.front.name.length > 0, 'front process missing');
    assert.ok(Number.isInteger(r.front.pid) && r.front.pid > 0, 'front pid missing');
    assert.ok(typeof r.hwnd === 'number', 'foreground hwnd missing');
    assert.ok(ms < 150, 'front should stay fast (no enumeration), took ' + ms + 'ms');
  } finally { h.stop(); }
});

test('helper watcher frame sampling is lazy and only runs for wait receipts', { skip }, async () => {
  const h = makeHelper();
  try {
    const before = await h.watchStatus();
    assert.strictEqual(before.ok, true);
    assert.strictEqual(before.frame_ready, false, 'idle helper must not poll screen frames at startup');
    const r = await h.win({ action: 'list', wait: { max_ms: 400, stable_ms: 70, nochange_ms: 120 } });
    assert.strictEqual(r.ok, true);
    assert.ok(r.wait, 'wait receipt missing');
    const after = await h.watchStatus();
    assert.strictEqual(after.frame_ready, true, 'wait receipt should sample the screen on demand');
  } finally { h.stop(); }
});

test('helper capabilities and info expose implemented families on Windows', { skip }, async () => {
  const h = makeHelper();
  try {
    const caps = await h.capabilities();
    assert.strictEqual(caps.ok, true);
    assert.strictEqual(caps.platform, 'windows');
    for (const c of ['capture', 'input', 'type', 'key', 'windows', 'apps', 'quickstate', 'front', 'perms', 'axtree', 'axact', 'sequence']) {
      assert.ok(caps.capabilities.includes(c), 'missing capability ' + c);
    }
    for (const missing of ['search', 'panel', 'tile', 'arrange']) {
      assert.ok(!caps.capabilities.includes(missing), 'unexpected capability ' + missing);
    }
    const tools = Object.fromEntries(caps.tools.map((t) => [t.name, t.available]));
    assert.strictEqual(tools.axtree, true);
    assert.strictEqual(tools.axact, true);
    assert.strictEqual(tools.capture, true);
    assert.strictEqual(tools.sequence, true);
    const info = await h.info(process.pid, []);
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.platform, 'windows');
    assert.ok(Array.isArray(info.capabilities));
    assert.ok(info.scale_factor > 0, 'scale_factor missing');
    assert.ok(Array.isArray(info.screens) && info.screens.length >= 1);
    assert.ok('cursor' in info && 'frontmost' in info && 'window' in info);
    const perms = await h.perms();
    assert.strictEqual(perms.ok, true);
    assert.strictEqual(typeof perms.ax, 'boolean');
    assert.strictEqual(typeof perms.screen, 'boolean');
    assert.strictEqual(typeof perms.listen, 'boolean');
    assert.strictEqual(typeof perms.elevated, 'boolean');
    assert.strictEqual(typeof perms.mic, 'boolean');
  } finally { h.stop(); }
});

test('helper capture matches the preprocessing contract', { skip }, async () => {
  const h = makeHelper();
  try {
    const cap = await h.capture();
    assert.strictEqual(cap.ok, true);
    assert.ok(typeof cap.desktop_b64 === 'string' && cap.desktop_b64.length > 1000);
    const jpg = Buffer.from(cap.desktop_b64, 'base64');
    assert.strictEqual(jpg[0], 0xff);
    assert.strictEqual(jpg[1], 0xd8);
    assert.strictEqual(cap.desktop_bytes, jpg.length);
    assert.deepStrictEqual(cap.desktop_dim, cap.canvas_dim);
    const [w, hgt] = cap.desktop_dim;
    const [fw, fh] = cap.full_px;
    assert.ok(w >= 640 && w <= 1920, 'width clamp: ' + w);
    assert.ok(hgt >= 1 && w <= fw);
    assert.ok(fw >= w && fh >= hgt);
    const expectedW = Math.max(640, Math.min(fw, Math.min(1920, Math.round(fw * 1152 / 1264))));
    assert.strictEqual(w, expectedW, 'downscale width formula');
    assert.ok(hgt === Math.round(w * fh / fw), 'aspect ratio preserved');
    assert.ok(Array.isArray(cap.mouse_px) && cap.mouse_px.length === 2);
    assert.ok(cap.mouse_px[0] >= 0 && cap.mouse_px[0] <= w && cap.mouse_px[1] >= 0 && cap.mouse_px[1] <= hgt);
    assert.ok(cap.app_snapshot && cap.app_snapshot.front && Array.isArray(cap.app_snapshot.windows));
    assert.ok(typeof cap.capture_ms === 'number' && typeof cap.total_ms === 'number');
  } finally { h.stop(); }
});

test('helper capture fast mode skips overlays/snapshot and keeps core fields', { skip }, async () => {
  const h = makeHelper();
  try {
    const def = await h.capture();
    const fast = await h.capture({ fast: true });
    const noOverlay = await h.capture({ no_rulers: true });
    const noSnap = await h.capture({ no_snapshot: true });
    for (const cap of [def, fast, noOverlay, noSnap]) {
      assert.strictEqual(cap.ok, true);
      assert.ok(typeof cap.desktop_b64 === 'string' && cap.desktop_b64.length > 1000);
      assert.deepStrictEqual(cap.desktop_dim, cap.canvas_dim);
      assert.ok(Array.isArray(cap.full_px) && cap.full_px.length === 2);
      assert.ok(Array.isArray(cap.mouse_px) && cap.mouse_px.length === 2);
      assert.ok(typeof cap.capture_ms === 'number' && typeof cap.total_ms === 'number');
      assert.strictEqual(cap.desktop_bytes, Buffer.from(cap.desktop_b64, 'base64').length);
    }
    assert.ok(def.app_snapshot && def.app_snapshot.front, 'default capture keeps app_snapshot');
    assert.ok(noOverlay.app_snapshot && noOverlay.app_snapshot.front, 'no_rulers keeps app_snapshot');
    assert.ok(!fast.app_snapshot, 'fast capture omits app_snapshot');
    assert.ok(!noSnap.app_snapshot, 'no_snapshot omits app_snapshot');
  } finally { h.stop(); }
});

test('helper sequence executes ordered steps with waits, timings and validation', { skip }, async () => {
  const h = makeHelper();
  try {
    const ok = await h.sequence([
      { cmd: 'win', action: 'list', wait: { max_ms: 400, stable_ms: 70, nochange_ms: 200 } },
      { cmd: 'sleep', ms: 20 },
      { cmd: 'status' },
    ]);
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.count, 3);
    assert.strictEqual(ok.results.length, 3);
    assert.strictEqual(ok.results[0].ok, true);
    assert.ok(ok.results[0].wait, 'per-step wait receipt missing');
    for (const step of ok.results) assert.strictEqual(typeof step.step_ms, 'number');
    assert.strictEqual(ok.results[1].slept_ms, 20);
    assert.strictEqual(ok.results[2].ok, true);
    assert.ok(typeof ok.total_ms === 'number' && ok.total_ms >= 20);

    const nested = await h.sequence([{ cmd: 'sequence', steps: [] }]);
    assert.strictEqual(nested.ok, false);

    const unknown = await h.sequence([{ cmd: 'definitely_not_a_cmd' }]);
    assert.strictEqual(unknown.ok, false);

    const failed = await h.sequence([
      { cmd: 'win', action: 'focus', app: 'definitely-not-open-xyz' },
      { cmd: 'sleep', ms: 10 },
    ]);
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.failed_index, 0);
    assert.strictEqual(failed.results.length, 1);
    assert.strictEqual(failed.results[0].ok, false);

    const continued = await h.sequence([
      { cmd: 'win', action: 'focus', app: 'definitely-not-open-xyz' },
      { cmd: 'sleep', ms: 5 },
    ], { continue_on_error: true });
    assert.strictEqual(continued.ok, true);
    assert.strictEqual(continued.results.length, 2);
    assert.strictEqual(continued.results[0].ok, false);
    assert.strictEqual(continued.results[1].ok, true);
  } finally { h.stop(); }
});

test('helper window inventory shape and unsupported errors', { skip }, async () => {
  const h = makeHelper();
  try {
    const wl = await h.win({ action: 'list' });
    assert.strictEqual(wl.ok, true);
    assert.ok(Array.isArray(wl.windows));
    for (const w of wl.windows.slice(0, 3)) {
      assert.strictEqual(typeof w.id, 'number');
      assert.strictEqual(typeof w.app, 'string');
      assert.strictEqual(typeof w.title, 'string');
      for (const k of ['x', 'y', 'w', 'h']) assert.strictEqual(typeof w[k], 'number');
      assert.ok(w.w > 0 && w.h > 0);
    }
    const missing = await h.win({ action: 'focus', app: 'definitely-not-open-xyz' });
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.error, 'window_not_found');
    const tree = await h.axtree();
    assert.strictEqual(tree.ok, true);
    assert.ok(Array.isArray(tree.lines));
    const tile = await h.win({ action: 'tile', app: 'x' });
    assert.strictEqual(tile.ok, false);
  } finally { h.stop(); }
});

test('helper app inventory / missing app launch', { skip }, async () => {
  const h = makeHelper();
  try {
    const dock = await h.dock('list');
    assert.strictEqual(dock.ok, true);
    assert.ok(Array.isArray(dock.apps));
    const bad = await h.openApp('definitely-not-an-app-xyz-123');
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.error, 'app_not_found');
  } finally { h.stop(); }
});

test('helper wait receipt is bounded and typed', { skip }, async () => {
  const h = makeHelper();
  try {
    const t0 = Date.now();
    const r = await h.win({ action: 'list', wait: { max_ms: 400, stable_ms: 70, nochange_ms: 200 } });
    const elapsed = Date.now() - t0;
    assert.strictEqual(r.ok, true);
    assert.ok(r.wait, 'wait receipt missing');
    assert.ok(['confirmed', 'no_change', 'animating'].includes(r.wait.status));
    assert.ok(['visual', 'app', 'none'].includes(r.wait.source));
    assert.strictEqual(typeof r.wait.changed, 'boolean');
    assert.ok(r.wait.elapsed_ms >= 0 && r.wait.elapsed_ms <= 2000);
    assert.ok(elapsed < 1500, 'wait took too long: ' + elapsed);
  } finally { h.stop(); }
});
