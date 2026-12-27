import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChat, clipArgs } from '../src/chat.js';
import { Agent, STOPPED_TEXT } from '../src/agent.js';
import { APP_ROOT, defaultWorkspace, getWorkspace } from '../src/config.js';
import { setWorkspace } from '../src/workspace.js';
import * as skills from '../src/skills.js';
import * as sessions from '../src/sessions.js';
import { runTool } from '../src/tools/index.js';
import { execFileSync } from 'node:child_process';
import * as clone from '../src/tools/cloneRepo.js';
import { bus } from '../src/events.js';
import { lastChange, undo } from '../src/undo.js';
import { fakeProvider, toolCall, finalText } from '../testkit/helpers.js';

function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ws-'));
  process.env.ATLAS_HOME = home;
  process.env.ATLAS_WORKSPACE = ws;
  return { home, ws };
}

// Every tool call must have exactly one result, or the provider rejects the chat.
function assertAnswered(history) {
  const asked = history.flatMap((m) => (m.tool_calls || []).map((c) => c.id));
  const answered = history.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
  assert.deepEqual(answered, asked);
}

test('stop while the model is thinking', async () => {
  sandbox();
  const agent = new Agent();
  agent.setProvider({ model: 'm', client: { chat: { completions: { create: () => new Promise(() => {}) } } } });
  const turn = agent.send('hello');
  agent.stop();
  assert.equal(await turn, STOPPED_TEXT);
  assert.deepEqual(agent.history.map((m) => m.content), ['hello', STOPPED_TEXT]);
});

test('stop while waiting for approval runs nothing, even if approved afterwards', async () => {
  const { ws } = sandbox();
  const two = toolCall('a', 'write_file', { path: 'a.txt', content: 'x' });
  two.tool_calls.push(toolCall('b', 'write_file', { path: 'b.txt', content: 'x' }).tool_calls[0]);
  let release;
  const agent = new Agent({ approver: () => new Promise((r) => (release = r)) });
  agent.setProvider(fakeProvider([two, finalText('done')]));
  const turn = agent.send('write');
  while (!release) await new Promise((r) => setImmediate(r));
  agent.stop();
  release(true);
  assert.equal(await turn, STOPPED_TEXT);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(fs.readdirSync(ws), []);
  assertAnswered(agent.history);
});

test('stop kills a running command', async () => {
  sandbox();
  const command = `node -e "setTimeout(()=>require('fs').writeFileSync('late.txt','x'),1500)"`;
  const agent = new Agent({ approver: async () => true });
  agent.setProvider(fakeProvider([toolCall('a', 'run_shell', { command }), finalText('done')]));
  const turn = agent.send('run');
  await new Promise((r) => setTimeout(r, 400));
  agent.stop();
  assert.equal(await turn, STOPPED_TEXT);
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(fs.existsSync(path.join(process.env.ATLAS_WORKSPACE, 'late.txt')), false);
  assertAnswered(agent.history);
});

test('editing a message replaces it and everything after, and a failure restores the chat', async () => {
  sandbox();
  const chat = createChat();
  chat.agent.setProvider(fakeProvider([finalText('1'), finalText('2'), finalText('new'), new Error('boom')]));
  await chat.send('first');
  await chat.send('second');
  const edited = await chat.edit(2, 'second, fixed');
  assert.equal(edited.index, 2);
  assert.deepEqual(chat.agent.history.map((m) => m.content), ['first', '1', 'second, fixed', 'new']);
  await assert.rejects(chat.edit(0, 'broken'), /boom/);
  assert.equal(chat.agent.history.length, 4);
  assert.equal(sessions.listSessions().length, 1);
  assert.equal(sessions.loadSession(chat.session.file).history.length, 4);
  await assert.rejects(chat.edit(1, 'x'), /your own messages/);
});

test('workspace: a project folder is accepted, risky ones are refused', () => {
  const { home } = sandbox();
  delete process.env.ATLAS_WORKSPACE;
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
  try {
    setWorkspace(project);
    assert.equal(getWorkspace(), fs.realpathSync(project));
    for (const bad of [path.parse(project).root, os.homedir(), APP_ROOT, path.join(APP_ROOT, 'src'), path.dirname(APP_ROOT), home]) {
      assert.throws(() => setWorkspace(bad), undefined, bad);
    }
    fs.rmSync(project, { recursive: true });
    assert.equal(getWorkspace(), defaultWorkspace());
    setWorkspace(null);
    assert.equal(getWorkspace(), defaultWorkspace());
  } finally {
    delete process.env.ATLAS_HOME;
  }
});

