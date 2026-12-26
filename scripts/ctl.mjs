#!/usr/bin/env node
// Dependency-free CLI for the DSDiveX Phase 2 loopback operator-control bridge.
// Uses only Node built-ins so a harness can drive the app without extra tooling.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_WAIT_TIMEOUT_SECONDS = 600;
export const DEFAULT_WAIT_TIMEOUT_MS = DEFAULT_WAIT_TIMEOUT_SECONDS * 1000;
export const WAIT_POLL_INTERVAL_MS = 300;

const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const DEFAULT_HELPER_TIMEOUT_MS = 60000;
const COMMANDS = new Set(['start', 'interject', 'stop', 'status', 'wait', 'helper', 'sequence']);
const ROUTES = {
  status: '/v1/status',
  start: '/v1/start',
  interject: '/v1/interject',
  stop: '/v1/stop',
  helper: '/v1/helper',
};

const IDLE_STATES = new Set([
  'idle', 'done', 'completed', 'complete', 'success', 'succeeded', 'finished',
  'stopped', 'stop', 'cancelled', 'canceled', 'aborted',
  'error', 'failed', 'failure', 'fail', 'ended',
]);
const ERROR_STATES = new Set(['error', 'failed', 'failure', 'fail']);
const STOPPED_STATES = new Set(['stopped', 'stop', 'cancelled', 'canceled', 'aborted']);
const SUCCESS_STATES = new Set(['done', 'completed', 'complete', 'success', 'succeeded', 'finished', 'idle']);

export const USAGE = `CALLING-SIDE PRESCRIPTIONS (mandatory — full version: AGENTS.md)
  1. Never ask for or wait on a DeepSeek official API key. Use the configured OpenAI-compatible
     provider key (on this checkout: the same key as Pi/cc-switch, read programmatically from
     ~/.pi/agent/models.json providers.fireworks). Never print, paste, or commit the key.
  2. Drive the already-running app through this CLI or the loopback bridge; do not spawn
     helper.exe per click. Python callers should import BridgeClient from scripts/dsd_bridge.py
     (direct loopback HTTP: ~4 ms status vs ~185 ms per node ctl spawn) or POST /v1/helper;
     use ctl helper / ctl sequence for one-off shell calls and @macro.json batches. Use
     {"cmd":"front"} (~1 ms) or the front field from win focus instead of quickstate (~250 ms).
  3. For real desktop tasks prefer DSDiveX's own loop: ctl start "goal" --wait --timeout 600 --json.
     Use Pi turns for planning, diagnostics, and exceptions, not one turn per click.
  4. Mechanical steps: low/off thinking, short sessions, batched actions per tool call,
     log/pixel checks instead of a separate vision call per click. Batch a whole module/phase
     into one script/tool call: T43 measured 45/45 Pi turns at thinking high = 362 s of 728 s
     spent in the caller model, vs 22 s in DSDiveX diagnose/select actions.
  5. No fixed sleeps: use per-step wait receipts, foreground checks, or log/state waits.
  6. Inspect JSON result fields (completed, state, result, finalMessage, error, step/maxSteps,
     logPath); start --wait exit 0 only means the run returned to idle.
  7. Voice is wake-word gated (Ctrl+Alt+V mic toggle, Ctrl+Alt+M arm, Ctrl+Alt+Esc stop run).
     Use DSD_NO_VOICE=1 when coordinating unseen; keep control.json/token private; clean up.

Usage:
  node scripts/ctl.mjs start "<goal>" [--wait] [--timeout <seconds>] [--json]
  node scripts/ctl.mjs interject "<text>" [--json]
  node scripts/ctl.mjs stop [--json]
  node scripts/ctl.mjs status [--json]
  node scripts/ctl.mjs wait [--timeout <seconds>] [--json]
  node scripts/ctl.mjs helper '<json>' [--json]
  node scripts/ctl.mjs sequence '<json-array>' [--json]
  node scripts/ctl.mjs --help

Commands:
  start      Start a new run with the given goal; with --wait, wait until the run ends
  interject  Add an interjection to the active run
  stop       Request the active run to stop
  status     Print the current operator-control status snapshot
  wait       Poll until the run is idle, then print the final status (default timeout: 600 seconds)
  helper     POST one helper command JSON object to /v1/helper (persistent app helper)
  sequence   POST an ordered helper step array to /v1/helper as cmd=sequence

Options:
  --wait               Wait for the started run to finish (start only)
  --timeout <seconds>  Timeout in seconds (wait/start --wait default: 600; helper/sequence default: 60)
  --json               Print exactly one raw JSON response document
  -h, --help           Show this help

Helper JSON arguments:
  Use '-' to read the JSON argument from stdin, or '@path' to read a JSON file.
  Example: node scripts/ctl.mjs sequence '[{"cmd":"win","action":"list"}]' --json

Discovery:
  DSD_CONTROL_FILE                       Path to the discovery JSON file (overrides other discovery)
  DSD_CONTROL_URL + DSD_CONTROL_TOKEN    Override discovery with loopback URL and bearer token
  Default discovery file:
    Windows: %APPDATA%/dsdivex-mac/control.json
    macOS:   ~/Library/Application Support/dsdivex-mac/control.json
    Linux:   ~/.config/dsdivex-mac/control.json

Exit codes:
  0  Success (including a run that completed or finished)
  1  Command/request error, or a run that ended in error/failed
  2  Timeout, connection/discovery error, or a run that was stopped
`;

