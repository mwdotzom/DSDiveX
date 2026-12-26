'use strict';
// Verifies the zero-dependency Python bridge client (scripts/dsd_bridge.py) against
// a loopback mock of /v1/helper, including the discovery-file contract and auth header.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'dsd_bridge.py');
const TOKEN = 'bridge-client-test-token';

function runPython(args) {
  return new Promise((resolve) => {
    const child = spawn(PYTHON, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} }, 15000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
}

function findPython() {
  const env = process.env.DSD_TEST_PYTHON;
  const candidates = env ? [env] : ['python', 'python3'];
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ['-c', 'import sys'], { timeout: 5000 });
      if (r.status === 0) return c;
    } catch (_) {}
  }
  return null;
}
const PYTHON = findPython();
const skip = PYTHON ? false : 'python interpreter not available';

test('scripts/dsd_bridge.py posts helper/sequence with bearer auth from discovery file', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsd-bridge-client-'));
  const discovery = path.join(dir, 'control.json');
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echo: JSON.parse(body || '{}').cmd, front: { pid: 42, name: 'probe' } }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  fs.writeFileSync(discovery, JSON.stringify({ url: `http://127.0.0.1:${port}`, token: TOKEN, pid: process.pid }));
  try {
    const front = await runPython([SCRIPT, '--discovery', discovery, 'helper', '{"cmd":"front"}']);
    assert.strictEqual(front.status, 0, front.stderr || front.stdout);
    const parsed = JSON.parse(front.stdout);
    assert.strictEqual(parsed.ok, true);
    assert.strictEqual(parsed.result.front.name, 'probe');

    const seq = await runPython([SCRIPT, '--discovery', discovery, 'sequence', '[{"cmd":"front"},{"cmd":"status"}]']);
    assert.strictEqual(seq.status, 0, seq.stderr || seq.stdout);
    assert.strictEqual(JSON.parse(seq.stdout).result.ok, true);

    const vision = await runPython([SCRIPT, '--discovery', discovery, 'vision', '--image', 'frame.png', '--prompt', 'read cards', '--max-tokens', '200']);
    assert.strictEqual(vision.status, 0, vision.stderr || vision.stdout);
    assert.strictEqual(JSON.parse(vision.stdout).result.ok, true);

    const visionPreserve = await runPython([SCRIPT, '--discovery', discovery, 'vision', '--image', 'frame.png', '--prompt', 'read cards', '--max-width', '640', '--preserve']);
    assert.strictEqual(visionPreserve.status, 0, visionPreserve.stderr || visionPreserve.stdout);
    assert.strictEqual(JSON.parse(visionPreserve.stdout).result.ok, true);

    assert.strictEqual(seen.length, 4);
    assert.strictEqual(seen[2].url, '/v1/vision');
    assert.strictEqual(seen[2].auth, `Bearer ${TOKEN}`);
    assert.deepStrictEqual(seen[2].body, { path: 'frame.png', prompt: 'read cards', max_tokens: 200 });
    assert.deepStrictEqual(seen[3].body, { path: 'frame.png', prompt: 'read cards', max_width: 640, preserve: true });
    assert.strictEqual(seen[0].method, 'POST');
    assert.strictEqual(seen[0].url, '/v1/helper');
    assert.strictEqual(seen[0].auth, `Bearer ${TOKEN}`);
    assert.deepStrictEqual(seen[0].body, { cmd: 'front' });
    assert.strictEqual(seen[1].body.cmd, 'sequence');
    assert.strictEqual(seen[1].body.steps.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
