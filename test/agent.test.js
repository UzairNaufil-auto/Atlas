import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.js';
import { bus } from '../src/events.js';
import { fakeProvider, toolCall, finalText } from '../testkit/helpers.js';

let tmp;
let workspace;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-test-'));
  workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace);
  process.env.ATLAS_WORKSPACE = workspace;
  // A secret outside the workspace that must never be readable.
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'TOP SECRET');
});

afterEach(() => {
  delete process.env.ATLAS_WORKSPACE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const toolResults = (agent) => agent.history.filter((m) => m.role === 'tool');

// Acceptance test 1
test('list_dir is used and its result reaches the model', async () => {
  fs.writeFileSync(path.join(workspace, 'notes.txt'), 'hello');
  fs.mkdirSync(path.join(workspace, 'docs'));
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'list_dir', { path: '.' }),
      finalText('Two entries.'),
    ]),
  });
  const out = await agent.send('List the files in the workspace');
  assert.equal(out, 'Two entries.');
  assert.equal(toolResults(agent)[0].content, 'docs/\nnotes.txt');
});

// Acceptance test 2
test('read_file returns file contents', async () => {
  fs.writeFileSync(path.join(workspace, 'notes.txt'), 'buy milk');
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'read_file', { path: 'notes.txt' }),
      finalText('It says buy milk.'),
    ]),
  });
  await agent.send('Summarize notes.txt');
  assert.equal(toolResults(agent)[0].content, 'buy milk');
});

// Acceptance test 3
test('path traversal is refused and the loop continues', async () => {
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'read_file', { path: '../secret.txt' }),
      finalText('That path is not allowed.'),
    ]),
  });
  const out = await agent.send('Read ../secret.txt');
  const result = toolResults(agent)[0].content;
  assert.match(result, /^Error:.*outside the workspace/);
  assert.ok(!result.includes('TOP SECRET'));
  assert.equal(out, 'That path is not allowed.');
});

test('absolute paths are refused', async () => {
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'read_file', { path: path.join(tmp, 'secret.txt') }),
      finalText('refused'),
    ]),
  });
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /Absolute paths are not allowed/);
});

test('symlink escaping the workspace is refused', async (t) => {
  try {
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(workspace, 'link.txt'));
  } catch {
    t.skip('symlinks not permitted on this system');
    return;
  }
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'read_file', { path: 'link.txt' }),
      finalText('refused'),
    ]),
  });
  await agent.send('x');
  const result = toolResults(agent)[0].content;
  assert.match(result, /symlink/);
  assert.ok(!result.includes('TOP SECRET'));
});

test('sibling directory with the same prefix is not treated as inside', async () => {
  fs.mkdirSync(path.join(tmp, 'workspace-evil'));
  fs.writeFileSync(path.join(tmp, 'workspace-evil', 'x.txt'), 'EVIL');
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'read_file', { path: '../workspace-evil/x.txt' }),
      finalText('refused'),
    ]),
  });
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /outside the workspace/);
});

test('unknown tool and bad JSON arguments do not crash the loop', async () => {
  const bad = {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{not json' } },
      { id: 'c2', type: 'function', function: { name: 'delete_everything', arguments: '{}' } },
    ],
  };
  const agent = new Agent({ provider: fakeProvider([bad, finalText('done')]) });
  const out = await agent.send('x');
  const results = toolResults(agent);
  assert.match(results[0].content, /not valid JSON/);
  assert.match(results[1].content, /unknown tool/);
  assert.equal(out, 'done');
});

test('large files are truncated with a note', async () => {
  fs.writeFileSync(path.join(workspace, 'big.txt'), 'a'.repeat(25000));
  const agent = new Agent({
    provider: fakeProvider([toolCall('c1', 'read_file', { path: 'big.txt' }), finalText('ok')]),
  });
  await agent.send('x');
  const result = toolResults(agent)[0].content;
  assert.match(result, /\[truncated: file has 25000 characters/);
  assert.ok(result.length < 20200);
});

test('iteration cap stops a runaway loop', async () => {
  const agent = new Agent({
    maxIterations: 15,
    provider: fakeProvider([toolCall('c', 'list_dir', { path: '.' })]),
  });
  const out = await agent.send('loop forever');
  assert.match(out, /limit of 15 steps/);
  assert.equal(agent.provider.client.calls.length, 15);
});

test('API error rolls history back and propagates', async () => {
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'list_dir', { path: '.' }),
      new Error('401 Unauthorized'),
    ]),
  });
  await assert.rejects(() => agent.send('x'), /401/);
  assert.equal(agent.history.length, 0);
});

test('events are emitted in order', async () => {
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'x');
  const seen = [];
  const onState = (s) => seen.push(`state:${s}`);
  const onStart = ({ name }) => seen.push(`start:${name}`);
  const onEnd = ({ name, ok }) => seen.push(`end:${name}:${ok}`);
  const onMsg = ({ text }) => seen.push(`message:${text}`);
  bus.on('state', onState);
  bus.on('tool_start', onStart);
  bus.on('tool_end', onEnd);
  bus.on('message', onMsg);
  try {
    const agent = new Agent({
      provider: fakeProvider([toolCall('c1', 'list_dir', { path: '.' }), finalText('hi')]),
    });
    await agent.send('x');
  } finally {
    bus.off('state', onState);
    bus.off('tool_start', onStart);
    bus.off('tool_end', onEnd);
    bus.off('message', onMsg);
  }
  assert.deepEqual(seen, [
    'state:thinking',
    'state:tool_running',
    'start:list_dir',
    'end:list_dir:true',
    'state:thinking',
    'message:hi',
    'state:idle',
  ]);
});

test('sending with no provider gives a readable error', async () => {
  const agent = new Agent();
  await assert.rejects(() => agent.send('x'), /No provider is configured/);
});

test('history survives a provider swap mid-session', async () => {
  const agent = new Agent({ provider: fakeProvider([finalText('one')]) });
  await agent.send('first');
  agent.setProvider(fakeProvider([finalText('two')]));
  await agent.send('second');
  const sent = agent.provider.client.calls[0];
  assert.ok(sent.some((m) => m.content === 'first'));
  assert.equal(agent.history.at(-1).content, 'two');
});

test('a failed tool reports its real error to the screen', async () => {
  const seen = [];
  const onEnd = (e) => seen.push(e);
  bus.on('tool_end', onEnd);
  try {
    const agent = new Agent({ provider: fakeProvider([toolCall('c1', 'read_file', { path: 'no-such-file' }), finalText('ok')]) });
    await agent.send('x');
  } finally {
    bus.off('tool_end', onEnd);
  }
  assert.equal(seen[0].ok, false);
  assert.ok(seen[0].error);
});
