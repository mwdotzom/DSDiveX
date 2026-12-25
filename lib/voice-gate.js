'use strict';
// Voice gating keeps continuous listening from submitting accidental speech.
// A transcript passes only when the gate is open, the next utterance is armed,
// or the transcript starts with a configured wake word (which is stripped).

const DEFAULT_WAKE_WORDS = ['小D', 'DSD', '迪艾斯迪'];
const DEFAULT_GATE = 'wake';

function parseWakeWords(input) {
  if (Array.isArray(input)) {
    return input.map((w) => String(w == null ? '' : w).trim()).filter(Boolean);
  }
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return DEFAULT_WAKE_WORDS.slice();
  const words = raw.split(/[,，\n;；]+/).map((w) => w.trim()).filter(Boolean);
  return words.length ? words : DEFAULT_WAKE_WORDS.slice();
}

function normalizeGate(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  return v === 'open' ? 'open' : DEFAULT_GATE;
}

function stripBoundary(text) {
  return String(text == null ? '' : text).replace(/^[\s\p{P}]+/u, '').trim();
}

function matchWakeWord(text, wakeWords) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  const words = parseWakeWords(wakeWords).slice().sort((a, b) => b.length - a.length);
  for (const word of words) {
    const w = String(word || '').trim();
    if (!w) continue;
    const head = stripBoundary(raw);
    if (head.slice(0, w.length).toLowerCase() !== w.toLowerCase()) continue;
    let rest = head.slice(w.length);
    // Avoid matching "DSD" inside an ordinary Latin word such as "dsdivex".
    const last = w[w.length - 1];
    if (/[A-Za-z0-9]/.test(last) && rest && /^[A-Za-z0-9]/.test(rest)) continue;
    rest = stripBoundary(rest);
    return { wake: w, text: rest };
  }
  return null;
}

function evaluateVoiceGate(opts = {}) {
  const raw = String(opts.text == null ? '' : opts.text).trim();
  if (!raw) return { accept: false, reason: 'empty', text: '' };
  const gate = normalizeGate(opts.gate);
  if (gate === 'open') return { accept: true, reason: 'open', text: raw, wake: null };
  if (opts.armed) return { accept: true, reason: 'armed', text: raw, wake: null };
  const wakeWords = opts.wakeWords == null ? DEFAULT_WAKE_WORDS : opts.wakeWords;
  const matched = matchWakeWord(raw, wakeWords);
  if (!matched) return { accept: false, reason: 'no_wake', text: raw };
  if (!matched.text) return { accept: false, reason: 'wake_only', wake: matched.wake, text: '' };
  return { accept: true, reason: 'wake', wake: matched.wake, text: matched.text };
}

module.exports = {
  DEFAULT_GATE,
  DEFAULT_WAKE_WORDS,
  parseWakeWords,
  normalizeGate,
  matchWakeWord,
  evaluateVoiceGate,
};
