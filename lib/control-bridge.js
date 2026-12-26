'use strict';
// Loopback HTTP control bridge for Phase 2 operator control.
// Binds 127.0.0.1 only, authenticates every request with a bearer token and
// forwards status/start/interject/stop to an injected operator-control object.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 0;
const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_HELPER_TIMEOUT_MS = 30000;
const HELPER_COMMANDS = new Set([
  'click', 'drag', 'scroll', 'type', 'key', 'win', 'open_app', 'dock',
  'info', 'sysinfo', 'quickstate', 'front', 'status', 'perms', 'capture',
  'axtree', 'axact', 'activate', 'affinity', 'sequence',
]);

function emitLog(log, level, message) {
  if (!log) return;
  try {
    if (typeof log === 'function') { log(message); return; }
    if (typeof log[level] === 'function') { log[level](message); return; }
    if (typeof log.log === 'function') log.log(message);
  } catch (_) { /* logging must never break the bridge */ }
}

function buildUrl(host, port) {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `http://${formattedHost}:${port}`;
}

function tokenMatches(header, token) {
  if (typeof header !== 'string') return false;
  if (header.length < 7 || header.slice(0, 7).toLowerCase() !== 'bearer ') return false;
  const supplied = Buffer.from(header.slice(7), 'utf8');
  const expected = Buffer.from(token, 'utf8');
  if (supplied.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(supplied, expected);
  } catch (_) {
    return false;
  }
}

