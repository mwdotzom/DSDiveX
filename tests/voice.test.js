'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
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
} = require('../lib/voice');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function touchFiles(root, rels) {
  for (const rel of rels) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'x');
  }
}

test('voice model manifests cover qwen3mlx, sensevoice and cloud deepseek', () => {
  const qwen = voiceModelManifest('qwen3mlx');
  assert.ok(qwen.includes('Qwen3-ASR-0.6B-bf16/model.safetensors'));
  assert.ok(qwen.includes('silero_vad.onnx'));

  const sv = voiceModelManifest('sensevoice');
  assert.deepStrictEqual(sv, ['sensevoice/model.int8.onnx', 'sensevoice/tokens.txt', 'silero_vad.onnx']);
  assert.deepStrictEqual(VOICE_MODEL_MANIFESTS.sensevoice, sv);

  const cloud = voiceModelManifest('deepseek');
  assert.deepStrictEqual(cloud, ['silero_vad.onnx']);
});

test('checkVoiceModels reports missing files and picks the first complete directory', () => {
  const d1 = tempDir('dsd-models-1-');
  const d2 = tempDir('dsd-models-2-');
  try {
    touchFiles(d1, ['sensevoice/model.int8.onnx']);
    touchFiles(d2, ['sensevoice/model.int8.onnx', 'sensevoice/tokens.txt', 'silero_vad.onnx']);

    const miss = checkVoiceModels({ provider: 'sensevoice', modelsDirs: [d1] });
    assert.strictEqual(miss.ok, false);
    assert.deepStrictEqual(miss.missing, ['sensevoice/tokens.txt', 'silero_vad.onnx']);
    assert.match(voiceModelMissingMessage(miss), /sensevoice\/tokens\.txt/);

    const ok = checkVoiceModels({ provider: 'sensevoice', modelsDirs: [d1, d2] });
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.dir, d2);
    assert.deepStrictEqual(ok.missing, []);
  } finally {
    fs.rmSync(d1, { recursive: true, force: true });
    fs.rmSync(d2, { recursive: true, force: true });
  }
});

test('Windows voice opt-in migrates once to disabled and respects explicit enable/env overrides', () => {
  const legacy = { voiceEnabled: true };
  const mig = migrateWindowsVoiceOptIn(legacy, legacy, 'win32');
  assert.strictEqual(mig.changed, true);
  assert.strictEqual(legacy.voiceEnabled, false);
  assert.strictEqual(legacy.voiceOptInMigratedWin, true);

  const already = { voiceEnabled: true, voiceOptInMigratedWin: true };
  const mig2 = migrateWindowsVoiceOptIn(already, already, 'win32');
  assert.strictEqual(mig2.changed, false);
  assert.strictEqual(already.voiceEnabled, true);

  const mac = { voiceEnabled: true };
  assert.strictEqual(migrateWindowsVoiceOptIn(mac, mac, 'darwin').changed, false);
  assert.strictEqual(mac.voiceEnabled, true);

  assert.strictEqual(voiceEnabledNow({ voiceEnabled: false }, {}), false);
  assert.strictEqual(voiceEnabledNow({ voiceEnabled: true }, {}), true);
  assert.strictEqual(voiceEnabledNow({ voiceEnabled: false }, { DSD_VOICE: '1' }), true);
  assert.strictEqual(voiceEnabledNow({ voiceEnabled: true }, { DSD_NO_VOICE: '1' }), false);
  assert.strictEqual(voiceEnabledNow({ voiceEnabled: true }, { DSD_NO_VOICE: '1', DSD_VOICE: '1' }), false);
});

test('voiceModelDirs puts DSD_VOICE_MODELS first and falls back to repo models', () => {
  const root = path.join(__dirname, '..');
  const dirs = voiceModelDirs({ root, env: { DSD_VOICE_MODELS: '/custom/models' }, modelsDir: '/cfg/models', resourcesPath: '/res' });
  assert.strictEqual(dirs[0], '/custom/models');
  assert.strictEqual(dirs[1], '/cfg/models');
  assert.strictEqual(dirs[2], path.join(root, 'models'));
  assert.strictEqual(dirs[4], path.join('/res', 'models'));
});