export class CtlError extends Error {
  constructor(message, exitCode = 1, extra = {}) {
    super(message);
    this.name = 'CtlError';
    this.exitCode = exitCode;
    Object.assign(this, extra);
  }
}

function parseTimeoutSeconds(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) {
    throw new CtlError(`Invalid --timeout value: ${raw} (expected a positive number of seconds, e.g. 600 or 0.5).`, 1);
  }
  const seconds = Number(value);
  const ms = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds <= 0 || ms < 1) {
    throw new CtlError(`Invalid --timeout value: ${raw} (expected a positive number of seconds).`, 1);
  }
  return ms;
}

export function parseArgs(argv = []) {
  const positional = [];
  let help = false;
  let json = false;
  let wait = false;
  let timeoutMs = null;
  const args = Array.from(argv, (arg) => String(arg));

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--wait') {
      wait = true;
      continue;
    }
    if (arg === '--timeout' || arg.startsWith('--timeout=')) {
      let raw;
      if (arg === '--timeout') {
        if (i + 1 >= args.length) {
          throw new CtlError('Missing value for --timeout (expected seconds).', 1);
        }
        raw = args[i + 1];
        i += 1;
      } else {
        raw = arg.slice('--timeout='.length);
      }
      timeoutMs = parseTimeoutSeconds(raw);
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      throw new CtlError(`Unknown option: ${arg}\n\n${USAGE}`, 1);
    }
    positional.push(arg);
  }

  return {
    command: positional[0] ?? null,
    args: positional.slice(1),
    wait,
    json,
    timeoutMs,
    help,
  };
}

export function defaultDiscoveryPath({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homedir, 'AppData', 'Roaming');
    return path.join(appData, 'dsdivex-mac', 'control.json');
  }
  if (platform === 'darwin') {
    return path.join(homedir, 'Library', 'Application Support', 'dsdivex-mac', 'control.json');
  }
  return path.join(homedir, '.config', 'dsdivex-mac', 'control.json');
}

function readDiscoveryFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new CtlError(
        `DSDiveX control discovery file not found: ${filePath}\n`
        + 'Start DSDiveX first (for example: npm start) so it writes the control file, or set DSD_CONTROL_FILE.',
        2,
      );
    }
    throw new CtlError(`Cannot read DSDiveX control discovery file: ${filePath} (${err && err.message ? err.message : err})`, 2);
  }
  let data;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new CtlError(`Invalid JSON in DSDiveX control discovery file: ${filePath} (${err.message})`, 2);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new CtlError(`Invalid DSDiveX control discovery file: ${filePath} (expected a JSON object).`, 2);
  }
  return data;
}

