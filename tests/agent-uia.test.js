'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Agent } = require('../lib/agent');

function makeAgent(caps, tree) {
  const helper = {
    sysinfo: async () => ({ ok: true, installed: [], running: [], windows: [], front: null }),
    axtree: async () => tree,
  };
  const agent = new Agent({ cfg: { taskPrompt: 'x', maxSteps: 5 }, helper, platform: 'win32', logDir: 'C:/runs' });
  agent.caps = caps;
  return agent;
}

test('gatherContext includes UI Automation control lines when axtree capability is present', async () => {
  const tree = { ok: true, app: 'Notepad', pid: 42, title: 'Notes', lines: ['e1 Button "Save" @10,20,30,40 [press,focus]', 'e2 Edit "Name" val="Ada" @10,80,200,30 [set,focus]'] };
  const agent = makeAgent(['capture', 'input', 'axtree', 'axact'], tree);
  const ctx = await agent.gatherContext();
  assert.ok(ctx.includes('焦点窗口控件树(Notepad “Notes”，ref 可用 press/set/focus)：'));
  assert.ok(ctx.includes('e1 Button "Save"'));
  assert.ok(ctx.includes('e2 Edit "Name" val="Ada"'));
  assert.ok(!ctx.includes('当前平台未提供'));
});

test('gatherContext explains empty tree fallback and omits tree when capability is absent', async () => {
  const empty = makeAgent(['axtree'], { ok: true, app: 'Chrome', title: 'New Tab', lines: [] });
  const ctx1 = await empty.gatherContext();
  assert.ok(ctx1.includes('焦点窗口控件树(Chrome “New Tab”'));
  assert.ok(ctx1.includes('（无控件树，使用截图坐标操作）'));

  const noCap = makeAgent(['capture'], { ok: true, app: 'Notepad', title: 'Notes', lines: ['e1 Button "Save"'] });
  const ctx2 = await noCap.gatherContext();
  assert.ok(!ctx2.includes('e1 Button "Save"'));
  assert.ok(ctx2.includes('焦点窗口控件树：当前平台未提供（使用截图坐标操作）。'));
});

test('gatherContext reports unavailable tree and keeps fallback', async () => {
  const failed = makeAgent(['axtree'], { ok: false, error: 'uia_timeout' });
  const ctx = await failed.gatherContext();
  assert.ok(ctx.includes('焦点窗口控件树：不可用(uia_timeout)，使用截图坐标操作。'));
});
