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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-p2-'));
  workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(workspace);
  process.env.ATLAS_WORKSPACE = workspace;
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'TOP SECRET');
});

afterEach(() => {
  delete process.env.ATLAS_WORKSPACE;
  delete process.env.ATLAS_SHELL_TIMEOUT_MS;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const approveAll = async () => true;
const denyAll = async () => false;
const toolResults = (agent) => agent.history.filter((m) => m.role === 'tool');

function agentWith(script, approver) {
  return new Agent({ provider: fakeProvider(script), approver });
}

// ── write_file ──────────────────────────────────────────────────────

test('write_file creates a file after approval', async () => {
  const requests = [];
  const agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'out.txt', content: 'hello' }), finalText('done')],
    async (req) => (requests.push(req), true)
  );
  await agent.send('write it');
  assert.equal(fs.readFileSync(path.join(workspace, 'out.txt'), 'utf8'), 'hello');
  assert.match(toolResults(agent)[0].content, /Created out\.txt/);
  assert.equal(requests.length, 1);
  assert.match(requests[0].summary, /CREATE out\.txt/);
  assert.match(requests[0].summary, /hello/);
});

test('write_file overwrite is labelled as such in the approval prompt', async () => {
  fs.writeFileSync(path.join(workspace, 'a.txt'), 'old content');
  const requests = [];
  const agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'a.txt', content: 'new' }), finalText('ok')],
    async (req) => (requests.push(req), true)
  );
  await agent.send('x');
  assert.match(requests[0].summary, /OVERWRITE a\.txt \(currently 11 bytes\)/);
  assert.equal(fs.readFileSync(path.join(workspace, 'a.txt'), 'utf8'), 'new');
});

test('write_file denied by the user writes nothing and the loop continues', async () => {
  const agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'out.txt', content: 'x' }), finalText('Understood.')],
    denyAll
  );
  const out = await agent.send('write it');
  assert.ok(!fs.existsSync(path.join(workspace, 'out.txt')));
  assert.match(toolResults(agent)[0].content, /user denied/);
  assert.equal(out, 'Understood.');
});

test('no approver configured means deny (fail closed)', async () => {
  const agent = new Agent({
    provider: fakeProvider([
      toolCall('c1', 'write_file', { path: 'out.txt', content: 'x' }),
      finalText('ok'),
    ]),
  });
  await agent.send('x');
  assert.ok(!fs.existsSync(path.join(workspace, 'out.txt')));
  assert.match(toolResults(agent)[0].content, /user denied/);
});

test('an approver that throws counts as denied, not approved', async () => {
  const agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'out.txt', content: 'x' }), finalText('ok')],
    async () => {
      throw new Error('prompt broke');
    }
  );
  await agent.send('x');
  assert.ok(!fs.existsSync(path.join(workspace, 'out.txt')));
  assert.match(toolResults(agent)[0].content, /^Error: prompt broke/);
});

test('write_file creates nested folders inside the workspace', async () => {
  const agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'a/b/c.txt', content: 'deep' }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  assert.equal(fs.readFileSync(path.join(workspace, 'a', 'b', 'c.txt'), 'utf8'), 'deep');
});

test('illegal write paths are refused WITHOUT asking the user', async () => {
  const illegal = [
    '../evil.txt',
    path.join(tmp, 'evil.txt'),
    'a/../../evil.txt',
    'file.txt:hidden',
    '.',
  ];
  for (const p of illegal) {
    let asked = false;
    const agent = agentWith(
      [toolCall('c1', 'write_file', { path: p, content: 'x' }), finalText('refused')],
      async () => ((asked = true), true)
    );
    await agent.send('x');
    assert.match(toolResults(agent)[0].content, /^Error:/, `path ${p} should be refused`);
    assert.equal(asked, false, `user should not be asked about ${p}`);
  }
  assert.ok(!fs.existsSync(path.join(tmp, 'evil.txt')));
});

test('writing through a symlink (file or folder) is refused', async (t) => {
  try {
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(workspace, 'link.txt'));
    fs.symlinkSync(tmp, path.join(workspace, 'dirlink'), 'dir');
  } catch {
    t.skip('symlinks not permitted on this system');
    return;
  }
  for (const p of ['link.txt', 'dirlink/pwned.txt']) {
    const agent = agentWith(
      [toolCall('c1', 'write_file', { path: p, content: 'PWNED' }), finalText('refused')],
      approveAll
    );
    await agent.send('x');
    assert.match(toolResults(agent)[0].content, /^Error:/, `${p} should be refused`);
  }
  assert.equal(fs.readFileSync(path.join(tmp, 'secret.txt'), 'utf8'), 'TOP SECRET');
  assert.ok(!fs.existsSync(path.join(tmp, 'pwned.txt')));
});

test('writing over a directory and oversized content are refused', async () => {
  fs.mkdirSync(path.join(workspace, 'folder'));
  let agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'folder', content: 'x' }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /is a directory/);

  agent = agentWith(
    [toolCall('c1', 'write_file', { path: 'big.txt', content: 'a'.repeat(200001) }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /too large/);
  assert.ok(!fs.existsSync(path.join(workspace, 'big.txt')));
});

