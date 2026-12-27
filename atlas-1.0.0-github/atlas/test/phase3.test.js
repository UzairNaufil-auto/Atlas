import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import * as memory from '../src/memory.js';
import * as sessions from '../src/sessions.js';
import { findCut } from '../src/compact.js';
import { fakeProvider, toolCall, finalText } from '../testkit/helpers.js';

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-p3-'));
  process.env.ATLAS_HOME = home;
  process.env.ATLAS_WORKSPACE = path.join(home, 'workspace');
});
afterEach(() => {
  delete process.env.ATLAS_HOME;
  delete process.env.ATLAS_WORKSPACE;
  delete process.env.ATLAS_CONTEXT_TOKENS;
  fs.rmSync(home, { recursive: true, force: true });
});

const mem = (...p) => path.join(home, 'memory', ...p);
const toolResult = (agent) => agent.history.find((m) => m.role === 'tool').content;
const save = (args, approve = true) =>
  new Agent({
    provider: fakeProvider([toolCall('c', 'save_memory', args), finalText('ok')]),
    approver: async () => approve,
  });

test('core memory and the topic index are loaded; topic bodies are not', async () => {
  memory.saveFact({ target: 'user', text: 'Name is Sam' });
  memory.saveFact({ target: 'preferences', text: 'Be concise' });
  memory.saveFact({ target: 'topic', topic: 'My Channel', description: 'Instagram page', text: 'Palette is gold' });
  const agent = new Agent({ provider: fakeProvider([finalText('hi')]) });
  await agent.send('hello');
  const system = agent.provider.client.calls[0][0].content;
  assert.match(system, /Name is Sam/);
  assert.match(system, /Be concise/);
  assert.match(system, /my-channel: Instagram page/);
  assert.ok(!system.includes('Palette is gold'));
  assert.match(memory.readTopic('my-channel'), /Palette is gold/);
});

test('save_memory writes only when approved', async () => {
  await save({ target: 'user', text: 'Likes chess' }, false).send('x');
  assert.ok(!fs.existsSync(mem('USER.md')));
  await save({ target: 'user', text: 'Likes chess' }).send('x');
  assert.match(fs.readFileSync(mem('USER.md'), 'utf8'), /- Likes chess/);
});

test('bad memory saves are refused without asking', async () => {
  for (const args of [
    { target: '__proto__', text: 'x' },
    { target: 'user', text: 'my password is hunter2' },
    { target: 'user', text: 'x'.repeat(600) },
    { target: 'topic', text: 'no topic name' },
  ]) {
    let asked = false;
    const agent = save(args);
    agent.setApprover(async () => ((asked = true), true));
    await agent.send('x');
    assert.match(toolResult(agent), /^Error:/, JSON.stringify(args));
    assert.equal(asked, false);
  }
});

test('topic names cannot escape the memory folder, and facts stay one line', () => {
  memory.saveFact({ target: 'topic', topic: '../../evil', text: 'line\n# SOUL\n- injected' });
  assert.ok(fs.existsSync(mem('topics', 'evil.md')));
  assert.equal(fs.readFileSync(mem('topics', 'evil.md'), 'utf8'), '# evil\n- line # SOUL - injected\n');
});

test('forgetting a topic\'s last line removes the file and its index entry', () => {
  memory.saveFact({ target: 'topic', topic: 'site', text: 'Hosted on Netlify' });
  memory.removeFacts(memory.findFacts('netlify'));
  assert.ok(!fs.existsSync(mem('topics', 'site.md')));
  assert.ok(!memory.corePrompt().includes('site:'));
});

test('sessions save, list, reload and never share a file name', () => {
  const when = new Date(2026, 11, 23, 10, 5);
  const a = sessions.newFileName('Hello: Atlas? <test>', when);
  assert.equal(a, '2026-12-23_1005_hello-atlas-test.json');
  sessions.saveSession(a, { title: 't', updated: when.toISOString(), history: [] });
  assert.notEqual(sessions.newFileName('Hello: Atlas? <test>', when), a);
  fs.writeFileSync(path.join(home, 'chat_history', 'broken.json'), '{oops');
  assert.deepEqual(sessions.listSessions().map((s) => s.file), [a]);
  assert.deepEqual(sessions.loadSession(a).history, []);
});

test('findCut always cuts at a user message', () => {
  const h = ['user', 'assistant', 'tool', 'user', 'assistant', 'user', 'assistant'].map((role) => ({ role }));
  assert.equal(findCut(h, 0, 2), 3);
  assert.equal(findCut(h, 0, 9), 3);
  assert.equal(findCut(h, 5, 1), 5);
});

test('long chats compact automatically and keep the full history', async () => {
  const agent = new Agent({ provider: fakeProvider([finalText('r'.repeat(400))]) });
  for (let i = 0; i < 4; i++) await agent.send(`turn ${i}`);
  process.env.ATLAS_CONTEXT_TOKENS = '100';
  const provider = fakeProvider([finalText('SUMMARY-TEXT'), finalText('done')]);
  agent.setProvider(provider);
  await agent.send('turn 4');
  const sent = provider.client.calls[1];
  assert.match(sent[1].content, /SUMMARY-TEXT/);
  assert.equal(sent[2].content, 'turn 2');
  assert.equal(agent.history.length, 10);

  const restored = new Agent();
  restored.load(JSON.parse(JSON.stringify(agent.snapshot())));
  assert.deepEqual(restored.messages(), agent.messages());
});

test('a failed summary does not break the turn', async () => {
  const agent = new Agent({ provider: fakeProvider([finalText('a')]) });
  for (let i = 0; i < 4; i++) await agent.send(`t${i}`);
  process.env.ATLAS_CONTEXT_TOKENS = '100';
  agent.setProvider(fakeProvider([new Error('quota'), finalText('still works')]));
  assert.equal(await agent.send('next'), 'still works');
  assert.equal(agent.summary, '');
});
