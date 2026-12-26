'use strict';
// Direct one-shot vision call for external callers over the loopback control bridge.
// Replaces fresh `pi --no-session ... @image` subprocesses with a single provider request
// using the same configured endpoint/model/key as the DSDiveX Agent.
const fs = require('fs');
const path = require('path');

const DEFAULT_TIMEOUT_MS = 60000;
const DEFAULT_MAX_WIDTH = 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PROMPT_CHARS = 12000;

function detectMime(buf, filePath) {
  if (buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf && buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf && buf.length >= 6 && buf.slice(0, 3).toString('ascii') === 'GIF') return 'image/gif';
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

function apiUrl(cfg) {
  return String((cfg && cfg.baseUrl) || 'https://api.deepseek.com').replace(/\/+$/, '') + '/chat/completions';
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const imagePath = String(b.path || b.image_path || b.image || '').trim();
  const prompt = String(b.prompt == null ? '' : b.prompt).trim();
  if (!imagePath) return { ok: false, code: 'bad_request', error: 'missing_image_path' };
  if (!prompt) return { ok: false, code: 'bad_request', error: 'missing_prompt' };
  if (prompt.length > MAX_PROMPT_CHARS) return { ok: false, code: 'bad_request', error: 'prompt_too_long' };
  const preserve = b.preserve === true || b.preserve_resolution === true || b.preserveResolution === true;
  const rawMax = b.max_width != null ? b.max_width : b.maxWidth;
  let maxWidth = preserve ? 0 : DEFAULT_MAX_WIDTH;
  if (!preserve && rawMax != null && rawMax !== '') maxWidth = clampInt(rawMax, DEFAULT_MAX_WIDTH, 0, 4096);
  return {
    ok: true,
    path: path.resolve(imagePath),
    prompt,
    maxTokens: clampInt(b.max_tokens != null ? b.max_tokens : b.maxTokens, 512, 1, 4096),
    temperature: b.temperature,
    model: b.model ? String(b.model) : '',
    timeoutMs: clampInt(b.timeout_ms != null ? b.timeout_ms : b.timeoutMs, DEFAULT_TIMEOUT_MS, 1000, 120000),
    maxWidth,
  };
}

async function runVision(cfg, body, options) {
  const opts = options || {};
  const req = normalizeRequest(body);
  if (!req.ok) return req;
  const apiKey = String((cfg && cfg.apiKey) || '').trim();
  if (!apiKey) return { ok: false, code: 'missing_api_key', error: '缺少 API Key（请先在设置中填写提供商密钥）' };

  let buf;
  try {
    const st = await fs.promises.stat(req.path);
    if (!st.isFile()) return { ok: false, code: 'not_found', error: 'image_not_file' };
    if (st.size > MAX_IMAGE_BYTES) return { ok: false, code: 'bad_request', error: 'image_too_large' };
    buf = await fs.promises.readFile(req.path);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, code: 'not_found', error: 'image_not_found' };
    return { ok: false, code: 'bad_request', error: 'image_read_failed', message: err && err.message ? String(err.message) : String(err) };
  }
  if (!buf || !buf.length) return { ok: false, code: 'bad_request', error: 'image_empty' };
  const mime = detectMime(buf, req.path);
  const sourceBytes = buf.length;
  let sendBuf = buf;
  let sendMime = mime;
  let resized = false;
  let sourceDim = null;
  let imageDim = null;
  if (req.maxWidth > 0 && typeof opts.resizeImage === 'function') {
    try {
      const rz = await opts.resizeImage(buf, mime, req.maxWidth);
      if (rz && rz.buffer && rz.buffer.length) {
        sendBuf = rz.buffer;
        sendMime = rz.mime || 'image/jpeg';
        if (rz.sourceWidth && rz.sourceHeight) sourceDim = [rz.sourceWidth, rz.sourceHeight];
        if (rz.width && rz.height) imageDim = [rz.width, rz.height];
        resized = rz.resized !== false;
      }
    } catch (_) { /* resize is best-effort; send original on failure */ }
  }
  const model = req.model || (cfg && cfg.model) || 'deepseek-flash';
  const payload = {
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: req.prompt },
        { type: 'image_url', image_url: { url: 'data:' + sendMime + ';base64,' + sendBuf.toString('base64'), detail: 'original' } },
      ],
    }],
    thinking: { type: 'disabled' },
    max_tokens: req.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (req.temperature != null && req.temperature !== '') payload.temperature = Number(req.temperature);

  const fetchImpl = opts.fetchImpl || fetch;
  const t0 = Date.now();
  let tHeaders = null;
  let tFirst = null;
  let status = null;
  let text = '';
  let usage = null;
  let finishReason = null;
  let streamError = null;
  try {
    const r = await fetchImpl(apiUrl(cfg), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(req.timeoutMs),
    });
    status = r.status;
    tHeaders = Date.now();
    if (!r.ok) {
      const errText = await r.text();
      return {
        ok: false, code: 'provider_http_error', error: 'HTTP ' + r.status,
        status: r.status, message: String(errText || '').slice(0, 800),
        latency_ms: Date.now() - t0,
      };
    }
    if (!r.body || typeof r.body.getReader !== 'function') {
      const rawText = await r.text();
      const parsed = JSON.parse(rawText);
      const msg = (parsed.choices && parsed.choices[0] && parsed.choices[0].message) || {};
      text = String(msg.content || '');
      usage = parsed.usage || null;
      finishReason = parsed.choices && parsed.choices[0] && parsed.choices[0].finish_reason || null;
      tFirst = Date.now();
    } else {
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let pending = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += dec.decode(value, { stream: true });
        let idx;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, idx).trim();
          pending = pending.slice(idx + 1);
          if (!line || !line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let obj;
          try { obj = JSON.parse(data); } catch (_) { continue; }
          if (obj.usage) usage = obj.usage;
          if (obj.error) { streamError = obj.error; continue; }
          const ch = (obj.choices || [])[0];
          if (!ch) continue;
          if (ch.finish_reason) finishReason = ch.finish_reason;
          const piece = (ch.delta && ch.delta.content) || '';
          if (piece) {
            if (tFirst == null) tFirst = Date.now();
            text += piece;
          }
        }
      }
      try { await reader.cancel(); } catch (_) {}
    }
  } catch (err) {
    const name = err && err.name;
    const message = err && err.message ? String(err.message) : String(err);
    const timeout = name === 'TimeoutError' || name === 'AbortError';
    return {
      ok: false,
      code: timeout ? 'provider_timeout' : 'provider_request_failed',
      error: timeout ? 'timeout' : 'request_failed',
      message,
      latency_ms: Date.now() - t0,
    };
  }
  const tEnd = Date.now();
  return {
    ok: true,
    text: text.trim(),
    model,
    usage,
    finish_reason: finishReason,
    stream_error: streamError || undefined,
    image_bytes: sendBuf.length,
    source_bytes: sourceBytes,
    image_mime: sendMime,
    resized,
    max_width: req.maxWidth,
    source_dim: sourceDim,
    image_dim: imageDim,
    http_status: status,
    ttft_ms: tFirst != null ? tFirst - t0 : null,
    headers_ms: tHeaders != null ? tHeaders - t0 : null,
    latency_ms: tEnd - t0,
  };
}

function createVisionHandler(options) {
  const opts = options || {};
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => opts.cfg || {};
  const fetchImpl = opts.fetchImpl || fetch;
  const resizeImage = opts.resizeImage || null;
  return async function visionHandler(body) {
    let cfg;
    try { cfg = getConfig() || {}; } catch (err) {
      return { ok: false, code: 'config_error', error: 'config_unavailable', message: err && err.message ? String(err.message) : String(err) };
    }
    return runVision(cfg, body, { fetchImpl, resizeImage });
  };
}

module.exports = { runVision, createVisionHandler, normalizeRequest, detectMime, DEFAULT_MAX_WIDTH };
