// MCP servers: separate programs that give Atlas more tools (a browser, for
// example). They run with your full user rights, outside the workspace limits, so
// each one is confirmed before it first starts and every tool call asks first.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getHome, getWorkspace, readSettings, settingsFile, shellEnv } from './config.js';
import { setExternalTools } from './tools/index.js';
import { untrusted } from './tools/web.js';

export const configFile = () => path.join(getHome(), 'mcp.json');
export const PLAYWRIGHT = {
  command: 'atlas:playwright', // the copy that ships with Atlas, so Node.js is not needed
  args: ['--browser', process.platform === 'win32' ? 'msedge' : 'chrome', '--isolated'],
};
// These can run code or send your files away: they ask even when a server is trusted.
const ALWAYS_ASK = /evaluate|run_code|upload|install|drop/i;

const running = new Map(); // name -> { client, tools }
const status = new Map(); // name -> text
const trusted = new Set(); // until Atlas closes

export function readConfig() {
  let raw;
  try {
    raw = fs.readFileSync(configFile(), 'utf8');
  } catch {
    return {};
  }
  const servers = JSON.parse(raw.replace(/^\uFEFF/, '')).mcpServers ?? {};
  for (const [name, s] of Object.entries(servers)) {
    if (!/^[A-Za-z0-9-]{1,20}$/.test(name)) throw new Error(`mcp.json: "${name}" must be letters, digits or - (20 at most).`);
    if (typeof s?.command !== 'string' || !Array.isArray(s.args ?? [])) {
      throw new Error(`mcp.json: "${name}" needs "command" and a list of "args" (only local servers are supported).`);
    }
  }
  return servers;
}

export function writeConfig(servers) {
  fs.writeFileSync(configFile(), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
}

function launch(server) {
  if (server.command !== 'atlas:playwright') return { command: server.command, args: server.args ?? [], env: {} };
  const pkg = createRequire(import.meta.url).resolve('@playwright/mcp/package.json');
  return {
    command: process.execPath,
    args: [path.join(path.dirname(pkg), 'cli.js'), ...(server.args ?? [])],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

const fingerprint = (s) => crypto.createHash('sha256').update(JSON.stringify([s.command, s.args ?? [], s.env ?? {}])).digest('hex');

// Removes schema keywords that some providers reject.
export function cleanSchema(node) {
  if (Array.isArray(node)) return node.map(cleanSchema);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (['$schema', '$id', 'additionalProperties', 'default', 'format', 'exclusiveMinimum', 'exclusiveMaximum', 'propertyNames'].includes(key)) continue;
    // Under "properties" the keys are argument names, which must all be kept.
    out[key] = key === 'properties' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanSchema(v)])) : cleanSchema(value);
  }
  return out;
}

function wrap(server, client, tool) {
  const name = `mcp__${server}__${tool.name}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return {
    requiresApproval: true,
    trusted: () => trusted.has(server) && !ALWAYS_ASK.test(tool.name),
    schema: {
      type: 'function',
      function: {
        name,
        description: String(tool.description || tool.name).slice(0, 600),
        parameters: cleanSchema(tool.inputSchema ?? { type: 'object', properties: {} }),
      },
    },
    describe: (args) => `${server}: ${tool.name}\n${JSON.stringify(args, null, 2).slice(0, 1500)}`,
    async handler(args, { signal } = {}) {
      const result = await client.callTool({ name: tool.name, arguments: args }, undefined, { signal, timeout: 60000 });
      const parts = result.content ?? [];
      const text = parts.map((p) => (p.type === 'text' ? p.text : p.type === 'image' ? '[screenshot attached]' : `[${p.type}]`)).join('\n');
      if (result.isError) throw new Error(text.slice(0, 2000));
      return {
        text: untrusted(`the ${server} server`, text.length > 12000 ? `${text.slice(0, 12000)}\n[truncated]` : text),
        images: parts.filter((p) => p.type === 'image').map((p) => `data:${p.mimeType};base64,${p.data}`),
      };
    },
  };
}

const publish = () => setExternalTools([...running.values()].flatMap((s) => s.tools));

export async function stopAll() {
  const old = [...running.values()];
  running.clear();
  publish();
  await Promise.allSettled(old.map((s) => s.client.close()));
}

// confirm(name, server) is asked once for each new or changed server.
export async function startAll({ confirm }) {
  await stopAll();
  status.clear();
  for (const [name, server] of Object.entries(readConfig())) {
    const settings = readSettings();
    const print = fingerprint(server);
    if (settings.mcpApproved?.[name] !== print) {
      if (!(await confirm(name, server))) {
        status.set(name, 'not allowed');
        continue;
      }
      const approved = { ...readSettings().mcpApproved, [name]: print };
      fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), mcpApproved: approved }, null, 2));
    }
    const client = new Client({ name: 'atlas', version: '1.0.0' });
    let log = '';
    try {
      const run = launch(server);
      const transport = new StdioClientTransport({
        command: run.command,
        args: run.args,
        env: { ...shellEnv(), ...run.env, ...server.env }, // your API keys are left out
        cwd: getWorkspace(),
        stderr: 'pipe',
      });
      transport.stderr?.on('data', (d) => (log = (log + d).slice(-400)));
      fs.mkdirSync(getWorkspace(), { recursive: true });
      await client.connect(transport, { timeout: 180000 }); // the first start may download it
      const { tools } = await client.listTools();
      running.set(name, { client, tools: tools.map((t) => wrap(name, client, t)) });
      status.set(name, `${tools.length} tools`);
    } catch (err) {
      await client.close().catch(() => {});
      status.set(name, `failed: ${err.message} ${log.trim()}`.slice(0, 500));
    }
    publish();
  }
}

export function setTrust(name, on) {
  if (on) trusted.add(name);
  else trusted.delete(name);
}

export function list() {
  let names;
  try {
    names = Object.keys(readConfig());
  } catch (err) {
    return { error: err.message, servers: [] };
  }
  return { servers: names.map((name) => ({ name, status: status.get(name) ?? 'not started', trusted: trusted.has(name) })) };
}
