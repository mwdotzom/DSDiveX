'use strict';
const fsErr = require('fs');
const path = require('path');
const os = require('os');
const { platformId, profile, helperBuildHint } = require('./lib/platform');
const _errLog = path.join(os.tmpdir(), 'dsd_main_error.log');
process.on('uncaughtException', (e) => { try { fsErr.appendFileSync(_errLog, 'UNCAUGHT ' + ((e && e.stack) || e) + '\n'); } catch (_) {} console.error(e); });
process.on('unhandledRejection', (e) => { try { fsErr.appendFileSync(_errLog, 'UNHANDLED ' + ((e && e.stack) || e) + '\n'); } catch (_) {} console.error(e); });
const { app, BrowserWindow, ipcMain, screen, shell, systemPreferences, Tray, Menu, nativeImage, dialog, globalShortcut } = require('electron');
const fs = require('fs');
const { NativeHelper } = require('./lib/native');
const { GlowWindow } = require('./lib/glowWindow');
const { AnnotationWindow } = require('./lib/annotationWindow');
const { VoiceService, voiceModelManifest, checkVoiceModels, voiceModelDirs, defaultAsrProvider, migrateWindowsAsrProvider, migrateWindowsVoiceOptIn, voiceEnabledNow, unsupportedAsrProviderMessage } = require('./lib/voice');
const { buildHotwords, HOTWORD_LIMIT } = require('./lib/hotwords');
const { Agent, DEFAULT_TASK_PROMPT } = require('./lib/agent');
const { OperatorControl } = require('./lib/operator-control');
const { createControlBridge } = require('./lib/control-bridge');
const { createVisionHandler } = require('./lib/vision');
const { evaluateVoiceGate, normalizeGate } = require('./lib/voice-gate');

const gotSingleInstanceLock = app.requestSingleInstanceLock();

const IND = 180;

function resizeVisionImage(buf, mime, maxWidth) {
  try {
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    if (!size.width || !size.height || size.width <= maxWidth) return null;
    const width = maxWidth;
    const height = Math.max(1, Math.round(size.height * width / size.width));
    const out = img.resize({ width, height, quality: 'good' }).toJPEG(85);
    if (!out || !out.length) return null;
    return { buffer: out, mime: 'image/jpeg', width, height, sourceWidth: size.width, sourceHeight: size.height, resized: true };
  } catch (_) {
    return null;
  }
}

const DEFAULT_CFG = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  taskPrompt: DEFAULT_TASK_PROMPT,
  maxSteps: 50,
  historyLimit: 24,
  settleMs: 100,
  maxTokens: 192,
  planMaxTokens: 1600,
  temperature: 0,
  mock: false,
  voiceEnabled: process.platform !== 'win32',
  voiceOptInMigratedWin: false,
  hotkeyBar: 'CommandOrControl+Alt+Space',
  hotkeyStop: 'CommandOrControl+Alt+Esc',
  hotkeyVoice: 'CommandOrControl+Alt+V',
  hotkeyVoiceArm: 'CommandOrControl+Alt+M',
  voiceGate: 'wake',
  voiceWakeWords: '小D,DSD,迪艾斯迪',
  indicatorVisible: true,
  controlPort: 0,
  // 语音识别：qwen3mlx=本地 Qwen3-ASR-0.6B（MLX，macOS 默认）；deepseek=云端 DeepSeek ASR（/v1/tools/asr）；sensevoice=本地 ONNX SenseVoice（Windows 检测到模型时默认）
  asrProvider: process.platform === 'win32' ? 'deepseek' : 'qwen3mlx',
  asrProviderMigratedWin: false,
  asrBaseUrl: '',   // 留空沿用 baseUrl（仅云端）
  asrApiKey: '',    // 留空沿用 apiKey（仅云端）
  // 本地 Qwen3-ASR 热词上下文（上限 180 条）
  hotwordsEnabled: true,
  hotwordsIncludeApps: true,
  hotwordsExtra: '',
  permsOnboarded: false,
};

function normAsrProvider(v) {
  // macOS 保留本地 Qwen3-ASR（MLX）与云端 DeepSeek ASR；Windows 保留 sensevoice/deepseek（qwen3mlx 会在启动时报不支持）
  const s = String(v || '').toLowerCase();
  if (process.platform === 'win32') {
    if (s === 'deepseek' || s === 'sensevoice' || s === 'qwen3mlx') return s;
    return defaultAsrProvider({ platform: process.platform, root: __dirname, modelsDir: localModelsDir(), resourcesPath: process.resourcesPath });
  }
  return s === 'deepseek' ? 'deepseek' : 'qwen3mlx';
}

function mediaAccessStatus(kind) {
  try {
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const s = systemPreferences.getMediaAccessStatus(kind);
      if (s) return s;
    }
  } catch (_) {}
  return 'unknown';
}
async function askMediaAccess(kind) {
  try { if (process.platform === 'darwin') await systemPreferences.askForMediaAccess(kind); } catch (_) {}
}
function privacyPaneUrl(which) {
  if (process.platform !== 'darwin') return 'ms-settings:privacy';
  let pane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
  if (which === 'ax') pane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
  if (which === 'mic') pane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
  if (which === 'listen') pane = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent';
  return pane;
}

let cfg = Object.assign({}, DEFAULT_CFG);
let asrMigrationWarning = '';
let helper, agent, glow, annotation, voice, tray, operator, controlBridge = null;
let settingsWin = null, indicatorWin = null, permWin = null, operatorWin = null;
let indicatorVisible = true;
let trayMenu = null;
let hotkeyWarnings = [];
let isQuitting = false;
let lastVoiceState = { state: 'starting', message: '语音加载中…' };
let voiceArmedUntil = 0;
const VOICE_ARM_MS = 15000;

// 独立模型包：解压到“文档/DSDiveXMODLE/”生成 文档/DSDiveXMODLE/models/...；启动前检测该位置
const MODEL_PKG_NAME = 'DSDiveX-models-v0.1.0-macos-arm64.zip';
const MODEL_ROOT_NAME = 'DSDiveXMODLE';
const LOCAL_MODEL_SUBDIR = 'Qwen3-ASR-0.6B-bf16';
const LOCAL_MODEL_FILES = voiceModelManifest('qwen3mlx');
function localModelExtractDir() { return path.join(app.getPath('documents'), MODEL_ROOT_NAME); }
function localModelsDir() { return path.join(localModelExtractDir(), 'models'); }
function localModelDirs() {
  return voiceModelDirs({ root: __dirname, modelsDir: localModelsDir(), resourcesPath: process.resourcesPath, env: process.env });
}
function checkLocalModels(provider = 'qwen3mlx') {
  const check = checkVoiceModels({ provider, modelsDirs: localModelDirs() });
  return { dir: check.dir || localModelsDir(), provider: check.provider, ok: check.ok, missing: check.missing };
}
function modelMissingMessage(mc) {
  const miss = mc && mc.missing && mc.missing.length ? `，缺少：${mc.missing.join('、')}` : '';
  if (process.platform === 'win32') {
    return `未找到本地语音模型（${mc.dir}）${miss}。Windows 第一版可把 SenseVoice ONNX 模型放到 ${localModelsDir()}（需包含 sensevoice/model.int8.onnx 与 sensevoice/tokens.txt），或改用云端 DeepSeek ASR`;
  }
  return `未找到本地语音模型（${mc.dir}）${miss}。请下载独立模型包 ${MODEL_PKG_NAME} 并解压到 ${localModelExtractDir()}/（解压后应得到 models/Qwen3-ASR-0.6B-bf16 与 models/silero_vad.onnx）`;
}

