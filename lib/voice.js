'use strict';
// Spawns the Python voice worker (sounddevice + Silero VAD) and re-emits JSON line events
// to the Electron main process. ASR modes:
//   · cloud (default): worker runs VAD only (--cloud) and emits `segment` with a 16-bit PCM
//     mono 16k WAV; this service uploads it to DeepSeek POST /v1/tools/asr (multipart `file`).
//   · local: worker runs SenseVoice-Small (sherpa-onnx) and emits `final` directly.
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const readline = require('readline');

function firstExisting(list) { return list.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }); }

// Per-engine model manifests: relative paths under a model directory.
const VOICE_MODEL_MANIFESTS = {
  qwen3mlx: [
    'Qwen3-ASR-0.6B-bf16/config.json',
    'Qwen3-ASR-0.6B-bf16/model.safetensors',
    'Qwen3-ASR-0.6B-bf16/generation_config.json',
    'Qwen3-ASR-0.6B-bf16/preprocessor_config.json',
    'Qwen3-ASR-0.6B-bf16/tokenizer_config.json',
    'Qwen3-ASR-0.6B-bf16/chat_template.json',
    'Qwen3-ASR-0.6B-bf16/vocab.json',
    'Qwen3-ASR-0.6B-bf16/merges.txt',
    'silero_vad.onnx',
  ],
  sensevoice: [
    'sensevoice/model.int8.onnx',
    'sensevoice/tokens.txt',
    'silero_vad.onnx',
  ],
  deepseek: [
    'silero_vad.onnx',
  ],
};

function manifestProvider(provider) {
  const p = String(provider || '').toLowerCase();
  if (p === 'deepseek' || p === 'sensevoice') return p;
  return 'qwen3mlx';
}

function voiceModelManifest(provider) {
  return VOICE_MODEL_MANIFESTS[manifestProvider(provider)].slice();
}

// Check a model directory (or the first complete candidate from modelsDirs) and
// return the missing files by name. `dir` names the directory that was checked.
function checkVoiceModels(opts = {}) {
  const provider = manifestProvider(opts.provider);
  const files = voiceModelManifest(provider);
  const exists = typeof opts.exists === 'function'
    ? opts.exists
    : (p) => { try { return fs.existsSync(p); } catch (_) { return false; } };
  const dirs = Array.isArray(opts.modelsDirs) && opts.modelsDirs.length
    ? opts.modelsDirs.filter(Boolean)
    : (opts.modelsDir ? [opts.modelsDir] : []);
  if (!dirs.length) return { provider, dir: '', ok: false, missing: files };
  let best = null;
  for (const dir of dirs) {
    const missing = files.filter((rel) => !exists(path.join(dir, rel)));
    if (!missing.length) return { provider, dir, ok: true, missing: [] };
    if (!best || missing.length < best.missing.length) best = { provider, dir, ok: false, missing };
  }
  return best;
}

function voiceModelMissingMessage(check) {
  const c = check || {};
  const miss = c.missing && c.missing.length ? `，缺少：${c.missing.join('、')}` : '';
  return `未找到本地语音模型（${c.dir || ''}）${miss}`;
}

// Model directories in resolution order: env override, configured location,
// repo/package locations.
function voiceModelDirs(opts = {}) {
  const root = opts.root || path.join(__dirname, '..');
  const env = opts.env || process.env;
  const resourcesPath = opts.resourcesPath;
  return [
    env.DSD_VOICE_MODELS,
    opts.modelsDir,
    path.join(root, 'models'),
    path.join(root, '..', 'models'),
    resourcesPath ? path.join(resourcesPath, 'models') : null,
    path.resolve(root, '..', '..', '..', '..', '..', 'models'),
  ].filter(Boolean);
}