function formatHostForUrl(host) {
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
  return host;
}

export function normalizeDiscovery(raw, meta = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CtlError('Invalid DSDiveX control discovery data: expected an object.', 2);
  }
  const where = meta.filePath ? ` in ${meta.filePath}` : '';
  const token = typeof raw.token === 'string' ? raw.token : '';
  if (!token) {
    throw new CtlError(`Invalid DSDiveX control discovery data: missing token${where}.`, 2);
  }

  let rawUrl = '';
  const hasHost = typeof raw.host === 'string' && raw.host.trim() !== '';
  const hasPort = raw.port !== undefined && raw.port !== null && raw.port !== '';
  if (hasPort) {
    const host = hasHost ? raw.host.trim() : '127.0.0.1';
    rawUrl = `http://${formatHostForUrl(host)}:${raw.port}`;
  } else if (typeof raw.url === 'string' && raw.url.trim() !== '') {
    rawUrl = raw.url.trim();
  } else {
    throw new CtlError(`Invalid DSDiveX control discovery data: missing host/port or url${where}.`, 2);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (_) {
    throw new CtlError(`Invalid DSDiveX control URL: ${rawUrl}`, 2);
  }
  if (parsed.protocol !== 'http:') {
    throw new CtlError(`Unsupported DSDiveX control URL protocol: ${parsed.protocol} (only http://127.0.0.1 or http://localhost is supported).`, 2);
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
  if (!isLoopback || parsed.username || parsed.password) {
    throw new CtlError(`Refusing non-loopback DSDiveX control URL: ${rawUrl} (only http://127.0.0.1 or http://localhost is supported).`, 2);
  }
  const normalizedUrl = parsed.href.replace(/\/+$/, '');
  return {
    url: normalizedUrl || `${parsed.protocol}//${parsed.host}`,
    host: hostname,
    port: parsed.port ? Number(parsed.port) : null,
    token,
    source: meta.source || 'unknown',
    filePath: meta.filePath || null,
  };
}

export function resolveDiscovery({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  const fileOverride = env.DSD_CONTROL_FILE;
  if (fileOverride && String(fileOverride).trim()) {
    const filePath = path.resolve(String(fileOverride).trim());
    return normalizeDiscovery(readDiscoveryFile(filePath), { source: 'file', filePath });
  }
  const envUrl = env.DSD_CONTROL_URL;
  if (envUrl && String(envUrl).trim()) {
    const token = env.DSD_CONTROL_TOKEN;
    if (!token) {
      throw new CtlError('DSD_CONTROL_TOKEN is required when DSD_CONTROL_URL is set.', 2);
    }
    return normalizeDiscovery({ url: String(envUrl).trim(), token: String(token) }, { source: 'env' });
  }
  const filePath = defaultDiscoveryPath({ env, platform, homedir });
  return normalizeDiscovery(readDiscoveryFile(filePath), { source: 'default', filePath });
}

function joinEndpoint(baseUrl, endpoint) {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
}

function mapNetworkError(err, discovery, method, endpoint) {
  if (err instanceof CtlError) return err;
  const code = err && err.code;
  const target = `${method} ${endpoint} at ${discovery.url}`;
  if (code === 'ECONNREFUSED') {
    return new CtlError(`Cannot connect to DSDiveX (${target}): connection refused. Is DSDiveX running?`, 2);
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
    return new CtlError(`Cannot connect to DSDiveX (${target}): request timed out.`, 2);
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return new CtlError(`Cannot connect to DSDiveX (${target}): connection error (${code}). Is DSDiveX running?`, 2);
  }
  return new CtlError(`Cannot connect to DSDiveX (${target}): ${err && err.message ? err.message : String(err)}`, 2);
}

function formatHttpError(method, endpoint, status, statusMessage, data, text) {
  let serverError = '';
  let code = '';
  if (data && typeof data === 'object') {
    if (typeof data.error === 'string') serverError = data.error;
    else if (data.error && typeof data.error === 'object') {
      if (typeof data.error.message === 'string') serverError = data.error.message;
      if (data.error.code !== undefined && data.error.code !== null) code = String(data.error.code);
    }
    if (!serverError && typeof data.message === 'string') serverError = data.message;
    if (!code && data.code !== undefined && data.code !== null) code = String(data.code);
  }
  if (!serverError && text && text.trim()) serverError = text.trim().slice(0, 300);

  let message = `DSDiveX ${method} ${endpoint} failed: HTTP ${status}`;
  if (statusMessage) message += ` ${statusMessage}`;
  if (serverError) message += `: ${serverError}`;
  if (code) message += ` (code: ${code})`;
  return message;
}

export function request(discovery, method, endpoint, body, options = {}) {
  const timeout = options.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const url = joinEndpoint(discovery.url, endpoint);
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch (_) {
    return Promise.reject(new CtlError(`Invalid DSDiveX control URL: ${url}`, 2));
  }
  const payload = body === undefined ? null : JSON.stringify(body);
  const headers = {
    Authorization: `Bearer ${discovery.token}`,
    Accept: 'application/json',
  };
  if (payload !== null) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = http.request(parsedUrl, { method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', (err) => fail(mapNetworkError(err, discovery, method, endpoint)));
      res.on('end', () => {
        if (settled) return;
        settled = true;
        const text = Buffer.concat(chunks).toString('utf8');
        let data = null;
        let parseError = null;
        if (text.trim()) {
          try {
            data = JSON.parse(text);
          } catch (err) {
            parseError = err;
          }
        }
        const status = res.statusCode || 0;
        if (status === 401) {
          reject(new CtlError(
            `Unauthorized (401): control token mismatch for DSDiveX at ${discovery.url}. `
            + 'Check the token in the discovery file or DSD_CONTROL_TOKEN.',
            1,
          ));
          return;
        }
        if (status < 200 || status >= 300) {
          reject(new CtlError(formatHttpError(method, endpoint, status, res.statusMessage, data, text), 1));
          return;
        }
        if (parseError) {
          resolve({ raw: text });
          return;
        }
        resolve(data === null ? {} : data);
      });
    });
    req.on('error', (err) => fail(mapNetworkError(err, discovery, method, endpoint)));
    req.setTimeout(timeout, () => {
      const err = new Error(`Request timed out after ${timeout}ms`);
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function unwrapSnapshot(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.running === undefined && data.active === undefined && data.state === undefined
    && data.status && typeof data.status === 'object') {
    return data.status;
  }
  return data;
}

export function isIdleStatus(data) {
  const snapshot = unwrapSnapshot(data);
  if (!snapshot) return false;
  if (typeof snapshot.active === 'boolean') return snapshot.active === false;
  if (typeof snapshot.running === 'boolean') return snapshot.running === false;
  if (typeof snapshot.state === 'string') return IDLE_STATES.has(snapshot.state.trim().toLowerCase());
  return false;
}

export function exitCodeForFinalStatus(data) {
  const snapshot = unwrapSnapshot(data);
  if (!snapshot) return 0;
  const lastRun = snapshot.lastRun && typeof snapshot.lastRun === 'object' ? snapshot.lastRun : null;
  const states = [];
  if (typeof snapshot.state === 'string') states.push(snapshot.state.trim().toLowerCase());
  if (lastRun && typeof lastRun.state === 'string') states.push(lastRun.state.trim().toLowerCase());

  if (states.some((state) => ERROR_STATES.has(state))) return 1;
  if (states.some((state) => STOPPED_STATES.has(state))) return 2;
  if (states.some((state) => SUCCESS_STATES.has(state))) return 0;
  if (snapshot.completed === true || (lastRun && lastRun.completed === true)) return 0;
  if (snapshot.error || (lastRun && lastRun.error)) return 1;
  return 0;
}

function describeStatus(data) {
  const snapshot = unwrapSnapshot(data);
  if (!snapshot) return 'unknown';
  let state = typeof snapshot.state === 'string' ? snapshot.state : '';
  if (!state) {
    if (snapshot.active === true || snapshot.running === true) state = 'running';
    else if (snapshot.active === false || snapshot.running === false) state = 'idle';
    else state = 'unknown';
  }
  const parts = [state];
  if (snapshot.step !== undefined && snapshot.step !== null) {
    parts.push(`step ${snapshot.step}${snapshot.maxSteps !== undefined && snapshot.maxSteps !== null ? `/${snapshot.maxSteps}` : ''}`);
  }
  if (typeof snapshot.message === 'string' && snapshot.message.trim()) {
    parts.push(snapshot.message.trim().slice(0, 120));
  }
  return parts.join(', ');
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForIdle(discovery, options = {}) {
  const timeoutMs = options.timeoutMs ?? options.timeout ?? DEFAULT_WAIT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? WAIT_POLL_INTERVAL_MS;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const requestFn = options.requestFn ?? request;
  const started = now();
  let lastStatus = null;

  while (true) {
    const data = await requestFn(discovery, 'GET', ROUTES.status, undefined, options.requestOptions ?? {});
    lastStatus = data;
    if (isIdleStatus(data)) return data;
    const elapsed = now() - started;
    if (elapsed >= timeoutMs) break;
    await sleep(Math.min(intervalMs, timeoutMs - elapsed));
  }

  const seconds = timeoutMs % 1000 === 0 ? `${timeoutMs / 1000}` : (timeoutMs / 1000).toFixed(3).replace(/0+$/, '');
  throw new CtlError(
    `Timed out after ${seconds}s (${timeoutMs}ms) waiting for DSDiveX to become idle (last state: ${describeStatus(lastStatus)}).`,
    2,
    { lastStatus },
  );
}

function assertResponseOk(data, command) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  const snapshot = unwrapSnapshot(data);
  const explicitFailure = snapshot.ok === false || snapshot.success === false;
  const looksLikeFailure = snapshot.error !== undefined && snapshot.ok !== true
    && snapshot.state === undefined && snapshot.active === undefined && snapshot.running === undefined;
  const startBusy = command === 'start' && (snapshot.busy === true || snapshot.code === 'busy');
  if (!explicitFailure && !looksLikeFailure && !startBusy) return;

  let message = '';
  if (typeof snapshot.error === 'string') message = snapshot.error;
  else if (snapshot.error && typeof snapshot.error === 'object' && typeof snapshot.error.message === 'string') message = snapshot.error.message;
  if (!message && typeof snapshot.message === 'string') message = snapshot.message;
  if (!message) message = 'DSDiveX control request failed.';
  const code = snapshot.code ?? (snapshot.error && typeof snapshot.error === 'object' ? snapshot.error.code : undefined);
  if (code !== undefined && code !== null && code !== '') {
    throw new CtlError(`${message} (code: ${code})`, 1);
  }
  throw new CtlError(message, 1);
}

const KNOWN_KEYS = [
  'ok', 'state', 'active', 'running', 'completed', 'finalMessage', 'result', 'message',
  'step', 'maxSteps', 'logPath', 'goal', 'runId', 'error', 'count', 'stopping',
  'already_idle', 'started', 'mode', 'startedAt', 'endedAt', 'interjections', 'lastRun',
];

function formatValue(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch (_) {
    return String(value);
  }
}

export function formatResult(command, data) {
  if (data === null || data === undefined) return `${command}: empty response`;
  if (typeof data !== 'object' || Array.isArray(data)) {
    return `${command}: ${typeof data === 'string' ? data : formatValue(data)}`;
  }
  const snapshot = unwrapSnapshot(data);
  const view = {};
  if (!Object.prototype.hasOwnProperty.call(snapshot, 'state')) {
    if (typeof snapshot.active === 'boolean') view.state = snapshot.active ? 'running' : 'idle';
    else if (typeof snapshot.running === 'boolean') view.state = snapshot.running ? 'running' : 'idle';
  }
  Object.assign(view, snapshot);

  const keys = [];
  for (const key of KNOWN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(view, key)) keys.push(key);
  }
  for (const key of Object.keys(view)) {
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length === 0) return `${command}: ok`;
  return keys.map((key) => `${key}: ${formatValue(view[key])}`).join('\n');
}

function emitResult(writeOut, command, data, json) {
  if (json) {
    writeOut(JSON.stringify(data === undefined ? {} : data));
    return;
  }
  writeOut(formatResult(command, data));
}

function parseJsonArg(raw, command) {
  let text = String(raw == null ? '' : raw);
  if (text === '-') {
    try { text = fs.readFileSync(0, 'utf8'); } catch (err) {
      throw new CtlError(`Cannot read ${command} JSON from stdin: ${err && err.message ? err.message : err}`, 1);
    }
  } else if (text.startsWith('@') && text.length > 1) {
    const file = text.slice(1);
    try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
      throw new CtlError(`Cannot read ${command} JSON file ${file}: ${err && err.message ? err.message : err}`, 1);
    }
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (err) {
    throw new CtlError(`${command} requires a valid JSON argument (${err.message}).`, 1);
  }
  return parsed;
}

function validateCommandArgs(opts) {
  const { command, args } = opts;
  if (command === 'helper') {
    if (args.length !== 1) {
      throw new CtlError('helper requires exactly one JSON object argument: helper \'{"cmd":"capture"}\'', 1);
    }
    const body = parseJsonArg(args[0], 'helper');
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new CtlError('helper requires a JSON object argument with a cmd field.', 1);
    }
    if (typeof body.cmd !== 'string' || !body.cmd.trim()) {
      throw new CtlError('helper JSON object requires a non-empty cmd field.', 1);
    }
    return { body };
  }
  if (command === 'sequence') {
    if (args.length !== 1) {
      throw new CtlError('sequence requires exactly one JSON array argument (or a sequence object with steps).', 1);
    }
    const parsed = parseJsonArg(args[0], 'sequence');
    let body;
    if (Array.isArray(parsed)) body = { cmd: 'sequence', steps: parsed };
    else if (parsed && typeof parsed === 'object') body = Object.assign({ cmd: 'sequence' }, parsed);
    else throw new CtlError('sequence requires a JSON array of steps.', 1);
    if (!Array.isArray(body.steps)) {
      throw new CtlError('sequence requires a JSON array of steps or an object with a steps array.', 1);
    }
    return { body };
  }
  if (command === 'start') {
    if (args.length !== 1) {
      throw new CtlError('start requires exactly one goal argument: start "<goal>"', 1);
    }
    if (!args[0].trim()) throw new CtlError('start requires a non-empty goal.', 1);
    return { goal: args[0] };
  }
  if (command === 'interject') {
    if (args.length !== 1) {
      throw new CtlError('interject requires exactly one text argument: interject "<text>"', 1);
    }
    if (!args[0].trim()) throw new CtlError('interject requires non-empty text.', 1);
    return { text: args[0] };
  }
  if (args.length !== 0) {
    throw new CtlError(`${command} does not accept positional arguments: ${args.join(' ')}`, 1);
  }
  return {};
}

function normalizeWriteLine(line) {
  const text = String(line);
  return text.endsWith('\n') ? text : `${text}\n`;
}

export async function main(argv = process.argv.slice(2), context = {}) {
  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  const homedir = context.homedir ?? os.homedir();
  const stdout = context.stdout ?? process.stdout;
  const stderr = context.stderr ?? process.stderr;
  const writeOut = (line) => stdout.write(normalizeWriteLine(line));
  const writeErr = (line) => stderr.write(normalizeWriteLine(line));
  const requestFn = context.requestFn ?? request;
  const requestOptions = context.requestOptions ?? {};

  try {
    const opts = parseArgs(argv);
    if (opts.help) {
      writeOut(USAGE);
      return 0;
    }
    if (!opts.command) {
      writeErr(`Missing command.\n\n${USAGE}`);
      return 1;
    }
    if (!COMMANDS.has(opts.command)) {
      writeErr(`Unknown command: ${opts.command}\n\n${USAGE}`);
      return 1;
    }
    if (opts.wait && opts.command !== 'start') {
      throw new CtlError('--wait is only supported with the start command.', 1);
    }
    const commandArgs = validateCommandArgs(opts);
    const discovery = resolveDiscovery({ env, platform, homedir });
    const timeoutMs = opts.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;

    if (opts.command === 'start') {
      const startData = await requestFn(discovery, 'POST', ROUTES.start, { goal: commandArgs.goal }, requestOptions);
      assertResponseOk(startData, 'start');
      if (opts.wait) {
        const finalData = await waitForIdle(discovery, {
          timeoutMs,
          requestFn,
          sleep: context.sleep,
          now: context.now,
          requestOptions,
        });
        emitResult(writeOut, 'start', finalData, opts.json);
        return exitCodeForFinalStatus(finalData);
      }
      emitResult(writeOut, 'start', startData, opts.json);
      return 0;
    }

    if (opts.command === 'interject') {
      const data = await requestFn(discovery, 'POST', ROUTES.interject, { text: commandArgs.text }, requestOptions);
      assertResponseOk(data, 'interject');
      emitResult(writeOut, 'interject', data, opts.json);
      return 0;
    }

    if (opts.command === 'stop') {
      const data = await requestFn(discovery, 'POST', ROUTES.stop, {}, requestOptions);
      assertResponseOk(data, 'stop');
      emitResult(writeOut, 'stop', data, opts.json);
      return 0;
    }

    if (opts.command === 'status') {
      const data = await requestFn(discovery, 'GET', ROUTES.status, undefined, requestOptions);
      emitResult(writeOut, 'status', data, opts.json);
      return 0;
    }

    if (opts.command === 'wait') {
      const finalData = await waitForIdle(discovery, {
        timeoutMs,
        requestFn,
        sleep: context.sleep,
        now: context.now,
        requestOptions,
      });
      emitResult(writeOut, 'wait', finalData, opts.json);
      return exitCodeForFinalStatus(finalData);
    }

    if (opts.command === 'helper' || opts.command === 'sequence') {
      const helperRequestOptions = Object.assign({}, requestOptions, {
        timeout: requestOptions.timeout ?? opts.timeoutMs ?? DEFAULT_HELPER_TIMEOUT_MS,
      });
      const data = await requestFn(discovery, 'POST', ROUTES.helper, commandArgs.body, helperRequestOptions);
      emitResult(writeOut, opts.command, data, opts.json);
      if (data && data.ok === false) {
        let err = typeof data.error === 'string' ? data.error : 'helper request failed';
        if (data.failed_index !== undefined) err += ` (step ${data.failed_index})`;
        if (data.message) err += `: ${data.message}`;
        writeErr(err);
        return 1;
      }
      return 0;
    }

    return 1;
  } catch (error) {
    if (error instanceof CtlError) {
      writeErr(error.message);
      return error.exitCode;
    }
    writeErr(`Error: ${error && error.message ? error.message : String(error)}`);
    return 1;
  }
}

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch (_) {
    return false;
  }
})();

if (isDirectExecution) {
  main().then((code) => {
    process.exitCode = code;
  }, (error) => {
    process.stderr.write(`Error: ${error && error.message ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