test('read_file refuses files that hold secrets', async () => {
  const { ws } = sandbox();
  for (const name of ['.env', '.env.local', 'server.pem', 'id_rsa']) {
    fs.writeFileSync(path.join(ws, name), 'SECRET');
    const r = await runTool('read_file', JSON.stringify({ path: name }));
    assert.equal(r.ok, false, name);
    assert.doesNotMatch(r.content, /SECRET/);
  }
  fs.writeFileSync(path.join(ws, '.env.example'), 'KEY=');
  assert.equal((await runTool('read_file', '{"path":".env.example"}')).ok, true);
});

test('skills: added, listed in the prompt, read on demand, removed', async () => {
  const { home } = sandbox();
  const file = path.join(home, 'Code Review.md');
  fs.writeFileSync(file, '---\ndescription: How to review code\n---\nAlways check errors.\n');
  skills.saveSkill(skills.inspectSkillFile(file));
  assert.deepEqual(skills.listSkills(), [{ name: 'code-review', description: 'How to review code' }]);
  const system = new Agent().messages()[0].content;
  assert.match(system, /code-review: How to review code/);
  assert.doesNotMatch(system, /Always check errors/);
  assert.match((await runTool('read_skill', '{"name":"code-review"}')).content, /Always check errors/);
  assert.equal((await runTool('read_skill', '{"name":"../../.env"}')).ok, false);
  assert.throws(() => skills.removeSkill('..'));
  skills.removeSkill('code-review');
  assert.deepEqual(skills.listSkills(), []);
});

const call = (name, args, approve = async () => true) => runTool(name, JSON.stringify(args), { approve });

test('a skill folder is installed with its files, without links or secrets', async () => {
  const { ws } = sandbox();
  const src = path.join(ws, 'repo', 'pdf-helper');
  fs.mkdirSync(path.join(src, 'references'), { recursive: true });
  fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: pdf-helper\ndescription: >\n  Work with\n  PDF files\n---\nSee references.\n');
  fs.writeFileSync(path.join(src, 'references', 'a.md'), 'detail');
  fs.writeFileSync(path.join(src, '.env'), 'SECRET');
  fs.symlinkSync(os.tmpdir(), path.join(src, 'link'));
  assert.throws(() => skills.inspectSkillFolder(path.join(ws, 'repo')), /Choose one of these instead: pdf-helper/);
  let shown = '';
  const r = await call('install_skill', { path: 'repo/pdf-helper' }, async (q) => ((shown = q.summary), true));
  assert.equal(r.ok, true, r.content);
  assert.match(shown, /references\/a\.md/);
  assert.deepEqual(skills.listSkills(), [{ name: 'pdf-helper', description: 'Work with PDF files' }]);
  assert.deepEqual(skills.skillFiles(path.join(skills.skillsDir(), 'pdf-helper')), ['SKILL.md', 'references/a.md']);
  assert.match((await call('read_skill', { name: 'pdf-helper' })).content, /references\/a\.md/);
  assert.equal((await call('read_skill', { name: 'pdf-helper', file: 'references/a.md' })).content, 'detail');
  assert.equal((await call('read_skill', { name: 'pdf-helper', file: '../../.env' })).ok, false);
});

test('create_skill needs approval, shows everything and stays inside its folder', async () => {
  const { home } = sandbox();
  const args = { name: 'Daily Plan', description: 'Plan my day', instructions: 'List three tasks.', files: [{ path: 't/x.md', content: 'TEMPLATE' }] };
  let shown = '';
  assert.equal((await call('create_skill', args, async (q) => ((shown = q.summary), false))).ok, false);
  assert.match(shown, /List three tasks[\s\S]*TEMPLATE/);
  assert.deepEqual(skills.listSkills(), []);
  assert.equal((await call('create_skill', args)).ok, true);
  assert.equal(skills.listSkills()[0].name, 'daily-plan');
  for (const bad of ['../x', '/etc/x', 'C:/x', '.env', 'SKILL.md']) {
    const r = await call('create_skill', { ...args, files: [{ path: bad, content: 'x' }] });
    assert.equal(r.ok, false, bad);
  }
  assert.equal(fs.existsSync(path.join(home, 'x')), false);
});

