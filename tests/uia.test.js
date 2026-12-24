'use strict';
// Windows UI Automation contract suite: runs against the built native helper when present
// (skipped on machines without a Windows helper binary). Mirrors tests/helper.test.js loading.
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
  return new NativeHelper({ platform: 'win32', bin: HELPER });
}

test('helper advertises UI Automation capabilities and tools', { skip }, async () => {
  const h = makeHelper();
  try {
    const caps = await h.capabilities();
    assert.strictEqual(caps.ok, true);
    for (const c of ['axtree', 'axact']) {
      assert.ok(caps.capabilities.includes(c), 'missing capability ' + c);
    }
    const tools = Object.fromEntries(caps.tools.map((t) => [t.name, t.available]));
    assert.strictEqual(tools.axtree, true);
    assert.strictEqual(tools.axact, true);

    const info = await h.info(process.pid, []);
    assert.strictEqual(info.ok, true);
    for (const c of ['axtree', 'axact']) {
      assert.ok(info.capabilities.includes(c), 'missing info capability ' + c);
    }
  } finally { h.stop(); }
});

test('axtree returns foreground tree shape with bounded normalized lines', { skip }, async () => {
  const h = makeHelper();
  try {
    const ax = await h.axtree();
    assert.strictEqual(ax.ok, true);
    assert.strictEqual(typeof ax.app, 'string');
    assert.strictEqual(typeof ax.pid, 'number');
    assert.strictEqual(typeof ax.title, 'string');
    assert.ok(Array.isArray(ax.lines), 'lines must be an array');
    assert.ok(ax.lines.length <= 75, 'axtree exceeded 75 nodes: ' + ax.lines.length);
    for (const line of ax.lines) {
      assert.strictEqual(typeof line, 'string');
      assert.match(line, /^e\d+ \S+/, 'unexpected line format: ' + line);
      const m = line.match(/ @(-?\d+),(-?\d+),(-?\d+),(-?\d+)/);
      if (m) {
        for (let i = 1; i <= 4; i++) {
          const v = Number(m[i]);
          assert.ok(v >= 0 && v <= 1000, 'bounds out of 0..1000: ' + line);
        }
      }
    }
  } finally { h.stop(); }
});

test('axact stale refs return structured stale_ref errors', { skip }, async () => {
  const h = makeHelper();
  try {
    for (const [ref, act] of [['e99999', 'press'], ['', 'press'], ['e99999', 'set'], ['e99999', 'focus']]) {
      const r = await h.axact(ref, act, 'x', null);
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.error, 'stale_ref');
    }
  } finally { h.stop(); }
});

test('axact unsupported actions and ref errors leave the helper responsive', { skip }, async () => {
  const h = makeHelper();
  try {
    const tree = await h.axtree();
    assert.strictEqual(tree.ok, true);
    const ref = tree.lines.length ? (tree.lines[0].match(/^(e\d+)/) || [])[1] : null;
    const bogus = await h.axact(ref || 'e99999', 'bogus', '', null);
    assert.strictEqual(bogus.ok, false);
    assert.strictEqual(bogus.error, ref ? 'unsupported_action' : 'stale_ref');

    const perms = await h.perms();
    assert.strictEqual(perms.ok, true);
    const status = await h.watchStatus();
    assert.strictEqual(status.ok, true);
    const nextTree = await h.axtree();
    assert.strictEqual(nextTree.ok, true);
    assert.ok(Array.isArray(nextTree.lines));
  } finally { h.stop(); }
});