function ensureDock() {
  try { if (app.dock) app.dock.show(); } catch (_) {}
}

function cfgPath() { return path.join(app.getPath('userData'), 'config.json'); }
function loadCfg() {
  const p = cfgPath();
  if (!fs.existsSync(p)) {
    for (const name of ['dsdivex-mac', 'Electron']) {
      const legacy = path.join(app.getPath('appData'), name, 'config.json');
      try {
        if (fs.existsSync(legacy)) {
          fs.mkdirSync(path.dirname(p), { recursive: true });
          fs.copyFileSync(legacy, p);
          if (process.platform !== 'win32') { try { fs.chmodSync(p, 0o600); } catch (_) {} }
          break;
        }
      } catch (_) {}
    }
  }
  let changed = false;
  const winAsrOpts = { platform: process.platform, root: __dirname, modelsDir: localModelsDir(), resourcesPath: process.resourcesPath };
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const rawObj = raw && typeof raw === 'object' ? raw : {};
    cfg = Object.assign({}, DEFAULT_CFG, rawObj);
    if (process.platform === 'win32') {
      const voiceMig = migrateWindowsVoiceOptIn(cfg, rawObj, process.platform);
      if (voiceMig.changed) changed = true;
    }
    // migrate old defaults: 25 -> 50 steps, 48 -> >=192 output tokens, 6 -> 24 history window
    if (Number(cfg.maxSteps) === 25) { cfg.maxSteps = 50; changed = true; }
    if (Number(cfg.maxTokens) < 160) { cfg.maxTokens = 192; changed = true; }
    if (Number(cfg.historyLimit) === 6) { cfg.historyLimit = 24; changed = true; }
    // 截图延迟：推荐 100ms，可在高级选项调整（0–1000ms）；仅修正缺失/越界值
    if (cfg.settleMs == null || !Number.isFinite(Number(cfg.settleMs)) || Number(cfg.settleMs) < 0 || Number(cfg.settleMs) > 1000) { cfg.settleMs = 100; changed = true; }
    // 旧默认值迁移 300ms → 200ms → 100ms（只迁移一次；用户之后手动改过就不再动）
    if ((Number(cfg.settleMs) === 300 || Number(cfg.settleMs) === 200) && !cfg.settleMsUserSet) { cfg.settleMs = 100; changed = true; }
    // built-in task page removed
    if ('useTaskPage' in cfg) { delete cfg.useTaskPage; changed = true; }
    if (String(cfg.taskPrompt || '').includes('仓库分拣终端')) { cfg.taskPrompt = ''; changed = true; }
    if (process.platform === 'win32') {
      if (!Object.prototype.hasOwnProperty.call(rawObj, 'asrProvider')) {
        cfg.asrProvider = defaultAsrProvider(winAsrOpts);
        changed = true;
      } else {
        const mig = migrateWindowsAsrProvider(cfg, winAsrOpts);
        if (mig && mig.changed) {
          cfg.asrProvider = mig.provider;
          cfg.asrProviderMigratedWin = true;
          changed = true;
          asrMigrationWarning = mig.warning;
          console.warn('[voice] ' + mig.warning);
        }
      }
    }
    const normProvider = normAsrProvider(cfg.asrProvider);
    if (cfg.asrProvider !== normProvider) { cfg.asrProvider = normProvider; changed = true; }
    const normGate = normalizeGate(cfg.voiceGate);
    if (cfg.voiceGate !== normGate) { cfg.voiceGate = normGate; changed = true; }
    if (!String(cfg.voiceWakeWords == null ? '' : cfg.voiceWakeWords).trim()) { cfg.voiceWakeWords = DEFAULT_CFG.voiceWakeWords; changed = true; }
  } catch (_) {
    cfg = Object.assign({}, DEFAULT_CFG);
    if (process.platform === 'win32') { cfg.asrProvider = defaultAsrProvider(winAsrOpts); cfg.voiceEnabled = false; cfg.voiceOptInMigratedWin = true; changed = true; }
  }
  if (changed) {
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch (_) {}
    try { fs.writeFileSync(p, JSON.stringify(cfg, null, 2)); } catch (_) {}
    if (process.platform !== 'win32') { try { fs.chmodSync(p, 0o600); } catch (_) {} }
  }
}
function saveCfg(patch) {
  const prevAsr = asrSnapshot();
  const wasVoiceEnabled = voiceEnabledNow(cfg);
  const allowed = Object.keys(DEFAULT_CFG);
  const next = Object.assign({}, cfg);
  for (const k of allowed) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, k)) next[k] = patch[k];
  }
  for (const k of ['maxSteps', 'historyLimit', 'settleMs', 'maxTokens', 'planMaxTokens']) {
    const n = Number(next[k]);
    next[k] = Number.isFinite(n) ? Math.round(n) : DEFAULT_CFG[k];
  }
  next.settleMs = Math.max(0, Math.min(1000, Math.round(Number(next.settleMs))));
  // 用户在设置里保存过截图延迟 → 之后不再被默认值迁移覆盖
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'settleMs')) next.settleMsUserSet = true;
  const t = Number(next.temperature);
  next.temperature = Number.isFinite(t) ? t : 0;
  next.mock = !!next.mock;
  next.voiceEnabled = process.platform === 'win32' ? next.voiceEnabled === true : next.voiceEnabled !== false;
  next.voiceOptInMigratedWin = process.platform === 'win32' ? true : !!next.voiceOptInMigratedWin;
  next.hotkeyBar = String(next.hotkeyBar == null ? '' : next.hotkeyBar).trim().slice(0, 80) || DEFAULT_CFG.hotkeyBar;
  next.hotkeyStop = String(next.hotkeyStop == null ? '' : next.hotkeyStop).trim().slice(0, 80) || DEFAULT_CFG.hotkeyStop;
  next.hotkeyVoice = String(next.hotkeyVoice == null ? '' : next.hotkeyVoice).trim().slice(0, 80) || DEFAULT_CFG.hotkeyVoice;
  next.hotkeyVoiceArm = String(next.hotkeyVoiceArm == null ? '' : next.hotkeyVoiceArm).trim().slice(0, 80) || DEFAULT_CFG.hotkeyVoiceArm;
  next.voiceGate = normalizeGate(next.voiceGate);
  next.voiceWakeWords = String(next.voiceWakeWords == null ? '' : next.voiceWakeWords).trim().slice(0, 300) || DEFAULT_CFG.voiceWakeWords;
  const cp = Number(next.controlPort);
  next.controlPort = Number.isFinite(cp) && cp >= 0 && cp <= 65535 ? Math.round(cp) : 0;
  next.permsOnboarded = !!next.permsOnboarded;
  next.indicatorVisible = next.indicatorVisible !== false;
  next.taskPrompt = String(next.taskPrompt == null ? '' : next.taskPrompt).slice(0, 500);
  next.asrProvider = normAsrProvider(next.asrProvider);
  next.asrProviderMigratedWin = !!next.asrProviderMigratedWin;
  next.asrBaseUrl = String(next.asrBaseUrl == null ? '' : next.asrBaseUrl).trim().slice(0, 300);
  next.asrApiKey = String(next.asrApiKey == null ? '' : next.asrApiKey).trim().slice(0, 200);
  next.hotwordsEnabled = next.hotwordsEnabled !== false;
  next.hotwordsIncludeApps = next.hotwordsIncludeApps !== false;
  next.hotwordsExtra = String(next.hotwordsExtra == null ? '' : next.hotwordsExtra).slice(0, 2000);
  cfg = next;
  try {
    fs.mkdirSync(path.dirname(cfgPath()), { recursive: true });
    fs.writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2));
  } catch (e) { console.error('save config failed', e); }
  if (agent) agent.updateConfig(cfg);
  broadcast('config', publicCfg());
  broadcastVoice();
  // ASR 引擎 / Key / URL 变化：自动重启语音进程使配置生效；Windows 默认关闭语音，显式启用时再启动
  const voiceOn = voiceEnabledNow(cfg);
  if (voiceOn) voiceHotkeyMuted = false;
  if (asrSnapshot() !== prevAsr && voice && voiceOn) {
    if (voiceRestartTimer) clearTimeout(voiceRestartTimer);
    try { voice.stop(); } catch (_) {}
    voiceRestartTimer = setTimeout(() => { voiceRestartTimer = null; startVoice(0); }, 1000);
    console.log('[voice] 配置变化，已重启语音监听');
  } else if (voice && voiceOn && !wasVoiceEnabled) {
    if (voiceRestartTimer) clearTimeout(voiceRestartTimer);
    try { voice.stop(); } catch (_) {}
    voiceRestartTimer = setTimeout(() => { voiceRestartTimer = null; startVoice(0); }, 300);
    console.log('[voice] 已启用语音，启动监听');
  } else if (voice && !voiceOn && wasVoiceEnabled) {
    if (voiceRestartTimer) { clearTimeout(voiceRestartTimer); voiceRestartTimer = null; }
    try { voice.stop(); } catch (_) {}
    lastVoiceState = { state: 'off', message: '语音已关闭' };
    broadcastVoice();
    console.log('[voice] 已关闭语音监听');
  }
  return publicCfg();
}
function publicCfg() { return Object.assign({}, cfg); }