test('GitHub input is understood; anything else is refused', () => {
  const url = 'https://github.com/Panniantong/Agent-Reach.git';
  for (const ok of ['gh repo clone Panniantong/Agent-Reach', 'Panniantong/Agent-Reach', 'https://github.com/Panniantong/Agent-Reach',
    'git clone https://github.com/Panniantong/Agent-Reach.git', 'https://github.com/Panniantong/Agent-Reach/tree/main/docs']) {
    assert.equal(clone.parseRepo(ok).url, url, ok);
  }
  for (const bad of ['https://evil.com/a/b', '--upload-pack=x/y', 'a/..', 'a/b c', 'a/b;calc', 'gh repo clone a/b -- --config x', 'a', 'file:///etc']) {
    assert.throws(() => clone.parseRepo(bad), undefined, bad);
  }
});

test('clone downloads into the workspace, and cleans up when it fails', async () => {
  const { ws } = sandbox();
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 'origin-'));
  const git = (...a) => execFileSync('git', ['-C', origin, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  git('init');
  fs.writeFileSync(path.join(origin, 'SKILL.md'), 'Do things.');
  git('add', '.');
  git('commit', '-m', 'x');
  const out = await clone.handler({ repo: 'me/demo' }, { urlFor: () => `file://${origin}` });
  assert.match(out, /demo\/SKILL\.md/);
  assert.equal(fs.readFileSync(path.join(ws, 'demo', 'SKILL.md'), 'utf8'), 'Do things.');
  assert.equal((await call('clone_repo', { repo: 'me/demo' })).ok, false); // already there
  await assert.rejects(clone.handler({ repo: 'me/none' }, { urlFor: () => `file://${origin}-missing` }), /could not clone/);
  assert.equal(fs.existsSync(path.join(ws, 'none')), false);
});

test('long tool arguments are shortened without losing the file name', () => {
  const shown = JSON.parse(clipArgs(JSON.stringify({ content: 'x'.repeat(30000), path: 'index.html' })));
  assert.equal(shown.path, 'index.html');
  assert.ok(shown.content.length < 1600);
});