// Python interpreter candidates in resolution order. macOS keeps its original
// order; Windows checks DSD_VOICE_PYTHON, packaged runtime, .venv\Scripts,
// parent fallbacks, the py launcher and PATH python.
function pythonCandidates(opts = {}) {
  const root = opts.root || path.join(__dirname, '..');
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const resourcesPath = opts.resourcesPath;
  if (platform === 'win32') {
    const out = [];
    if (env.DSD_VOICE_PYTHON) out.push(env.DSD_VOICE_PYTHON);
    if (resourcesPath) out.push(path.join(resourcesPath, 'python', 'python.exe'));
    out.push(path.join(root, '.venv', 'Scripts', 'python.exe'));
    for (let depth = 1; depth <= 5; depth++) {
      const up = path.resolve(root, ...Array(depth).fill('..'));
      out.push(path.join(up, '.venv', 'Scripts', 'python.exe'));
    }
    out.push('py', 'python.exe', 'python');
    return out;
  }
  return [
    env.DSD_VOICE_PYTHON,
    path.join(root, '..', 'python', 'bin', 'python3.12'), // packaged: Contents/Resources/python（内嵌运行时优先）
    resourcesPath ? path.join(resourcesPath, 'python', 'bin', 'python3.12') : null,
    path.join(root, '.venv', 'bin', 'python'),
    path.resolve(root, '..', '..', '..', '..', '..', '.venv', 'bin', 'python'), // 外部 fallback: dist → mac/.venv
    '/opt/homebrew/bin/python3.12',
    '/usr/local/bin/python3',
  ].filter(Boolean);
}