// 当前生效的 ASR 配置（云端默认沿用主 API Key / Base URL；可单独覆盖）
function asrSnapshot() {
  const provider = normAsrProvider(cfg.asrProvider);
  const baseUrl = String(cfg.asrBaseUrl || '').trim() || String(cfg.baseUrl || '').trim() || 'https://api.deepseek.com';
  const apiKey = String(cfg.asrApiKey || '').trim() || String(cfg.apiKey || '').trim();
  return JSON.stringify({
    provider, baseUrl, apiKey,
    hotwordsEnabled: cfg.hotwordsEnabled !== false,
    hotwordsIncludeApps: cfg.hotwordsIncludeApps !== false,
    hotwordsExtra: String(cfg.hotwordsExtra || ''),
  });
}
let voiceRestartTimer = null;
let voiceStartSeq = 0;
let voiceHotkeyMuted = false;

// 组装热词上下文：本机 App 名称（helper sysinfo）+ 内置开发者/系统词 + 用户附加，上限 180
async function collectHotwords(c, opts = {}) {
  let names = [];
  if (c.hotwordsEnabled !== false && c.hotwordsIncludeApps !== false && helper) {
    try {
      // 每次启动语音（含 App 启动）都重新向 helper 扫描一次已安装 App 列表，自动并入热词
      const info = await helper.sysinfo();
      names = ((info && info.installed) || []).map((a) => a && a.name).filter(Boolean);
      if (opts.log) console.log(`[hotwords] 启动自动检测本机 App 列表：${names.length} 个，已加入热词`);
    } catch (e) {
      if (opts.log) console.log('[hotwords] 启动自动检测 App 列表失败：' + (e && e.message || e));
    }
  }
  return buildHotwords({
    installedNames: names,
    extra: c.hotwordsExtra,
    enabled: c.hotwordsEnabled !== false,
    includeApps: c.hotwordsIncludeApps !== false,
    limit: HOTWORD_LIMIT,
    platform: process.platform,
  });
}

async function startVoice(muteMs) {
  if (!voice || voiceHotkeyMuted || !voiceEnabledNow(cfg)) return;
  const seq = ++voiceStartSeq;
  let asr;
  try { asr = JSON.parse(asrSnapshot()); } catch (_) { asr = { provider: 'qwen3mlx', baseUrl: 'https://api.deepseek.com', apiKey: '' }; }
  const unsupported = unsupportedAsrProviderMessage(asr.provider, process.platform);
  if (unsupported) {
    console.log('[voice] ' + unsupported);
    try { if (agent) agent.log(unsupported, 'error'); } catch (_) {}
    lastVoiceState = { state: 'error', message: unsupported };
    broadcastVoice();
    return;
  }
  if (asr.provider === 'qwen3mlx' || asr.provider === 'sensevoice') {
    const mc = checkLocalModels(asr.provider);
    if (!mc.ok) {
      const msg = modelMissingMessage(mc);
      console.log('[models] ' + msg);
      try { if (agent) agent.log(msg, 'warn'); } catch (_) {}
      const summary = process.platform === 'win32' ? '未找到本地语音模型，请检查 ' + mc.dir : '未找到语音模型包，请解压到 ' + mc.dir;
      lastVoiceState = { state: 'error', message: summary };
      broadcastVoice();
      return;
    }
    if (asr.provider === 'qwen3mlx') {
      const hw = await collectHotwords(cfg, { log: true });
      if (seq !== voiceStartSeq) return;
      asr.hotwords = hw.context;
      asr.hotwordCount = hw.terms.length;
      console.log(`[voice] 热词 ${hw.terms.length}/${hw.limit}（App ${hw.counts.apps} / 内置 ${hw.counts.dev + hw.counts.sys} / 附加 ${hw.counts.extra}）${hw.truncated ? `，超出上限已截断 ${hw.truncated} 条` : ''}`);
    }
  }
  if (voice.running) return;
  try { voice.start({ muteMs: Math.max(0, Math.round(Number(muteMs) || 0)), asr }); }
  catch (e) { console.error('voice start failed', e); }
}