test('read tools reject ":" paths too', async () => {
  const agent = agentWith(
    [toolCall('c1', 'read_file', { path: 'notes.txt:stream' }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /":" are not allowed/);
});

// ── run_shell ───────────────────────────────────────────────────────

const NODE = `node -e`;

test('run_shell runs an approved command in the workspace and returns output', async () => {
  const agent = agentWith(
    [
      toolCall('c1', 'run_shell', { command: `${NODE} "console.log(process.cwd())"` }),
      finalText('ok'),
    ],
    approveAll
  );
  await agent.send('x');
  const result = toolResults(agent)[0].content;
  assert.match(result, /^exit code: 0/);
  assert.ok(result.includes(fs.realpathSync(workspace)), `cwd should be the workspace: ${result}`);
});

test('run_shell reports non-zero exit codes', async () => {
  const agent = agentWith(
    [toolCall('c1', 'run_shell', { command: `${NODE} "process.exit(3)"` }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /^exit code: 3/);
});

test('run_shell denied never executes the command', async () => {
  const marker = path.join(workspace, 'marker.txt');
  const agent = agentWith(
    [
      toolCall('c1', 'run_shell', {
        command: `${NODE} "require('fs').writeFileSync('marker.txt','ran')"`,
      }),
      finalText('ok'),
    ],
    denyAll
  );
  await agent.send('x');
  assert.ok(!fs.existsSync(marker));
  assert.match(toolResults(agent)[0].content, /user denied/);
});

test('run_shell approval prompt shows the exact command', async () => {
  const requests = [];
  const agent = agentWith(
    [toolCall('c1', 'run_shell', { command: 'echo hello-world' }), finalText('ok')],
    async (req) => (requests.push(req), false)
  );
  await agent.send('x');
  assert.match(requests[0].summary, /echo hello-world/);
  assert.equal(requests[0].tool, 'run_shell');
});

test('run_shell kills a command that exceeds the timeout', async () => {
  process.env.ATLAS_SHELL_TIMEOUT_MS = '600';
  const agent = agentWith(
    [toolCall('c1', 'run_shell', { command: `${NODE} "setTimeout(()=>{},20000)"` }), finalText('ok')],
    approveAll
  );
  const start = Date.now();
  await agent.send('x');
  assert.ok(Date.now() - start < 8000, 'should return long before the 20s command ends');
  assert.match(toolResults(agent)[0].content, /timed out after 0\.6s/);
});

test('run_shell output is capped', async () => {
  const agent = agentWith(
    [toolCall('c1', 'run_shell', { command: `${NODE} "console.log('a'.repeat(50000))"` }), finalText('ok')],
    approveAll
  );
  await agent.send('x');
  const result = toolResults(agent)[0].content;
  assert.match(result, /output truncated at 10000 characters/);
  assert.ok(result.length < 10200);
});

test('run_shell does not leak API keys to commands', async () => {
  process.env.GEMINI_API_KEY = 'SECRET-GEMINI';
  process.env.OPENROUTER_API_KEY = 'SECRET-OPENROUTER';
  process.env.MY_SERVICE_TOKEN = 'SECRET-TOKEN';
  try {
    const agent = agentWith(
      [
        toolCall('c1', 'run_shell', {
          command: `${NODE} "console.log(JSON.stringify(Object.values(process.env)))"`,
        }),
        finalText('ok'),
      ],
      approveAll
    );
    await agent.send('x');
    const result = toolResults(agent)[0].content;
    assert.ok(!result.includes('SECRET-'), 'a secret leaked into the shell environment');
    assert.match(result, /exit code: 0/);
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.MY_SERVICE_TOKEN;
  }
});

test('empty or invalid shell commands are refused without asking', async () => {
  let asked = false;
  const agent = agentWith(
    [toolCall('c1', 'run_shell', { command: '   ' }), finalText('ok')],
    async () => ((asked = true), true)
  );
  await agent.send('x');
  assert.match(toolResults(agent)[0].content, /^Error:/);
  assert.equal(asked, false);
});

// ── events ──────────────────────────────────────────────────────────

test('approval events are emitted around the prompt', async () => {
  const seen = [];
  const handlers = {
    state: (s) => seen.push(`state:${s}`),
    approval_request: ({ tool }) => seen.push(`request:${tool}`),
    approval_result: ({ approved }) => seen.push(`result:${approved}`),
  };
  for (const [e, h] of Object.entries(handlers)) bus.on(e, h);
  try {
    const agent = agentWith(
      [toolCall('c1', 'write_file', { path: 'a.txt', content: 'x' }), finalText('ok')],
      approveAll
    );
    await agent.send('x');
  } finally {
    for (const [e, h] of Object.entries(handlers)) bus.off(e, h);
  }
  const i = seen.indexOf('state:awaiting_approval');
  assert.ok(i >= 0, 'awaiting_approval state missing');
  assert.deepEqual(seen.slice(i, i + 4), [
    'state:awaiting_approval',
    'request:write_file',
    'result:true',
    'state:tool_running',
  ]);
});

test('read-only tools never ask for approval', async () => {
  fs.writeFileSync(path.join(workspace, 'n.txt'), 'x');
  let asked = false;
  const agent = agentWith(
    [toolCall('c1', 'read_file', { path: 'n.txt' }), finalText('ok')],
    async () => ((asked = true), true)
  );
  await agent.send('x');
  assert.equal(asked, false);
});