// Resolve a bare Windows command name to a concrete interpreter path so callers
// get a spawnable executable (`py` is asked for the interpreter it selects).
function probeWindowsPython(cmd) {
  try {
    if (cmd === 'py') {
      const r = spawnSync('py', ['-3', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const out = r && r.status === 0 ? String(r.stdout || '').trim().split(/\r?\n/).pop() : '';
      return out && fs.existsSync(out) ? out : null;
    }
    const r = spawnSync('where', [cmd], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const out = r && r.status === 0 ? String(r.stdout || '').trim().split(/\r?\n/)[0] : '';
    return out && fs.existsSync(out) ? out : null;
  } catch (_) {
    return null;
  }
}

// Pick the first usable Python candidate. Path-like candidates must exist (unless
// an exists() checker is injected); bare Windows command names are resolved to
// their concrete executable path.
function resolvePython(opts = {}) {
  const platform = opts.platform || process.platform;
  const exists = typeof opts.exists === 'function'
    ? opts.exists
    : (p) => { try { return fs.existsSync(p); } catch (_) { return false; } };
  const commandExists = typeof opts.commandExists === 'function' ? opts.commandExists : null;
  for (const cand of pythonCandidates(opts)) {
    if (/[\\/]/.test(cand)) {
      if (exists(cand)) return cand;
    } else if (platform === 'win32') {
      if (commandExists) {
        if (commandExists(cand)) return cand;
      } else {
        const resolved = probeWindowsPython(cand);
        if (resolved) return resolved;
      }
    } else if (exists(cand)) {
      return cand;
    }
  }
  return null;
}

// Default ASR engine: macOS keeps local Qwen3-ASR (MLX); Windows picks local
// ONNX SenseVoice when its model files exist, otherwise cloud DeepSeek ASR.
function defaultAsrProvider(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return 'qwen3mlx';
  const dirs = Array.isArray(opts.modelsDirs) ? opts.modelsDirs : voiceModelDirs(opts);
  return checkVoiceModels({ provider: 'sensevoice', modelsDirs: dirs }).ok ? 'sensevoice' : 'deepseek';
}

// One-time migration of a legacy qwen3mlx config on Windows. Returns null when
// nothing needs migrating; callers persist cfg.asrProviderMigratedWin = true.
function migrateWindowsAsrProvider(cfg, opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') return null;
  if (!cfg || cfg.asrProviderMigratedWin) return null;
  if (String(cfg.asrProvider || '').toLowerCase() !== 'qwen3mlx') return null;
  const provider = defaultAsrProvider(opts);
  const label = provider === 'sensevoice' ? '本地 ONNX SenseVoice' : '云端 DeepSeek ASR';
  return {
    provider,
    changed: true,
    warning: `Windows 没有 MLX 运行时，旧配置 asrProvider=qwen3mlx 已一次性迁移为 ${provider}（${label}）`,
  };
}

// One-time Windows voice opt-in migration: old builds defaulted voice to on.
// After this migration, Windows starts with voice disabled unless the user
// explicitly enables it (settings/config) or sets DSD_VOICE=1.
function migrateWindowsVoiceOptIn(cfg, rawCfg, platform = process.platform) {
  if (platform !== 'win32' || !cfg) return { cfg, changed: false };
  if (rawCfg && rawCfg.voiceOptInMigratedWin) return { cfg, changed: false };
  const changed = cfg.voiceEnabled !== false || cfg.voiceOptInMigratedWin !== true;
  cfg.voiceEnabled = false;
  cfg.voiceOptInMigratedWin = true;
  return { cfg, changed };
}

function voiceEnabledNow(cfg, env = process.env) {
  const e = env || {};
  if (e.DSD_NO_VOICE) return false;
  if (e.DSD_VOICE === '1') return true;
  return !cfg || cfg.voiceEnabled !== false;
}

function unsupportedAsrProviderMessage(provider, platform) {
  const p = String(provider || '').toLowerCase();
  if ((platform || process.platform) !== 'win32') return '';
  if (p === 'qwen3mlx') {
    return 'Windows 第一版不支持本地 MLX 语音引擎（qwen3mlx）；请改用本地 ONNX SenseVoice（sensevoice）或云端 DeepSeek ASR（deepseek）';
  }
  if (p !== 'sensevoice' && p !== 'deepseek') {
    return `Windows 不支持的语音引擎（${provider}）；请改用本地 ONNX SenseVoice（sensevoice）或云端 DeepSeek ASR（deepseek）`;
  }
  return '';
}

// 本地 Qwen3-ASR（MLX）总上下文预算：系统提示 + 热词 + 音频 token + 生成 token = 2048
// 可用环境变量 DSD_VOICE_MAX_CONTEXT 临时覆盖（>=512）
const VOICE_MAX_CONTEXT = Math.max(512, Number(process.env.DSD_VOICE_MAX_CONTEXT) || 2048);

// DeepSeek ASR endpoint from a base URL (https://api.deepseek.com → /v1/tools/asr)
function asrUrl(base) {
  let b = String(base || '').trim().replace(/\/+$/, '');
  if (!b) b = 'https://api.deepseek.com';
  if (/\/v1\/tools\/asr$/i.test(b)) return b;
  if (/\/v1$/i.test(b)) return b + '/tools/asr';
  return b + '/v1/tools/asr';
}

function normAsrConfig(a, platform) {
  const win = (platform || process.platform) === 'win32';
  const raw = String((a && a.provider) || '').toLowerCase();
  // Windows 保留 sensevoice（本地 ONNX）；macOS 只保留 deepseek 与 qwen3mlx（旧 sensevoice/local 迁移到 qwen3mlx）
  const provider = raw === 'deepseek' ? 'deepseek' : (win && raw === 'sensevoice') ? 'sensevoice' : 'qwen3mlx';
  const baseUrl = String((a && a.baseUrl) || '').trim() || 'https://api.deepseek.com';
  return {
    provider,
    apiKey: String((a && a.apiKey) || '').trim(),
    baseUrl,
    timeoutMs: Math.max(1000, Number(a && a.timeoutMs) || 60000),
    hotwords: String((a && a.hotwords) || '').trim(),
    hotwordCount: Math.max(0, Number(a && a.hotwordCount) || 0),
  };
}

class VoiceService {
  constructor(opts = {}) {
    this.log = opts.log || (() => {});
    this.onState = opts.onState || (() => {});
    this.onFinal = opts.onFinal || (() => {});
    this.proc = null;
    this.running = false;
    this.state = 'off';
    this.platform = opts.platform || process.platform;
    this.root = opts.root || path.join(__dirname, '..');
    this.appPath = opts.appPath || null;
    this.modelsDir = opts.modelsDir || null; // 指定模型目录（独立模型包解压位置）
    this._asrChain = Promise.resolve();
    this._stopped = false;
  }

  _resolve() {
    const root = this.root; // mac/ in dev, Contents/Resources/app in packaged
    const python = resolvePython({
      root,
      platform: this.platform,
      resourcesPath: process.resourcesPath,
      env: process.env,
    });
    const workerCandidates = [path.join(root, 'voice', 'voice_worker.py'), path.resolve(root, '..', '..', '..', '..', '..', 'voice', 'voice_worker.py')];
    const worker = firstExisting(workerCandidates);
    const modelDirs = voiceModelDirs({ root, modelsDir: this.modelsDir, resourcesPath: process.resourcesPath, env: process.env });
    return { python, worker, modelDirs };
  }

  start(opts = {}) {
    if (this.running) return;
    const platform = this.platform || process.platform;
    const asr = normAsrConfig(opts && opts.asr, platform);
    const unsupported = unsupportedAsrProviderMessage(asr.provider, platform);
    if (unsupported) { this.log('语音未启动：' + unsupported, 'error'); this.onState({ state: 'error', message: unsupported }); return; }
    const cloud = asr.provider === 'deepseek';
    const mlx = asr.provider === 'qwen3mlx';
    const { python, worker, modelDirs } = this._resolve();
    if (!python) { this.log('语音未启动：找不到 Python 运行时（内嵌 Resources/python 或 .venv）', 'warn'); this.onState({ state: 'error', message: '缺少 Python 运行时' }); return; }
    if (!worker) { this.log('语音未启动：找不到 voice_worker.py', 'warn'); return; }
    if (cloud && !asr.apiKey) {
      this.log('语音未启动：云端识别缺少 API Key（请在设置填写 DeepSeek API Key 或 ASR 专用 Key）', 'error');
      this.onState({ state: 'error', message: '云端 ASR 缺少 API Key' });
      return;
    }
    let model = '', tokens = '', vad = '', mlxDir = '';
    for (const d of modelDirs) {
      if (!vad) { const v = path.join(d, 'silero_vad.onnx'); if (fs.existsSync(v)) vad = v; }
      if (!cloud && !mlx && !model) {
        const m = path.join(d, 'sensevoice', 'model.int8.onnx');
        const t = path.join(d, 'sensevoice', 'tokens.txt');
        if (fs.existsSync(m) && fs.existsSync(t)) { model = m; tokens = t; }
      }
      if (mlx && !mlxDir) {
        for (const sub of ['Qwen3-ASR-0.6B-bf16', 'qwen3-asr-mlx']) {
          const dir = path.join(d, sub);
          if (fs.existsSync(path.join(dir, 'config.json')) && fs.existsSync(path.join(dir, 'model.safetensors'))) { mlxDir = dir; break; }
        }
      }
    }
    if (!vad) { this.log('语音未启动：找不到 models/silero_vad.onnx', 'warn'); this.onState({ state: 'error', message: '缺少 VAD 模型' }); return; }
    if (mlx && !mlxDir) {
      const check = checkVoiceModels({ provider: 'qwen3mlx', modelsDirs: modelDirs });
      this.log(`语音未启动：${voiceModelMissingMessage(check)}（请把独立模型包解压到 ${this.modelsDir || 'models'}，需包含 Qwen3-ASR-0.6B-bf16/model.safetensors 与 silero_vad.onnx）`, 'warn');
      this.onState({ state: 'error', message: '缺少 Qwen3-ASR MLX 模型' });
      return;
    }
    if (!cloud && !mlx && !model) {
      const check = checkVoiceModels({ provider: 'sensevoice', modelsDirs: modelDirs });
      this.log(`语音未启动：${voiceModelMissingMessage(check)}`, 'warn');
      this.onState({ state: 'error', message: '缺少本地语音模型' });
      return;
    }

    try {
      const muteMs = Math.max(0, Math.round(Number(opts && opts.muteMs) || 0));
      const args = [worker, '--vad', vad];
      if (cloud) args.push('--cloud');
      else if (mlx) {
        args.push('--engine', 'qwen3mlx', '--mlx-model', mlxDir);
        if (asr.hotwords) args.push('--hotwords', asr.hotwords);
        args.push('--max-context', String(VOICE_MAX_CONTEXT));
      } else {
        args.push('--engine', 'sensevoice', '--model', model, '--tokens', tokens);
      }
      if (muteMs > 0) args.push('--mute-ms', String(muteMs));
      args.push('--parent-pid', String(process.pid));
      if (opts && opts.wav) args.push('--wav', String(opts.wav));
      // 清理可能干扰内嵌 Python 定位的环境变量（standalone Python 会按自身路径推导 prefix）
      const env = Object.assign({}, process.env);
      delete env.PYTHONPATH;
      delete env.PYTHONHOME;
      env.PYTHONNOUSERSITE = '1';
      env.PYTHONIOENCODING = 'utf-8';
      this.proc = spawn(python, args, { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true });
    } catch (e) {
      this.log('语音进程启动失败：' + e.message, 'error'); return;
    }
    this.running = true;
    this._stopped = false;
    this._asrChain = Promise.resolve();
    this._setState({ state: 'starting', message: '语音加载中…' });
    if (cloud) this.log(`语音识别：云端 DeepSeek ASR（${asrUrl(asr.baseUrl)}）`, 'info');
    else if (mlx) this.log(`语音识别：本地 Qwen3-ASR-0.6B（MLX）${asr.hotwordCount ? `，热词 ${asr.hotwordCount} 条` : '，未启用热词'}`, 'info');
    else this.log('语音识别：本地 SenseVoice-Small', 'info');
    const procRef = this.proc;
    const rl = readline.createInterface({ input: procRef.stdout });
    rl.on('line', (line) => {
      let msg; try { msg = JSON.parse(line); } catch (_) { return; }
      const ev = msg.event;
      if (ev === 'ready') {
        this._setState({ state: 'listening', message: '正在监听…' });
        this.log('语音监听已启动（' + (msg.device || '麦克风') + '）', 'success');
      } else if (ev === 'model_loaded') {
        if (cloud) this.log('Silero VAD 已就绪（云端识别模式，不加载本地 ASR）');
        else if (mlx) this.log(`Qwen3-ASR-0.6B（MLX）已加载（${msg.load_ms}ms，上下文预算 ${msg.max_context || VOICE_MAX_CONTEXT} tokens${msg.hotwords_chars ? `，热词 ${msg.hotwords_tokens != null ? msg.hotwords_tokens + ' tokens' : msg.hotwords_chars + ' 字符'}` : '，未启用热词'}）`);
        else this.log(`SenseVoice-Small 已加载（${msg.load_ms}ms）`);
      } else if (ev === 'voice_start') {
        this._setState({ state: 'speaking', message: '正在聆听…' });
      } else if (ev === 'voice_end') {
        this._setState({ state: 'transcribing', message: '语音转写中…' });
      } else if (ev === 'segment') {
        if (!cloud) return;
        const wavB64 = String(msg.wav_b64 || '');
        if (!wavB64) return;
        const durMs = Number(msg.dur_ms) || 0;
        this._setState({ state: 'transcribing', message: '云端识别中…' });
        this._asrChain = this._asrChain.then(() => this._recognizeCloud(wavB64, durMs, asr, procRef)).catch(() => {});
      } else if (ev === 'final') {
        this._setState({ state: 'listening', message: '正在监听…' });
        this.onFinal(String(msg.text || ''), Object.assign({ provider: asr.provider }, msg));
      } else if (ev === 'empty') {
        this._setState({ state: 'listening', message: '正在监听…' });
      } else if (ev === 'dropped') {
        this._setState({ state: 'listening', message: '正在监听…' });
        this.log(`识别跟不上说话速度，已丢弃一句（${msg.dur_ms || 0}ms，队列 ${msg.queued || 0}）`, 'warn');
      } else if (ev === 'error') {
        this._setState({ state: 'error', message: msg.error || '语音错误' });
        this.log('语音错误：' + (msg.error || ''), 'error');
      }
    });
    procRef.stderr.on('data', (d) => {
      const t = String(d || '').trim();
      if (t) this.log('[voice stderr] ' + t.slice(0, 240), 'warn');
    });
    procRef.on('exit', (code) => {
      if (this.proc === procRef) { this.running = false; this.proc = null; }
      if (this.state !== 'off') { this._setState({ state: 'off', message: '语音已停止' }); }
      if (code && code !== 0 && !this._stopped) this.log('语音进程退出 code=' + code, 'warn');
    });
  }

  // Cloud ASR: DeepSeek POST /v1/tools/asr (multipart/form-data, field `file`, 16-bit PCM WAV)
  async _cloudAsr(wavB64, durMs, asr) {
    const t0 = Date.now();
    const buf = Buffer.from(wavB64, 'base64');
    const url = asrUrl(asr.baseUrl);
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'audio/wav' }), 'speech.wav');
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + asr.apiKey, Accept: 'application/json' },
        body: fd,
        signal: AbortSignal.timeout(asr.timeoutMs),
      });
    } catch (e) {
      const m = (e && e.name === 'TimeoutError') ? `超时(${asr.timeoutMs}ms)` : (e && e.message || String(e));
      throw new Error('网络错误：' + m);
    }
    const txt = await res.text();
    if (!res.ok) {
      let detail = txt.slice(0, 240);
      try { const j = JSON.parse(txt); detail = (j.error && (j.error.message || j.error)) || j.message || detail; } catch (_) {}
      const hint = { 400: '音频格式不被接受', 408: '上传超时', 413: '音频超过 8 MiB', 429: '请求过多', 503: '服务繁忙', 504: '识别超时' }[res.status] || '';
      throw new Error(`HTTP ${res.status}${hint ? '（' + hint + '）' : ''}${detail ? '：' + String(detail).slice(0, 180) : ''}`);
    }
    let j; try { j = JSON.parse(txt); } catch (_) { throw new Error('返回不是 JSON'); }
    return {
      text: String(j.text || '').trim(),
      requestId: j.request_id || '',
      durationMs: Number(j.duration_ms) || durMs || 0,
      ms: Date.now() - t0,
    };
  }

  async _recognizeCloud(wavB64, durMs, asr, procRef) {
    const stale = () => this._stopped || (this.proc !== procRef && this.proc !== null);
    if (stale()) return;
    try {
      const r = await this._cloudAsr(wavB64, durMs, asr);
      if (stale()) return;
      if (r.text) {
        this.log(`云端识别（${r.ms}ms，音频 ${r.durationMs}ms）：${r.text.slice(0, 60)}`, 'success');
        if (this.running) this._setState({ state: 'listening', message: '正在监听…' });
        this.onFinal(r.text, { dur_ms: r.durationMs, asr_ms: r.ms, provider: 'deepseek', request_id: r.requestId, source: 'cloud-asr' });
      } else if (this.running) {
        this._setState({ state: 'listening', message: '正在监听…' });
      }
    } catch (e) {
      if (stale()) return;
      this.log('云端识别失败：' + (e && e.message || e), 'error');
      if (this.running) this._setState({ state: 'listening', message: '正在监听…' });
    }
  }

  _setState(s) {
    this.state = s.state;
    try { this.onState(s); } catch (_) {}
  }

  stop() {
    this._stopped = true;
    this._setState({ state: 'off', message: '语音已停止' });
    const proc = this.proc;
    if (proc) {
      // Windows venv python is a launcher that owns the real worker child; kill the
      // whole tree so the microphone handle is released instead of leaking a child.
      if (this.platform === 'win32' && proc.pid) {
        try {
          spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
        } catch (_) { try { proc.kill(); } catch (_) {} }
      } else {
        try { proc.kill('SIGTERM'); } catch (_) {}
        setTimeout(() => { try { if (proc) proc.kill('SIGKILL'); } catch (_) {} }, 800);
      }
    }
    this.running = false;
  }
}

module.exports = {
  VoiceService,
  asrUrl,
  normAsrConfig,
  VOICE_MODEL_MANIFESTS,
  voiceModelManifest,
  checkVoiceModels,
  voiceModelMissingMessage,
  voiceModelDirs,
  pythonCandidates,
  resolvePython,
  defaultAsrProvider,
  migrateWindowsAsrProvider,
  migrateWindowsVoiceOptIn,
  voiceEnabledNow,
  unsupportedAsrProviderMessage,
};
