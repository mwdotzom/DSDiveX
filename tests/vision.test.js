'use strict';
// Tests the one-shot vision service exposed at POST /v1/vision.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runVision, createVisionHandler, normalizeRequest, detectMime } = require('../lib/vision');

function makeTempImage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsdivex-vision-'));
  const file = path.join(dir, 'frame.png'); // deliberately .png with JPEG bytes
  fs.writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
  return { dir, file };
}

function startMockProvider(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body || '{}'); } catch (_) {}
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: parsed });
      handler(req, res, parsed);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    });
  });
}

function sendSse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '{"cards":' } }] }) + '\n\n');
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '[{"label":"ST-I","x":625,"y":730}]}' } }] }) + '\n\n');
  res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 4 } }) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}

test('runVision posts one provider request and streams compact JSON text', async () => {
  const { dir, file } = makeTempImage();
  const mock = await startMockProvider((req, res) => sendSse(res));
  try {
    const r = await runVision(
      { baseUrl: mock.baseUrl, apiKey: 'test-key', model: 'test-model' },
      { path: file, prompt: 'Read the cards', max_tokens: 300 },
    );
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.text, '{"cards":[{"label":"ST-I","x":625,"y":730}]}');
    assert.strictEqual(r.model, 'test-model');
    assert.strictEqual(r.image_mime, 'image/jpeg');
    assert.strictEqual(r.image_bytes, 10);
    assert.strictEqual(r.source_bytes, 10);
    assert.strictEqual(r.resized, false);
    assert.strictEqual(r.max_width, 1024);
    assert.strictEqual(r.usage.prompt_tokens, 10);
    assert.strictEqual(r.finish_reason, 'stop');
    assert.ok(Number.isFinite(r.latency_ms));
    assert.ok(Number.isFinite(r.ttft_ms));

    assert.strictEqual(mock.seen.length, 1);
    const call = mock.seen[0];
    assert.strictEqual(call.url, '/v1/chat/completions');
    assert.strictEqual(call.auth, 'Bearer test-key');
    assert.strictEqual(call.body.model, 'test-model');
    assert.strictEqual(call.body.thinking.type, 'disabled');
    assert.strictEqual(call.body.stream, true);
    assert.strictEqual(call.body.max_tokens, 300);
    const content = call.body.messages[0].content;
    assert.strictEqual(content[0].text, 'Read the cards');
    assert.match(content[1].image_url.url, /^data:image\/jpeg;base64,/);
    assert.strictEqual(content[1].image_url.detail, 'original');
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runVision validates request and config before any network call', async () => {
  const { dir, file } = makeTempImage();
  try {
    assert.deepStrictEqual(normalizeRequest({ prompt: 'x' }), { ok: false, code: 'bad_request', error: 'missing_image_path' });
    assert.deepStrictEqual(normalizeRequest({ path: file }), { ok: false, code: 'bad_request', error: 'missing_prompt' });
    assert.strictEqual(normalizeRequest({ path: file, prompt: 'x' }).maxWidth, 1024);
    assert.strictEqual(normalizeRequest({ path: file, prompt: 'x', preserve: true }).maxWidth, 0);
    assert.strictEqual(normalizeRequest({ path: file, prompt: 'x', max_width: 800 }).maxWidth, 800);
    assert.strictEqual(normalizeRequest({ path: file, prompt: 'x', max_width: 0 }).maxWidth, 0);
    const noKey = await runVision({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: '' }, { path: file, prompt: 'x' });
    assert.strictEqual(noKey.ok, false);
    assert.strictEqual(noKey.code, 'missing_api_key');
    const missing = await runVision({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k' }, { path: path.join(dir, 'nope.png'), prompt: 'x' });
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.code, 'not_found');
    const empty = await runVision({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k' }, { path: dir, prompt: 'x' });
    assert.strictEqual(empty.ok, false);
    assert.strictEqual(empty.code, 'not_found');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runVision downscales by default and honors max_width/preserve opt-outs', async () => {
  const { dir, file } = makeTempImage();
  const mock = await startMockProvider((req, res) => sendSse(res));
  const calls = [];
  const resizeImage = async (buf, mime, maxWidth) => {
    calls.push({ bytes: buf.length, mime, maxWidth });
    return { buffer: Buffer.from([1, 2, 3, 4, 5]), mime: 'image/jpeg', width: maxWidth, height: 576, sourceWidth: 1920, sourceHeight: 1080, resized: true };
  };
  try {
    const cfg = { baseUrl: mock.baseUrl, apiKey: 'k', model: 'm' };
    const r = await runVision(cfg, { path: file, prompt: 'read' }, { resizeImage });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.resized, true);
    assert.strictEqual(r.image_bytes, 5);
    assert.strictEqual(r.source_bytes, 10);
    assert.deepStrictEqual(r.source_dim, [1920, 1080]);
    assert.deepStrictEqual(r.image_dim, [1024, 576]);
    assert.deepStrictEqual(calls[0], { bytes: 10, mime: 'image/jpeg', maxWidth: 1024 });
    const sentUrl = mock.seen[0].body.messages[0].content[1].image_url.url;
    assert.strictEqual(sentUrl, 'data:image/jpeg;base64,' + Buffer.from([1, 2, 3, 4, 5]).toString('base64'));

    const preserved = await runVision(cfg, { path: file, prompt: 'read', preserve: true }, { resizeImage });
    assert.strictEqual(preserved.ok, true);
    assert.strictEqual(preserved.resized, false);
    assert.strictEqual(preserved.image_bytes, 10);
    assert.strictEqual(calls.length, 1);

    const custom = await runVision(cfg, { path: file, prompt: 'read', max_width: 640 }, { resizeImage });
    assert.strictEqual(custom.ok, true);
    assert.strictEqual(calls[1].maxWidth, 640);
    assert.deepStrictEqual(custom.image_dim, [640, 576]);
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runVision maps provider HTTP errors and createVisionHandler reads current config', async () => {
  const { dir, file } = makeTempImage();
  const mock = await startMockProvider((req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'rate limited' } }));
  });
  try {
    const r = await runVision({ baseUrl: mock.baseUrl, apiKey: 'k' }, { path: file, prompt: 'x' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'provider_http_error');
    assert.strictEqual(r.status, 429);
    assert.match(r.message, /rate limited/);

    let cfg = { baseUrl: mock.baseUrl, apiKey: '', model: 'm' };
    const handler = createVisionHandler({ getConfig: () => cfg });
    const noKey = await handler({ path: file, prompt: 'x' });
    assert.strictEqual(noKey.code, 'missing_api_key');
    cfg = { baseUrl: mock.baseUrl, apiKey: 'k', model: 'm' };
    const limited = await handler({ path: file, prompt: 'x' });
    assert.strictEqual(limited.code, 'provider_http_error');
    assert.strictEqual(detectMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'x.jpg'), 'image/png');
  } finally {
    await new Promise((resolve) => mock.server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