test('Windows python candidates follow the documented resolution order', () => {
  const root = '/win/repo';
  const resourcesPath = '/win/resources';
  const list = pythonCandidates({
    root,
    platform: 'win32',
    resourcesPath,
    env: { DSD_VOICE_PYTHON: '/win/custom/python.exe' },
  });
  assert.strictEqual(list[0], '/win/custom/python.exe');
  assert.strictEqual(list[1], path.join(resourcesPath, 'python', 'python.exe'));
  assert.strictEqual(list[2], path.join(root, '.venv', 'Scripts', 'python.exe'));
  assert.strictEqual(list[3], path.resolve(root, '..', '.venv', 'Scripts', 'python.exe'));
  assert.strictEqual(list[list.length - 3], 'py');
  assert.strictEqual(list[list.length - 2], 'python.exe');
  assert.strictEqual(list[list.length - 1], 'python');
});

test('macOS python candidates keep the original order and ignore Windows paths', () => {
  const root = path.join('/', 'repo');
  const list = pythonCandidates({
    root,
    platform: 'darwin',
    resourcesPath: path.join('/', 'app', 'resources'),
    env: {},
  });
  assert.strictEqual(list[0], path.join(root, '..', 'python', 'bin', 'python3.12'));
  assert.strictEqual(list[1], path.join('/', 'app', 'resources', 'python', 'bin', 'python3.12'));
  assert.strictEqual(list[2], path.join(root, '.venv', 'bin', 'python'));
  assert.ok(list.includes('/opt/homebrew/bin/python3.12'));
  assert.ok(list.includes('/usr/local/bin/python3'));
  assert.ok(!list.some((p) => p === 'py' || /python\.exe$/i.test(p)));
});

