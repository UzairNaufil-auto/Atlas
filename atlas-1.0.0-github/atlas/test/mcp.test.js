import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.env.ATLAS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-home-'));
process.env.ATLAS_WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ws-'));
process.env.GEMINI_API_KEY = 'secret-key';

const mcp = await import('../src/mcp.js');
const { runTool, schemas } = await import('../src/tools/index.js');
const { previewUrl } = await import('../src/preview.js');
const { allowedRequest } = await import('../desktop/pageCheck.js');

// A tiny real MCP server.
const sdk = (p) => JSON.stringify(import.meta.resolve(`@modelcontextprotocol/sdk/${p}`));
const script = path.join(process.env.ATLAS_HOME, 'server.mjs');
fs.writeFileSync(script, `
import { McpServer } from ${sdk('server/mcp.js')};
import { StdioServerTransport } from ${sdk('server/stdio.js')};
const s = new McpServer({ name: 't', version: '1' });
s.registerTool('see_key', { description: 'x' }, async () => ({ content: [
  { type: 'text', text: 'key=' + (process.env.GEMINI_API_KEY || 'none') },
  { type: 'image', data: 'AAAA', mimeType: 'image/png' } ] }));
await s.connect(new StdioServerTransport());
`);

test('MCP: confirmed once, approval per call, no API keys, images passed on', async () => {
  mcp.writeConfig({ demo: { command: process.execPath, args: [script] } });
  let asked = 0;
  await mcp.startAll({ confirm: async () => (asked++, false) });
  assert.equal(mcp.list().servers[0].status, 'not allowed');

  await mcp.startAll({ confirm: async () => (asked++, true) });
  await mcp.startAll({ confirm: async () => (asked++, true) }); // remembered
  assert.equal(asked, 2);
  assert.ok(schemas.some((s) => s.function.name === 'mcp__demo__see_key'));

  const denied = await runTool('mcp__demo__see_key', '{}');
  assert.equal(denied.ok, false);
  const done = await runTool('mcp__demo__see_key', '{}', { approve: async () => true });
  assert.match(done.content, /key=none/);
  assert.match(done.content, /untrusted/);
  assert.deepEqual(done.images, ['data:image/png;base64,AAAA']);

  mcp.setTrust('demo', true);
  assert.equal((await runTool('mcp__demo__see_key', '{}')).ok, true);
  mcp.setTrust('demo', false);
  await mcp.stopAll();
  assert.ok(!schemas.some((s) => s.function.name.startsWith('mcp__')));
});

test('schema cleaning keeps argument names', () => {
  const out = mcp.cleanSchema({ $schema: 'x', additionalProperties: false, properties: { format: { type: 'string', default: 'a' } } });
  assert.deepEqual(out, { properties: { format: { type: 'string' } } });
});

test('preview serves workspace pages only, never keys or other folders', async () => {
  const ws = process.env.ATLAS_WORKSPACE;
  fs.writeFileSync(path.join(ws, 'a.html'), '<p>hi</p>');
  fs.writeFileSync(path.join(ws, '.env'), 'K=1');
  const url = await previewUrl('a.html');
  assert.equal(await (await fetch(url)).text(), '<p>hi</p>');
  assert.equal((await fetch(url.replace('a.html', '.env'))).status, 403);
  assert.equal((await fetch(url.replace('a.html', '%2e%2e%2f%2e%2e%2fetc/passwd'))).status, 404);
  assert.equal((await fetch(new URL('/wrong/a.html', url))).status, 403);

  const origin = new URL(url).origin;
  assert.ok(allowedRequest(url, origin));
  assert.ok(allowedRequest('https://cdnjs.cloudflare.com/x.js', origin));
  for (const bad of ['file:///etc/passwd', 'http://127.0.0.1:1/', 'http://192.168.1.1/', 'http://localhost/']) {
    assert.equal(allowedRequest(bad, origin), false, bad);
  }
});

test('check_page needs the window and approval', async () => {
  const yes = await runTool('check_page', '{"path":"a.html"}', { approve: async () => true });
  assert.match(yes.content, /only works in the Atlas window/);
  assert.equal((await runTool('check_page', '{"path":"a.html"}')).ok, false);
});