function sendJson(res, status, payload, extraHeaders) {
  if (res.writableEnded || res.destroyed) return;
  let body;
  try {
    body = JSON.stringify(payload === undefined ? null : payload);
  } catch (_) {
    body = JSON.stringify({ ok: false, error: 'internal_error' });
    status = 500;
  }
  const buf = Buffer.from(body, 'utf8');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length,
  };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  try {
    res.writeHead(status, headers);
    res.end(buf);
  } catch (_) { /* client went away */ }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      resolve({ tooLarge: true });
      return;
    }
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { finish(resolve, { tooLarge: true }); return; }
      chunks.push(chunk);
    };
    const onEnd = () => finish(resolve, { buffer: Buffer.concat(chunks) });
    const onError = (err) => finish(reject, err);
    const onAborted = () => finish(reject, new Error('request aborted'));
    function cleanup() {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

// Returns the parsed JSON object, or null after an error response was already sent.
async function readJsonRequest(req, res) {
  let outcome;
  try {
    outcome = await readBody(req);
  } catch (_) {
    return null; // client aborted; nothing to answer
  }
  if (outcome.tooLarge) {
    req.resume();
    sendJson(res, 413, { ok: false, error: 'payload_too_large' }, { Connection: 'close' });
    return null;
  }
  const raw = outcome.buffer.toString('utf8');
  if (!raw.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    sendJson(res, 400, { ok: false, error: 'bad_request' });
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    sendJson(res, 400, { ok: false, error: 'bad_request' });
    return null;
  }
  return parsed;
}

function failurePayload(result) {
  return result && typeof result === 'object' ? result : { ok: false, error: 'internal_error' };
}

function createControlBridge(options) {
  const opts = options || {};
  const control = opts.control;
  if (!control || typeof control !== 'object') {
    throw new TypeError('createControlBridge requires a control object');
  }

  const host = opts.host === undefined ? DEFAULT_HOST : String(opts.host);
  if (host !== '127.0.0.1') {
    throw new Error('control bridge only binds loopback host 127.0.0.1');
  }

  const preferredPort = opts.port === undefined ? DEFAULT_PORT : Number(opts.port);
  if (!Number.isInteger(preferredPort) || preferredPort < 0 || preferredPort > 65535) {
    throw new RangeError('control bridge requires a valid port');
  }

  const token = opts.token !== undefined && opts.token !== null && String(opts.token).length > 0
    ? String(opts.token)
    : crypto.randomBytes(24).toString('hex');
  const discoveryPath = opts.discoveryPath ? String(opts.discoveryPath) : undefined;
  const strictPort = Boolean(opts.strictPort);
  const log = opts.log;
  const helper = opts.helper && typeof opts.helper === 'object' ? opts.helper : null;
  const vision = typeof opts.vision === 'function' ? opts.vision : null;
  const rawHelperTimeout = Number(opts.helperTimeoutMs);
  const helperTimeoutMs = Number.isFinite(rawHelperTimeout) && rawHelperTimeout > 0
    ? Math.min(120000, Math.round(rawHelperTimeout))
    : DEFAULT_HELPER_TIMEOUT_MS;

  let boundPort = null;
  let closePromise = null;
  let startPromise = null;

  function currentPort() {
    return boundPort === null ? preferredPort : boundPort;
  }

  function writeDiscovery(info) {
    const dir = path.dirname(discoveryPath);
    fs.mkdirSync(dir, { recursive: true });
    const record = {
      url: info.url,
      host: info.host,
      port: info.port,
      token,
      pid: process.pid,
      version: 1,
      startedAt: new Date().toISOString(),
    };
    const tmpPath = path.join(
      dir,
      `.${path.basename(discoveryPath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
    );
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(record), { mode: 0o600 });
      if (process.platform !== 'win32') {
        try { fs.chmodSync(tmpPath, 0o600); } catch (_) {}
      }
      fs.renameSync(tmpPath, discoveryPath);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(discoveryPath, 0o600); } catch (_) {}
      }
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
      throw err;
    }
  }

  function removeDiscovery() {
    if (!discoveryPath) return;
    let record;
    try {
      record = JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
    } catch (_) {
      return; // missing or unreadable: leave it alone
    }
    if (!record || record.token !== token || record.pid !== process.pid) return;
    try { fs.unlinkSync(discoveryPath); } catch (_) {}
  }

  async function handleStatus(req, res) {
    const result = await control.status();
    sendJson(res, 200, result);
  }

  async function handleStart(req, res) {
    const body = await readJsonRequest(req, res);
    if (body === null) return;
    const goal = String(body.goal ?? '');
    const result = await control.start({ goal, source: 'harness' });
    if (result && result.ok === true) {
      sendJson(res, 200, result);
      return;
    }
    const code = result && result.code;
    let status = 500;
    if (code === 'busy' || code === 'running') status = 409;
    else if (code === 'empty_goal' || code === 'bad_request') status = 400;
    sendJson(res, status, failurePayload(result));
  }

  async function handleInterject(req, res) {
    const body = await readJsonRequest(req, res);
    if (body === null) return;
    const text = body.text == null ? '' : body.text;
    const result = await control.interject(text);
    if (result && result.ok === true) {
      sendJson(res, 200, result);
      return;
    }
    const code = result && result.code;
    let status = 500;
    if (code === 'not_running' || code === 'busy') status = 409;
    else if (code === 'empty' || code === 'bad_request') status = 400;
    sendJson(res, status, failurePayload(result));
  }

  async function handleStop(req, res) {
    const body = await readJsonRequest(req, res);
    if (body === null) return;
    const result = await control.stop();
    if (result && result.ok === false) {
      const code = result.code;
      if (code === 'idle' || code === 'not_running' || code === 'not_started') {
        sendJson(res, 200, Object.assign({}, result, { ok: true }));
        return;
      }
      sendJson(res, 500, result);
      return;
    }
    sendJson(res, 200, result && typeof result === 'object' ? result : { ok: true });
  }

  async function handleHelper(req, res) {
    const body = await readJsonRequest(req, res);
    if (body === null) return;
    const command = Object.assign({}, body);
    delete command.id;
    if (typeof command.cmd !== 'string' || !command.cmd.trim()) {
      sendJson(res, 400, { ok: false, error: 'bad_request' });
      return;
    }
    command.cmd = command.cmd.trim();
    if (!HELPER_COMMANDS.has(command.cmd)) {
      sendJson(res, 400, { ok: false, error: 'unsupported_helper_command', cmd: command.cmd });
      return;
    }
    if (!helper || typeof helper.send !== 'function') {
      sendJson(res, 503, { ok: false, error: 'helper_unavailable' });
      return;
    }
    let result;
    try {
      result = await helper.send(command, helperTimeoutMs);
    } catch (err) {
      sendJson(res, 502, {
        ok: false,
        error: 'helper_error',
        message: err && err.message ? String(err.message) : String(err),
      });
      return;
    }
    sendJson(res, 200, result === undefined ? null : result);
  }

  async function handleVision(req, res) {
    const body = await readJsonRequest(req, res);
    if (body === null) return;
    if (!vision) {
      sendJson(res, 503, { ok: false, error: 'vision_unavailable' });
      return;
    }
    let result;
    try {
      result = await vision(body);
    } catch (err) {
      sendJson(res, 502, {
        ok: false,
        error: 'vision_error',
        message: err && err.message ? String(err.message) : String(err),
      });
      return;
    }
    if (result && result.ok === false) {
      const code = result.code;
      let status = 500;
      if (code === 'bad_request' || code === 'missing_api_key') status = 400;
      else if (code === 'not_found') status = 404;
      else if (code === 'provider_request_failed' || code === 'provider_http_error' || code === 'provider_timeout') status = 502;
      sendJson(res, status, result);
      return;
    }
    sendJson(res, 200, result === undefined ? null : result);
  }

  async function handleRequest(req, res) {
    req.on('error', () => {});
    res.on('error', () => {});

    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch (_) {
      pathname = '';
    }

    if (!tokenMatches(req.headers['authorization'], token)) {
      sendJson(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }

    const routes = {
      '/v1/status': { GET: handleStatus },
      '/v1/start': { POST: handleStart },
      '/v1/interject': { POST: handleInterject },
      '/v1/stop': { POST: handleStop },
      '/v1/helper': { POST: handleHelper },
      '/v1/vision': { POST: handleVision },
    };
    const route = routes[pathname];
    if (!route) {
      sendJson(res, 404, { ok: false, error: 'not_found' });
      return;
    }
    const method = String(req.method || '').toUpperCase();
    const handler = route[method];
    if (!handler) {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' }, { Allow: Object.keys(route).join(', ') });
      return;
    }
    await handler(req, res);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      emitLog(log, 'error', 'control-bridge request error: ' + (err && err.message ? err.message : String(err)));
      sendJson(res, 500, { ok: false, error: 'internal_error' });
    });
  });

  server.on('clientError', (err, socket) => {
    if ((err && err.code === 'ECONNRESET') || !socket.writable) {
      try { socket.destroy(); } catch (_) {}
      return;
    }
    const body = JSON.stringify({ ok: false, error: 'bad_request' });
    try {
      socket.end(
        'HTTP/1.1 400 Bad Request\r\n' +
        'Content-Type: application/json; charset=utf-8\r\n' +
        'Cache-Control: no-store\r\n' +
        'Connection: close\r\n' +
        'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body,
      );
    } catch (_) {
      try { socket.destroy(); } catch (_) {}
    }
  });

  function listenOnce(port) {
    return new Promise((resolve, reject) => {
      const onError = (err) => { cleanup(); reject(err); };
      const onListening = () => { cleanup(); resolve(server.address()); };
      function cleanup() {
        server.off('error', onError);
        server.off('listening', onListening);
      }
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  async function start() {
    if (closePromise) throw new Error('control bridge is closed');
    if (startPromise) return startPromise;
    startPromise = (async () => {
      let address;
      try {
        address = await listenOnce(preferredPort);
      } catch (err) {
        if (err && err.code === 'EADDRINUSE' && !strictPort && preferredPort !== 0) {
          emitLog(log, 'warn', 'control-bridge preferred port ' + preferredPort + ' in use, falling back to an ephemeral port');
          address = await listenOnce(0);
        } else {
          throw err;
        }
      }
      boundPort = address.port;
      server.on('error', (err) => {
        emitLog(log, 'error', 'control-bridge server error: ' + (err && err.code ? err.code : 'unknown'));
      });
      const info = { url: buildUrl(host, boundPort), host, port: boundPort, token };
      if (discoveryPath) {
        try {
          writeDiscovery(info);
        } catch (err) {
          await new Promise((resolve) => {
            try { server.close(() => resolve()); } catch (_) { resolve(); }
            if (typeof server.closeAllConnections === 'function') {
              try { server.closeAllConnections(); } catch (_) {}
            }
          });
          throw err;
        }
      }
      emitLog(log, 'info', 'control-bridge listening on ' + info.url);
      return info;
    })();
    try {
      return await startPromise;
    } catch (err) {
      startPromise = null;
      throw err;
    }
  }

  async function doClose() {
    removeDiscovery();
    if (!server.listening) return;
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch (_) {
        resolve();
        return;
      }
      if (typeof server.closeIdleConnections === 'function') {
        try { server.closeIdleConnections(); } catch (_) {}
      }
    });
  }

  function close() {
    if (!closePromise) closePromise = doClose();
    return closePromise;
  }

  return {
    start,
    close,
    token,
    discoveryPath,
    get host() { return host; },
    get port() { return currentPort(); },
    get url() { return buildUrl(host, currentPort()); },
  };
}

module.exports = { createControlBridge };