test('edit_file changes only the match, keeps CRLF, and undo restores it', async () => {
  const { ws } = sandbox();
  const file = path.join(ws, 'a.txt');
  const original = 'one\r\ntwo $& \r\nthree\r\ntwo\r\n';
  fs.writeFileSync(file, original);
  let shown = '';
  const r = await call('edit_file', { path: 'a.txt', old_text: 'two $& \nthree', new_text: '2 $1\n3' }, async (q) => ((shown = q.summary), true));
  assert.equal(r.ok, true, r.content);
  assert.match(shown, /- two/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\r\n2 $1\r\n3\r\ntwo\r\n');
  assert.equal((await call('edit_file', { path: 'a.txt', old_text: 'missing', new_text: 'x' })).ok, false);
  assert.match((await call('edit_file', { path: 'a.txt', old_text: '\n', new_text: 'x' })).content, /appears 4 times/);
  assert.equal(lastChange().changedSince, false);
  undo(lastChange().id);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(lastChange(), null);
});

test('undo removes a file Atlas created, and warns if it changed since', async () => {
  const { ws } = sandbox();
  await call('write_file', { path: 'new.txt', content: 'a' });
  fs.writeFileSync(path.join(ws, 'new.txt'), 'mine');
  assert.deepEqual([lastChange().created, lastChange().changedSince], [true, true]);
  undo(lastChange().id);
  assert.equal(fs.existsSync(path.join(ws, 'new.txt')), false);
});

test('a long file can be read in parts, edited, but not rewritten', async () => {
  const { ws } = sandbox();
  const lines = Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ${'x'.repeat(10)}`);
  fs.writeFileSync(path.join(ws, 'big.txt'), lines.join('\n'));
  let part = (await call('read_file', { path: 'big.txt' })).content;
  let guard = 0;
  while (/start_line=(\d+)/.test(part) && guard++ < 10) {
    part = (await call('read_file', { path: 'big.txt', start_line: Number(part.match(/start_line=(\d+)/)[1]) })).content;
  }
  assert.match(part, /line 3000 [\s\S]*end of file/);
  assert.match((await call('write_file', { path: 'big.txt', content: 'short' })).content, /edit_file/);
  assert.equal((await call('edit_file', { path: 'big.txt', old_text: 'line 2999 ', new_text: 'LINE ' })).ok, true);
  assert.equal(fs.readFileSync(path.join(ws, 'big.txt'), 'utf8').split('\n').length, 3000);
});

test('search_files finds lines and skips secrets and node_modules', async () => {
  const { ws } = sandbox();
  fs.mkdirSync(path.join(ws, 'node_modules'));
  fs.mkdirSync(path.join(ws, 'src'));
  fs.writeFileSync(path.join(ws, 'node_modules', 'x.js'), 'needle');
  fs.writeFileSync(path.join(ws, '.env'), 'needle');
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'x\nNEEDLE here');
  assert.equal((await call('search_files', { query: 'needle' })).content, 'src/a.js:2: NEEDLE here');
  assert.equal((await call('search_files', { query: 'needle', path: '..' })).ok, false);
});

test('temporary model errors are retried, others are not', async () => {
  sandbox();
  process.env.ATLAS_RETRY_MS = '1';
  const seen = [];
  const onRetry = (e) => seen.push(e.attempt);
  bus.on('retry', onRetry);
  try {
    const limit = Object.assign(new Error('rate limited'), { status: 429 });
    const agent = new Agent();
    agent.setProvider(fakeProvider([limit, limit, finalText('ok')]));
    assert.equal(await agent.send('x'), 'ok');
    assert.deepEqual(seen, [1, 2]);
    agent.setProvider(fakeProvider([Object.assign(new Error('bad key'), { status: 401 }), finalText('no')]));
    await assert.rejects(agent.send('y'), /bad key/);
    assert.equal(seen.length, 2);
  } finally {
    bus.off('retry', onRetry);
    delete process.env.ATLAS_RETRY_MS;
  }
});

test('commands report live output and the plan is published', async () => {
  sandbox();
  const events = [];
  const on = (type) => (e) => events.push([type, e]);
  const handlers = ['shell_start', 'shell_output', 'shell_end', 'plan'].map((t) => [t, on(t)]);
  for (const [t, h] of handlers) bus.on(t, h);
  try {
    await call('run_shell', { command: 'echo hello' });
    await call('update_plan', { steps: [{ step: 'a', status: 'doing' }] });
  } finally {
    for (const [t, h] of handlers) bus.off(t, h);
  }
  assert.deepEqual([...new Set(events.map(([t]) => t))], ['shell_start', 'shell_output', 'shell_end', 'plan']);
  assert.match(events.find(([t]) => t === 'shell_output')[1].chunk, /hello/);
});

test('ask_user returns the ticked answers, and copes with skipping or no form', async () => {
  sandbox();
  const questions = [
    { question: 'Goal?', type: 'single', options: ['Learn', 'Sell', 'Other'] },
    { question: 'Features?', type: 'multiple', options: ['A', 'B'] },
    { question: 'Name?', type: 'text' },
  ];
  let seen;
  const askUser = async (form) => ((seen = form), [['Sell'], ['A', 'B'], []]);
  const out = await runTool('ask_user', JSON.stringify({ questions }), { askUser });
  assert.deepEqual(seen.questions[0].options, ['Learn', 'Sell']);
  assert.match(out.content, /Goal\?\n {3}Answer: Sell[\s\S]*A; B[\s\S]*left blank/);
  assert.match((await runTool('ask_user', JSON.stringify({ questions }), { askUser: async () => null })).content, /skipped/);
  assert.match((await runTool('ask_user', JSON.stringify({ questions }))).content, /in your reply/);
  assert.equal((await call('ask_user', { questions: [{ question: 'x', type: 'single', options: ['a'] }] })).ok, false);
});

test('stop closes an unanswered question form', async () => {
  sandbox();
  let asked;
  const agent = new Agent({ asker: () => ((asked = true), new Promise(() => {})) });
  agent.setProvider(fakeProvider([toolCall('q', 'ask_user', { questions: [{ question: 'x', type: 'text' }] }), finalText('no')]));
  const turn = agent.send('plan');
  while (!asked) await new Promise((r) => setImmediate(r));
  agent.stop();
  assert.equal(await turn, STOPPED_TEXT);
  assertAnswered(agent.history);
});