test('resolvePython on Windows skips missing paths, accepts .venv, then the py launcher', () => {
  const root = '/win/repo';
  const resourcesPath = '/win/resources';
  const env = { DSD_VOICE_PYTHON: '/win/missing/python.exe' };

  const d = tempDir('dsd-py-win-');
  try {
    touchFiles(d, [path.join('.venv', 'Scripts', 'python.exe')]);
    const picksVenv = resolvePython({ root: d, platform: 'win32', resourcesPath, env: {} });
    assert.strictEqual(picksVenv, path.join(d, '.venv', 'Scripts', 'python.exe'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }

  const picksPy = resolvePython({
    root, platform: 'win32', resourcesPath, env,
    exists: () => false,
    commandExists: (c) => c === 'py',
  });
  assert.strictEqual(picksPy, 'py');

  const none = resolvePython({
    root, platform: 'win32', resourcesPath, env,
    exists: () => false,
    commandExists: () => false,
  });
  assert.strictEqual(none, null);
});

test('defaultAsrProvider picks sensevoice on Windows only when its model files exist', () => {
  const d = tempDir('dsd-default-asr-');
  try {
    assert.strictEqual(defaultAsrProvider({ platform: 'darwin', modelsDirs: [d] }), 'qwen3mlx');
    assert.strictEqual(defaultAsrProvider({ platform: 'win32', modelsDirs: [d] }), 'deepseek');

    touchFiles(d, VOICE_MODEL_MANIFESTS.sensevoice);
    assert.strictEqual(defaultAsrProvider({ platform: 'win32', modelsDirs: [d] }), 'sensevoice');
    assert.strictEqual(defaultAsrProvider({ platform: 'darwin', modelsDirs: [d] }), 'qwen3mlx');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('legacy qwen3mlx on Windows migrates once behind asrProviderMigratedWin', () => {
  const d = tempDir('dsd-migrate-asr-');
  try {
    const opts = { platform: 'win32', modelsDirs: [d] };
    const first = migrateWindowsAsrProvider({ asrProvider: 'qwen3mlx', asrProviderMigratedWin: false }, opts);
    assert.ok(first && first.changed);
    assert.strictEqual(first.provider, 'deepseek');
    assert.match(first.warning, /qwen3mlx/);

    assert.strictEqual(
      migrateWindowsAsrProvider({ asrProvider: 'qwen3mlx', asrProviderMigratedWin: true }, opts),
      null
    );
    assert.strictEqual(
      migrateWindowsAsrProvider({ asrProvider: 'deepseek', asrProviderMigratedWin: false }, opts),
      null
    );
    assert.strictEqual(
      migrateWindowsAsrProvider({ asrProvider: 'qwen3mlx', asrProviderMigratedWin: false }, { platform: 'darwin', modelsDirs: [d] }),
      null
    );

    touchFiles(d, VOICE_MODEL_MANIFESTS.sensevoice);
    const migrated = migrateWindowsAsrProvider({ asrProvider: 'qwen3mlx' }, opts);
    assert.strictEqual(migrated.provider, 'sensevoice');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('unsupportedAsrProviderMessage explains the Windows alternatives for qwen3mlx', () => {
  const msg = unsupportedAsrProviderMessage('qwen3mlx', 'win32');
  assert.match(msg, /sensevoice/);
  assert.match(msg, /deepseek/);
  assert.strictEqual(unsupportedAsrProviderMessage('sensevoice', 'win32'), '');
  assert.strictEqual(unsupportedAsrProviderMessage('deepseek', 'win32'), '');
  assert.strictEqual(unsupportedAsrProviderMessage('qwen3mlx', 'darwin'), '');
  assert.match(unsupportedAsrProviderMessage('whisper', 'win32'), /sensevoice/);
});

test('VoiceService refuses qwen3mlx on Windows with the alternatives message', () => {
  const logs = [];
  const states = [];
  const svc = new VoiceService({
    platform: 'win32',
    root: path.join(__dirname, '..'),
    log: (m) => logs.push(String(m)),
    onState: (s) => states.push(s),
  });
  svc.start({ asr: { provider: 'qwen3mlx' } });
  assert.strictEqual(svc.running, false);
  assert.strictEqual(states.length, 1);
  assert.strictEqual(states[0].state, 'error');
  assert.match(states[0].message, /sensevoice/);
  assert.match(states[0].message, /deepseek/);
  assert.ok(logs.some((l) => /qwen3mlx/.test(l)));
});

test('voice worker exits when its parent process is terminated on Windows', { skip: process.platform !== 'win32' }, async () => {
  const root = path.join(__dirname, '..');
  const python = resolvePython({ root, platform: 'win32', env: process.env, resourcesPath: process.resourcesPath });
  assert.ok(python, 'python runtime required for the worker watchdog test');
  const d = tempDir('dsd-worker-watch-');
  const inner = path.join(d, 'inner.py');
  const outer = path.join(d, 'outer.py');
  try {
    fs.writeFileSync(inner, [
      'import os, sys, time',
      `sys.path.insert(0, ${JSON.stringify(path.join(root, 'voice'))})`,
      'import voice_worker',
      'voice_worker.watch_parent_exit(os.getppid(), lambda: os._exit(0), poll_ms=100)',
      'time.sleep(60)',
    ].join('\n'));
    fs.writeFileSync(outer, [
      'import subprocess, sys, time',
      `p = subprocess.Popen([sys.executable, ${JSON.stringify(inner)}])`,
      'print(p.pid, flush=True)',
      'time.sleep(60)',
    ].join('\n'));

    const wrapper = spawn(python, [outer], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const innerPid = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('worker wrapper did not print child pid')), 15000);
      wrapper.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        const line = buf.split(/\r?\n/)[0];
        if (buf.includes('\n')) { clearTimeout(timer); resolve(Number(line.trim())); }
      });
      wrapper.once('exit', (code) => { clearTimeout(timer); reject(new Error('wrapper exited early: ' + code)); });
    });
    assert.ok(Number.isInteger(innerPid) && innerPid > 0);

    let alive = true;
    try { process.kill(innerPid, 0); } catch (_) { alive = false; }
    assert.ok(alive, 'worker child should be alive before the parent is killed');

    wrapper.kill();
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      try { process.kill(innerPid, 0); } catch (_) { alive = false; break; }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.strictEqual(alive, false, 'voice worker must exit when its parent exits');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('normAsrConfig keeps sensevoice on Windows and maps it to qwen3mlx on macOS', () => {
  assert.strictEqual(normAsrConfig({ provider: 'sensevoice' }, 'win32').provider, 'sensevoice');
  assert.strictEqual(normAsrConfig({ provider: 'deepseek' }, 'win32').provider, 'deepseek');
  assert.strictEqual(normAsrConfig({ provider: 'sensevoice' }, 'darwin').provider, 'qwen3mlx');
  assert.strictEqual(normAsrConfig({ provider: 'bogus' }, 'darwin').provider, 'qwen3mlx');
  assert.strictEqual(asrUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1/tools/asr');
  assert.strictEqual(asrUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/tools/asr');
});