function broadcast(channel, payload) {
  for (const w of [settingsWin, indicatorWin, operatorWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function voicePublicState(overrides) {
  const st = Object.assign({}, lastVoiceState || {}, overrides || {});
  const state = String(st.state || '');
  return Object.assign(st, {
    running: !!(voice && voice.running && state !== 'off' && state !== 'error'),
    gate: normalizeGate(cfg.voiceGate),
    armed: voiceArmedUntil > Date.now(),
    armRemainingMs: Math.max(0, voiceArmedUntil - Date.now()),
  });
}

function broadcastVoice(overrides) {
  broadcast('voice', voicePublicState(overrides));
  refreshTray();
}

function setVoiceState(next) {
  lastVoiceState = Object.assign({}, next || {});
  broadcastVoice();
}

function operatorStatus() {
  const s = operator ? operator.status() : { ok: false, active: false, running: false, state: 'idle', message: '未就绪', step: 0, maxSteps: 0 };
  return Object.assign({}, s, { warnings: hotkeyWarnings.slice() });
}

function createOperatorWindow() {
  if (operatorWin && !operatorWin.isDestroyed()) return operatorWin;
  let b = { x: 0, y: 0, width: 1280, height: 800 };
  try { b = screen.getPrimaryDisplay().workArea; } catch (_) {}
  const W = 460, H = 300;
  operatorWin = new BrowserWindow({
    width: W, height: H, x: Math.round(b.x + (b.width - W) / 2), y: Math.round(b.y + 60),
    title: 'DSDiveX · 操作栏', frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: false, show: false,
    backgroundColor: '#0a1020',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  try { operatorWin.setAlwaysOnTop(true, 'floating'); } catch (_) { try { operatorWin.setAlwaysOnTop(true); } catch (_) {} }
  operatorWin.loadFile(path.join(__dirname, 'src', 'operator.html'));
  operatorWin.on('close', (e) => { if (!isQuitting) { e.preventDefault(); operatorWin.hide(); } });
  operatorWin.on('closed', () => { operatorWin = null; });
  return operatorWin;
}

function showOperatorWindow() {
  const w = createOperatorWindow();
  try { w.show(); w.focus(); } catch (_) {}
  try { w.webContents.send('operator-status', operatorStatus()); } catch (_) {}
}

function hideOperatorWindow() {
  if (operatorWin && !operatorWin.isDestroyed()) { try { operatorWin.hide(); } catch (_) {} }
}

function toggleOperatorWindow() {
  if (!operatorWin || operatorWin.isDestroyed() || !operatorWin.isVisible()) showOperatorWindow();
  else hideOperatorWindow();
}

function stopVoiceByHotkey(label) {
  if (!voice) return { ok: false, error: 'voice not ready' };
  if (voiceRestartTimer) { clearTimeout(voiceRestartTimer); voiceRestartTimer = null; }
  voiceArmedUntil = 0;
  voiceHotkeyMuted = true;
  try { voice.stop(); } catch (_) {}
  lastVoiceState = { state: 'off', message: '语音监听已关闭（' + (label || '热键') + '）' };
  broadcastVoice();
  console.log('[voice] 已通过热键关闭语音监听');
  try { if (agent && agent.log) agent.log('语音监听已关闭（' + (label || '热键') + '）', 'warn'); } catch (_) {}
  return { ok: true, running: false };
}

function startVoiceByHotkey() {
  if (!voice) return { ok: false, error: 'voice not ready' };
  if (process.env.DSD_NO_VOICE) {
    const msg = '语音监听被 DSD_NO_VOICE 禁用，无法用热键开启';
    console.log('[voice] ' + msg);
    try { if (agent && agent.log) agent.log(msg, 'warn'); } catch (_) {}
    return { ok: false, error: msg };
  }
  if (voiceRestartTimer) { clearTimeout(voiceRestartTimer); voiceRestartTimer = null; }
  voiceHotkeyMuted = false;
  if (!voiceEnabledNow(cfg)) { saveCfg({ voiceEnabled: true }); return { ok: true, starting: true }; }
  startVoice(0);
  return { ok: true, starting: true };
}

function toggleVoiceByHotkey() {
  if (!voice) return { ok: false, error: 'voice not ready' };
  if (voice.running) return stopVoiceByHotkey('热键');
  return startVoiceByHotkey();
}

function armNextVoice() {
  if (!voice) return { ok: false, error: 'voice not ready' };
  if (!voice.running) {
    const started = startVoiceByHotkey();
    if (!started.ok) return started;
  }
  voiceArmedUntil = Date.now() + VOICE_ARM_MS;
  lastVoiceState = Object.assign({}, lastVoiceState, { state: 'listening', message: '已武装：请说话（15 秒内有效）', ignored: false });
  broadcastVoice();
  console.log('[voice] 已武装下一次语音（15 秒内有效）');
  try { if (agent && agent.log) agent.log('语音门控：已武装下一次语音（15 秒内有效）', 'info'); } catch (_) {}
  return { ok: true, armed: true, ms: VOICE_ARM_MS };
}

function registerGlobalHotkeys() {
  hotkeyWarnings = [];
  if (!globalShortcut || typeof globalShortcut.register !== 'function') return hotkeyWarnings;
  const defs = [
    { key: 'hotkeyBar', label: '打开操作栏', fallback: DEFAULT_CFG.hotkeyBar, handler: () => showOperatorWindow() },
    { key: 'hotkeyStop', label: '停止当前运行', fallback: DEFAULT_CFG.hotkeyStop, handler: () => { if (operator) operator.stop('hotkey'); else if (agent) agent.stop(); } },
    { key: 'hotkeyVoice', label: '开启/关闭语音监听', fallback: DEFAULT_CFG.hotkeyVoice, handler: () => toggleVoiceByHotkey() },
    { key: 'hotkeyVoiceArm', label: '武装下一次语音', fallback: DEFAULT_CFG.hotkeyVoiceArm, handler: () => armNextVoice() },
  ];
  for (const d of defs) {
    const accel = String(cfg[d.key] || '').trim() || d.fallback;
    try {
      const ok = globalShortcut.register(accel, d.handler);
      if (!ok) {
        const msg = `热键注册失败：${accel}（${d.label}）可能已被其他程序占用`;
        hotkeyWarnings.push(msg);
        console.warn('[hotkey] ' + msg);
        try { if (agent && agent.log) agent.log(msg, 'warn'); } catch (_) {}
      } else console.log(`[hotkey] ${d.label}: ${accel}`);
    } catch (e) {
      const msg = `热键注册失败：${accel}（${d.label}）：${(e && e.message) || e}`;
      hotkeyWarnings.push(msg);
      console.warn('[hotkey] ' + msg);
      try { if (agent && agent.log) agent.log(msg, 'warn'); } catch (_) {}
    }
  }
  return hotkeyWarnings;
}

function openSettingsWindow() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    let crashed = false;
    try { crashed = !!(settingsWin.webContents && settingsWin.webContents.isCrashed && settingsWin.webContents.isCrashed()); } catch (_) {}
    if (!crashed) { try { settingsWin.show(); settingsWin.focus(); } catch (_) {} return; }
    try { settingsWin.destroy(); } catch (_) {}
    settingsWin = null;
  }
  const w = new BrowserWindow({
    width: 990, height: 860, minWidth: 780, minHeight: 600,
    title: 'DSDiveX · 设置', show: false,
    backgroundColor: '#0a1020',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  settingsWin = w;
  let revealed = false;
  const reveal = () => {
    if (revealed || settingsWin !== w || w.isDestroyed()) return;
    revealed = true;
    try { w.show(); w.focus(); } catch (_) {}
  };
  w.once('ready-to-show', reveal);
  w.webContents.once('did-finish-load', reveal);
  const revealTimer = setTimeout(reveal, 1500);
  if (revealTimer && typeof revealTimer.unref === 'function') revealTimer.unref();
  w.webContents.on('render-process-gone', (_e, details) => {
    console.error('[settings] renderer gone', details && details.reason);
    try { if (!w.isDestroyed()) w.destroy(); } catch (_) {}
    if (settingsWin === w) settingsWin = null;
  });
  w.on('unresponsive', () => { console.error('[settings] renderer unresponsive, reloading'); try { w.webContents.reload(); } catch (_) {} });
  w.loadFile(path.join(__dirname, 'src', 'settings.html'));
  w.on('closed', () => { if (settingsWin === w) settingsWin = null; });
}

function applyIndicatorVisibility(visible) {
  indicatorVisible = visible !== false;
  if (indicatorWin && !indicatorWin.isDestroyed()) {
    try {
      if (indicatorVisible) indicatorWin.showInactive();
      else indicatorWin.hide();
    } catch (_) {}
  }
  refreshTray();
  broadcast('indicator-visible', indicatorVisible);
  return indicatorVisible;
}

function setIndicatorVisible(visible) {
  const v = applyIndicatorVisibility(visible);
  if (cfg.indicatorVisible !== v) {
    try { saveCfg({ indicatorVisible: v }); } catch (_) {}
  }
  return v;
}

function toggleIndicatorWindow() { return setIndicatorVisible(!indicatorVisible); }

function createIndicatorWindow() {
  const b = screen.getPrimaryDisplay().bounds;
  const x = Math.round(b.x + (b.width - IND) / 2);
  const y = Math.round(b.y + 8);
  indicatorWin = new BrowserWindow({
    width: IND, height: IND, x, y,
    title: 'DSDiveX 运行指示', show: false,
    frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, focusable: false, acceptFirstMouse: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  indicatorWin.setIgnoreMouseEvents(true);
  if (process.platform === 'win32') { try { indicatorWin.setContentProtection(true); } catch (_) {} }
  try { indicatorWin.setAlwaysOnTop(true, 'screen-saver'); } catch (_) { try { indicatorWin.setAlwaysOnTop(true); } catch (_) {} }
  try { indicatorWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (_) {}
  indicatorWin.once('ready-to-show', () => { if (indicatorVisible) applyIndicatorVisibility(true); });
  indicatorWin.loadFile(path.join(__dirname, 'src', 'indicator.html'));
  indicatorWin.on('closed', () => { indicatorWin = null; });
}

function trayIconCandidates(platform) {
  const dir = path.join(__dirname, 'build');
  const names = platform === 'win32'
    ? ['DSDiveX.ico', 'icon.ico', 'DSDiveX.png', 'icon.png', 'DSDiveX.icns', 'icon.icns']
    : ['DSDiveX.icns', 'icon.icns', 'DSDiveX.png', 'icon.png'];
  return names.map((n) => path.join(dir, n));
}

function buildTrayMenu() {
  const voiceOn = !!(voice && voice.running);
  const gate = normalizeGate(cfg.voiceGate);
  const gateLabel = gate === 'open' ? '开放' : '唤醒词';
  return Menu.buildFromTemplate([
    { label: '打开操作栏…', click: () => showOperatorWindow() },
    { label: indicatorVisible ? '隐藏顶部指示窗' : '显示顶部指示窗', click: () => toggleIndicatorWindow() },
    { label: '停止当前运行', click: () => { if (operator) operator.stop('tray'); else if (agent) agent.stop(); } },
    { type: 'separator' },
    { label: (voiceOn ? '麦克风：开' : '麦克风：关') + ' · 点击' + (voiceOn ? '关闭' : '开启') + '语音监听', click: () => toggleVoiceByHotkey() },
    { label: '武装下一次语音（门控：' + gateLabel + '）', click: () => armNextVoice() },
    { type: 'separator' },
    { label: '打开设置…', click: () => openSettingsWindow() },
    { label: '权限检查…', click: () => openPermissionsWindow(true) },
    { type: 'separator' },
    { label: '退出 DSDiveX', click: () => app.quit() },
  ]);
}

function refreshTray() {
  if (!tray || (typeof tray.isDestroyed === 'function' && tray.isDestroyed())) return;
  try {
    const voiceOn = !!(voice && voice.running);
    const gate = normalizeGate(cfg.voiceGate);
    trayMenu = buildTrayMenu();
    tray.setToolTip('DSDiveX · 操作员就绪 · 麦克风' + (voiceOn ? '开' : '关') + ' · 门控：' + (gate === 'open' ? '开放' : '唤醒词'));
  } catch (_) {}
}

function createTray() {
  try {
    let img = nativeImage.createEmpty();
    for (const p of trayIconCandidates(process.platform)) {
      try {
        if (!fs.existsSync(p)) continue;
        const i = nativeImage.createFromPath(p);
        if (i && !i.isEmpty()) { img = i.resize({ width: 18, height: 18 }); break; }
      } catch (_) {}
    }
    tray = new Tray(img);
    const iconMissing = !img || img.isEmpty();
    if (iconMissing) { try { tray.setTitle('D'); } catch (_) {} }
    tray.setToolTip(iconMissing ? 'DSDiveX（无图标文件）' : 'DSDiveX · 操作员就绪');
    refreshTray();
    try { tray.on('click', () => showOperatorWindow()); } catch (_) {}
    try {
      tray.on('right-click', () => {
        try { tray.popUpContextMenu(trayMenu || buildTrayMenu()); }
        catch (e) { console.error('tray menu failed', e); }
      });
    } catch (_) {}
  } catch (e) { console.error('tray create failed', e); }
}

function openPermissionsWindow(force) {
  if (permWin && !permWin.isDestroyed()) { try { permWin.show(); permWin.focus(); } catch (_) {} return; }
  permWin = new BrowserWindow({
    width: 600, height: 500, resizable: false, minimizable: false, maximizable: false,
    title: 'DSDiveX · 权限检查',
    backgroundColor: '#0a1020',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  permWin.loadFile(path.join(__dirname, 'src', 'permissions.html'));
  permWin.on('closed', () => { permWin = null; });
  if (force) console.log('[perms] manual open');
}

async function getAllPerms() {
  const platform = platformId(process.platform);
  const win = platform === 'windows';
  const screenStatus = mediaAccessStatus('screen');
  const micStatus = mediaAccessStatus('microphone');
  let ax = false, sr = false, listen = false, elevated = false, micHelper = null, helperOk = false;
  try {
    const t = await helper.perms();
    if (t && typeof t === 'object') {
      helperOk = true;
      ax = !!t.ax; sr = !!t.screen; listen = !!t.listen;
      if (t.mic != null) micHelper = !!t.mic;
      elevated = !!t.elevated;
    }
  } catch (_) {}
  if (win) {
    const mic = micHelper != null ? micHelper : (micStatus === 'granted');
    return {
      platform, screen: null, ax: null, listen: null,
      notApplicable: { screen: true, ax: true, listen: true },
      mic, elevated, all: mic,
      raw: { screenStatus, micStatus, sr, ax, listen, mic: micHelper, elevated, helperOk },
    };
  }
  const screen = screenStatus === 'granted' || sr;
  const mic = micStatus === 'granted';
  return {
    platform, screen, ax, listen, mic,
    notApplicable: { screen: false, ax: false, listen: false },
    elevated: false, all: screen && ax && listen && mic,
    raw: { screenStatus, micStatus, sr, ax, listen, helperOk },
  };
}

async function requestPerm(which) {
  try {
    if (which === 'mic' || which === 'all') await askMediaAccess('microphone');
    if (which !== 'mic' && process.platform === 'darwin') { try { await helper.requestPerms(); } catch (_) {} }
    if (process.platform === 'darwin') {
      if (which === 'screen') shell.openExternal(privacyPaneUrl('screen'));
      if (which === 'ax') shell.openExternal(privacyPaneUrl('ax'));
      if (which === 'listen') shell.openExternal(privacyPaneUrl('listen'));
      if (which === 'all') shell.openExternal(privacyPaneUrl('screen'));
    } else {
      shell.openExternal(privacyPaneUrl(which));
    }
  } catch (e) { console.error('[perms] request failed', e); }
  return getAllPerms();
}

// First launch: request ALL permissions once (screen / accessibility / input monitoring / microphone);
// if anything is still missing show the guided permissions window.
async function onboardPermissions() {
  if (!cfg.permsOnboarded) {
    try { await helper.requestPerms(); } catch (_) {}
    await askMediaAccess('microphone');
  }
  const p = await getAllPerms();
  console.log('[perms] status', JSON.stringify(p.raw), 'all=', p.all, 'onboarded=', cfg.permsOnboarded);
  if (p.all) {
    if (!cfg.permsOnboarded) saveCfg({ permsOnboarded: true });
  } else {
    openPermissionsWindow();
  }
  if (process.env.DSD_SHOW_PERMS) openPermissionsWindow(true);
}

function setupIpc() {
  ipcMain.handle('cfg:get', () => publicCfg());
  ipcMain.handle('cfg:save', (_e, patch) => saveCfg(patch));
  // 顶部指示窗按内容自适应高度（宽度固定 180，顶部位置不变；最小 180 正方形，最高 700）
  ipcMain.on('indicator:resize', (_e, h) => {
    if (!indicatorWin || indicatorWin.isDestroyed()) return;
    const n = Math.round(Number(h));
    if (!Number.isFinite(n)) return;
    const nh = Math.max(180, Math.min(700, n));
    try {
      const b = indicatorWin.getBounds();
      if (b.height !== nh) indicatorWin.setBounds({ x: b.x, y: b.y, width: IND, height: nh });
    } catch (_) {}
  });
  ipcMain.handle('hotwords:preview', async (_e, patch) => {
    const c = Object.assign({}, cfg);
    if (patch) for (const k of ['hotwordsEnabled', 'hotwordsIncludeApps', 'hotwordsExtra']) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) c[k] = patch[k];
    }
    try {
      const hw = await collectHotwords(c);
      return { ok: true, enabled: hw.enabled, limit: hw.limit, count: hw.terms.length, counts: hw.counts, truncated: hw.truncated, terms: hw.terms, contextChars: hw.context.length };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('runtime:get', () => {
    const modelProvider = process.platform === 'win32' ? 'sensevoice' : 'qwen3mlx';
    const mc = checkLocalModels(modelProvider);
    const prof = profile(process.platform);
    return {
      status: agent ? agent.statusObj : { state: 'idle', message: '待机' },
      running: agent ? agent.running : false,
      interjections: agent ? agent.interjections.slice() : [],
      operator: operatorStatus(),
      warnings: hotkeyWarnings.slice(),
      control: controlBridge ? { url: controlBridge.url, host: controlBridge.host, port: controlBridge.port, discoveryPath: controlBridge.discoveryPath } : null,
      voice: voicePublicState(),
      modelsDir: mc.dir,
      modelsOk: mc.ok,
      modelsProvider: modelProvider,
      modelPackage: MODEL_PKG_NAME,
      asrProvider: normAsrProvider(cfg.asrProvider),
      platform: {
        id: platformId(process.platform),
        name: prof.name,
        helperName: prof.helperName,
        helperBuildHint: helperBuildHint(process.platform),
        electron: process.versions.electron || '',
        node: process.versions.node || '',
      },
    };
  });
  ipcMain.handle('interject', (_e, text) => {
    if (!operator) return { ok: false, count: 0, error: 'not ready' };
    const r = operator.interject(text, 'ui');
    return r.ok ? r : { ok: false, count: 0, error: r.error, code: r.code };
  });
  ipcMain.handle('run:start', async () => {
    if (!operator || !agent) return { ok: false, error: 'not ready' };
    agent.updateConfig(cfg);
    const r = operator.start({ source: 'ui' });
    if (!r.ok) return { ok: false, error: r.code === 'busy' ? '正在运行中' : r.error, code: r.code };
    return { ok: true, started: true, runId: r.runId };
  });
  ipcMain.handle('run:stop', () => {
    if (operator) return operator.stop('ui');
    if (agent) agent.stop();
    return { ok: true };
  });
  ipcMain.handle('operator:status', () => operatorStatus());
  ipcMain.handle('settings:open', () => { openSettingsWindow(); return { ok: true }; });
  ipcMain.handle('indicator:get', () => ({ ok: true, visible: !!indicatorVisible }));
  ipcMain.handle('indicator:toggle', () => ({ ok: true, visible: toggleIndicatorWindow() }));
  ipcMain.handle('operator:start', async (_e, payload) => {
    if (!operator || !agent) return { ok: false, error: 'not ready' };
    agent.updateConfig(cfg);
    const p = payload && typeof payload === 'object' ? payload : { goal: payload };
    const r = operator.start({ goal: p.goal, source: 'operator' });
    if (r.ok && operatorWin && !operatorWin.isDestroyed()) {
      setTimeout(() => { try { operatorWin.blur(); } catch (_) {} }, 0);
    }
    return r;
  });
  ipcMain.handle('operator:interject', (_e, text) => {
    if (!operator) return { ok: false, error: 'not ready' };
    return operator.interject(text, 'operator');
  });
  ipcMain.handle('operator:stop', () => {
    if (!operator) return { ok: false, error: 'not ready' };
    return operator.stop('operator');
  });
  ipcMain.handle('operator:toggle', () => { toggleOperatorWindow(); return { ok: true }; });
  ipcMain.on('operator:hide', () => hideOperatorWindow());
  ipcMain.handle('perm:get', async () => {
    const p = await getAllPerms();
    if (p.platform === 'windows') {
      return {
        platform: p.platform,
        screen: 'not-applicable',
        ax: false,
        capturePreflight: true,
        listen: false,
        mic: p.mic ? 'granted' : 'denied',
        elevated: p.elevated,
        notApplicable: p.notApplicable,
      };
    }
    return {
      platform: p.platform,
      screen: mediaAccessStatus('screen'),
      ax: p.ax,
      capturePreflight: !!(p.raw && p.raw.sr),
      listen: p.listen,
      mic: mediaAccessStatus('microphone'),
      elevated: false,
      notApplicable: p.notApplicable,
    };
  });
  ipcMain.handle('perm:getAll', async () => getAllPerms());
  ipcMain.handle('perm:request', async (_e, which) => requestPerm(which));
  ipcMain.handle('perm:closeWin', () => { if (permWin && !permWin.isDestroyed()) permWin.close(); });
  ipcMain.handle('perm:open', (_e, which) => shell.openExternal(privacyPaneUrl(which)));
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  loadCfg();
  indicatorVisible = cfg.indicatorVisible !== false;
  // 软件启动前检测指定位置的独立模型包（userData/models）；语音关闭时不检查模型
  const providerStart = normAsrProvider(cfg.asrProvider);
  if (!voiceEnabledNow(cfg)) {
    lastVoiceState = { state: 'off', message: '语音默认关闭（可在设置中启用）' };
  } else if (providerStart === 'qwen3mlx' || providerStart === 'sensevoice') {
    const mcStart = checkLocalModels(providerStart);
    if (mcStart.ok) {
      console.log(`[models] 启动前检测：已在 ${mcStart.dir} 找到本地语音模型（${providerStart}）`);
    } else {
      console.log('[models] 启动前检测：' + modelMissingMessage(mcStart));
      const summary = process.platform === 'win32' ? '未找到本地语音模型，请检查 ' + mcStart.dir : '未找到语音模型包，请解压到 ' + mcStart.dir;
      lastVoiceState = { state: 'error', message: summary };
    }
  }
  const excludeOwners = ['Electron', 'dsdivex-mac', 'DSDiveX'];

  helper = new NativeHelper({ platform: process.platform });
  try { helper.start(); } catch (e) {
    console.error('[helper] ' + e.message);
    try { dialog.showErrorBox('DSDiveX native helper missing', e.message); } catch (_) {}
  }
  helper.onEvent((ev) => {
    if (ev && ev.event === 'double_esc') {
      if (agent && agent.running) {
        agent.log('检测到双击 Esc，强制终止运行', 'warn');
        if (operator) operator.stop('double-esc');
        else agent.stop();
      }
    } else if (ev && ev.event === 'esc_tap_unavailable') {
      console.error('[main] global Esc tap unavailable (Accessibility permission?)');
    }
  });

  agent = new Agent({
    cfg, helper, logDir: path.join(app.getPath('userData'), 'runs'),
    excludePid: process.pid, excludeOwners,
  });
  operator = new OperatorControl({ getAgent: () => agent, getVoice: () => voicePublicState() });
  if (asrMigrationWarning) { try { agent.log(asrMigrationWarning, 'warn'); asrMigrationWarning = ''; } catch (_) {} }

  annotation = new AnnotationWindow({ log: (m) => console.log('[annotation]', m) });

  // 全屏彩虹光边：只在 Agent 运行期间显示；空闲时不建窗口，避免常驻透明动画拖慢游戏帧率。
  glow = new GlowWindow({ log: (m) => console.log('[glow]', m), onWindowsChanged: ensureDock });
  const syncGlowForStatus = (s) => {
    if (!glow) return;
    const state = String((s && s.state) || '').toLowerCase();
    const active = state === 'planning' || state === 'running' || state === 'resetting';
    if (active) { try { glow.show(); } catch (_) {} }
    else { try { glow.hide(); } catch (_) {} }
  };

  agent.on('status', (s) => { broadcast('status', s); syncGlowForStatus(s); });
  operator.on('status', () => broadcast('operator-status', operatorStatus()));
  agent.on('log', (l) => broadcast('log', l));
  agent.on('interjection', (i) => broadcast('interjection', i));
  agent.on('step', (d) => broadcast('step', d));
  agent.on('plan', (d) => broadcast('plan', d));
  agent.on('annotate', (a) => { if (annotation) annotation.add(a); });
  agent.on('hud', (t) => { if (annotation) annotation.hud(t); });
  agent.on('runStart', () => { if (annotation) annotation.clear(); });

  // Voice input: continuous listening at startup; final transcript == user input (goal/interjection)
  voice = new VoiceService({
    modelsDir: localModelsDir(),
    log: (m, level) => { try { if (agent) agent.log(m, level); else console.log(m); } catch (_) {} },
    onState: (s) => { lastVoiceState = Object.assign({}, lastVoiceState, s || {}); broadcastVoice(); },
    onFinal: (text, meta) => {
      const t = String(text || '').trim();
      if (!t || !agent) return;
      const armed = voiceArmedUntil > Date.now();
      const gate = evaluateVoiceGate({ text: t, gate: cfg.voiceGate, wakeWords: cfg.voiceWakeWords, armed });
      if (!gate.accept) {
        const reasonText = gate.reason === 'wake_only' ? '唤醒词后没有说话' : '未唤醒，已忽略';
        console.log(`[语音] ${reasonText}：${t}`);
        try { agent.log(`[语音] ${reasonText}：${t}`, 'warn'); } catch (_) {}
        lastVoiceState = Object.assign({}, lastVoiceState, { state: 'listening', message: reasonText, lastText: t, ignored: true });
        broadcastVoice();
        return;
      }
      if (gate.reason === 'armed') voiceArmedUntil = 0;
      const finalText = String(gate.text || '').trim();
      if (!finalText) return;
      lastVoiceState = Object.assign({}, lastVoiceState, { state: 'listening', message: '正在监听…', lastText: finalText, ignored: false });
      broadcastVoice();
      if (process.env.DSD_VOICE_DRYRUN) { console.log('[voice] dry-run 识别结果：' + finalText); return; }
      try { agent.log(`[语音] ${finalText}`, 'user'); } catch (_) {}
      if (operator) {
        Promise.resolve(operator.submit(finalText, { source: 'voice', meta })).then((r) => {
          if (!r || r.ok === false) console.error('voice submit failed', r && r.error || 'unknown');
        }).catch((e) => console.error('voice submit failed', e));
      } else {
        Promise.resolve(agent.submitUserInput(finalText, { source: 'voice', meta })).catch((e) => console.error('voice submit failed', e));
      }
    },
  });

  setupIpc();
  createIndicatorWindow();
  createOperatorWindow();
  createTray();
  registerGlobalHotkeys();
  ensureDock();
  try {
    const discoveryPath = path.join(app.getPath('userData'), 'control.json');
    controlBridge = createControlBridge({
      control: operator,
      helper,
      vision: createVisionHandler({ getConfig: () => cfg, resizeImage: resizeVisionImage }),
      discoveryPath,
      port: Number(cfg.controlPort) || 0,
      log: (m) => console.log('[control] ' + m),
    });
    await controlBridge.start();
    console.log('[control] bridge listening on ' + controlBridge.url + ' (discovery: ' + discoveryPath + ')');
  } catch (e) {
    console.error('[control] bridge failed', e);
    try { if (agent) agent.log('控制桥启动失败：' + ((e && e.message) || e), 'error'); } catch (_) {}
  }

  onboardPermissions().catch((e) => console.error('[perms] onboard failed', e));

  if (voiceEnabledNow(cfg)) {
    (async () => {
      try { await askMediaAccess('microphone'); } catch (_) {}
      // 启动音播放期间不监听麦克风：把剩余时长交给语音 worker 延后开流，避免录到启动音自我触发
      const chimeRemain = glow && glow.soundRemainingMs ? glow.soundRemainingMs() : 0;
      const muteMs = chimeRemain > 0 ? Math.ceil(chimeRemain + 250) : 0;
      if (muteMs > 0) console.log(`[voice] 启动音播放中，语音监听延后 ${muteMs}ms`);
      try { startVoice(muteMs); } catch (e) { console.error('voice start failed', e); }
    })();
  }

  console.log('[main] ready. userData =', app.getPath('userData'));

  // dev/automation hooks
  if (process.env.DSD_DIAG) {
    setTimeout(async () => {
      try { console.log('[diag] screen perm:', mediaAccessStatus('screen')); } catch (e) { console.log('[diag] perm err', e.message); }
      for (let i = 0; i < 6; i++) {
        try { const info = await helper.info(process.pid, excludeOwners); console.log('[diag] info:', JSON.stringify(info).slice(0, 700)); } catch (e) { console.log('[diag] info err', e.message); }
        await new Promise((r) => setTimeout(r, 500));
      }
      app.quit();
    }, 1200);
  }
  if (process.env.DSD_AUTOSTART) {
    setTimeout(async () => {
      if (process.env.DSD_AUTOSTART === 'mock') saveCfg({ mock: true });
      if (process.env.DSD_TEST_INTERJECT) {
        setTimeout(() => {
          if (operator) operator.interject('测试插话：先检查一下封签再确认', 'test');
          else agent.addInterjection('测试插话：先检查一下封签再确认');
        }, 700);
      }
      const autoGoal = String(cfg.taskPrompt || '').trim() || DEFAULT_TASK_PROMPT;
      if (operator) {
        const r = operator.start({ goal: autoGoal, source: 'autostart' });
        if (!r.ok) console.error('[autostart] start failed:', r.error);
        else { try { await operator.waitForIdle({ timeoutMs: 10 * 60 * 1000, pollMs: 200 }); } catch (e) { console.error('[autostart] wait failed:', e && e.message || e); } }
      } else {
        await agent.run();
      }
      if (process.env.DSD_EXIT_AFTER) setTimeout(() => app.quit(), 500);
    }, 1800);
  }
}).catch((e) => {
  try { fsErr.appendFileSync(_errLog, 'WHENREADY ' + ((e && e.stack) || e) + '\n'); } catch (_) {}
  console.error('startup failed', e);
});

app.on('second-instance', () => { try { showOperatorWindow(); } catch (_) {} });
app.on('window-all-closed', () => {
  if (!indicatorWin) app.quit();
});
app.on('activate', () => { ensureDock(); showOperatorWindow(); });
app.on('before-quit', () => {
  isQuitting = true;
  try { if (globalShortcut && globalShortcut.unregisterAll) globalShortcut.unregisterAll(); } catch (_) {}
  try { if (controlBridge) controlBridge.close(); } catch (_) {}
  try { if (voice) voice.stop(); } catch (_) {}
  try { if (agent) agent.stop(); } catch (_) {}
  try { if (annotation) annotation.destroy(); } catch (_) {}
  try { if (glow) glow.destroy(true); } catch (_) {}
  try { if (helper) helper.stop(); } catch (_) {}
  try { if (permWin && !permWin.isDestroyed()) permWin.destroy(); } catch (_) {}
  try { if (operatorWin && !operatorWin.isDestroyed()) operatorWin.destroy(); } catch (_) {}
  try { if (tray) tray.destroy(); } catch (_) {}
});
