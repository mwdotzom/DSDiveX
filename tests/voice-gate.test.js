'use strict';
const test = require('node:test');
const assert = require('node:assert');
const {
  DEFAULT_WAKE_WORDS,
  parseWakeWords,
  normalizeGate,
  matchWakeWord,
  evaluateVoiceGate,
} = require('../lib/voice-gate');

test('voice gate defaults to wake mode and parses comma-separated wake words', () => {
  assert.strictEqual(normalizeGate(undefined), 'wake');
  assert.strictEqual(normalizeGate('open'), 'open');
  assert.strictEqual(normalizeGate('OPEN'), 'open');
  assert.strictEqual(normalizeGate('anything-else'), 'wake');
  assert.deepStrictEqual(parseWakeWords(''), DEFAULT_WAKE_WORDS);
  assert.deepStrictEqual(parseWakeWords('小D，DSD; 迪艾斯迪'), ['小D', 'DSD', '迪艾斯迪']);
  assert.deepStrictEqual(parseWakeWords(['小D', ' DSD ', '']), ['小D', 'DSD']);
});

test('wake-word matching strips the prefix and punctuation but not unrelated Latin words', () => {
  assert.deepStrictEqual(matchWakeWord('小D打开设置', '小D,DSD'), { wake: '小D', text: '打开设置' });
  assert.deepStrictEqual(matchWakeWord('小d，打开设置', '小D,DSD'), { wake: '小D', text: '打开设置' });
  assert.deepStrictEqual(matchWakeWord('DSD: click OK', '小D,DSD'), { wake: 'DSD', text: 'click OK' });
  assert.strictEqual(matchWakeWord('打开设置', '小D,DSD'), null);
  assert.strictEqual(matchWakeWord('dsdivex is a repo', 'DSD'), null);
});

test('voice gate ignores casual speech, accepts wake-word commands and honors armed/open modes', () => {
  const wake = evaluateVoiceGate({ text: '我靠，得使劲抓虫了', gate: 'wake', wakeWords: '小D,DSD' });
  assert.deepStrictEqual(wake, { accept: false, reason: 'no_wake', text: '我靠，得使劲抓虫了' });

  const onlyWake = evaluateVoiceGate({ text: '小D', gate: 'wake', wakeWords: '小D,DSD' });
  assert.deepStrictEqual(onlyWake, { accept: false, reason: 'wake_only', wake: '小D', text: '' });

  const wakeCommand = evaluateVoiceGate({ text: '小D，打开记事本', gate: 'wake', wakeWords: '小D,DSD' });
  assert.deepStrictEqual(wakeCommand, { accept: true, reason: 'wake', wake: '小D', text: '打开记事本' });

  const armed = evaluateVoiceGate({ text: '直接提交这一段', gate: 'wake', wakeWords: '小D,DSD', armed: true });
  assert.deepStrictEqual(armed, { accept: true, reason: 'armed', wake: null, text: '直接提交这一段' });

  const open = evaluateVoiceGate({ text: '直接提交这一段', gate: 'open', wakeWords: '小D,DSD' });
  assert.deepStrictEqual(open, { accept: true, reason: 'open', wake: null, text: '直接提交这一段' });

  assert.strictEqual(evaluateVoiceGate({ text: '   ', gate: 'open' }).accept, false);
});
