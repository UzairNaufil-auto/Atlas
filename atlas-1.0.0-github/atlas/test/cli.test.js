import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runCli(input, env = {}) {
  // A throwaway home, so tests never touch your real memory or chats.
  const home = env.ATLAS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-cli-'));
  const cleanEnv = { ...process.env, GEMINI_API_KEY: '', OPENROUTER_API_KEY: '', ATLAS_HOME: home, ...env };
  return spawnSync('node', ['src/index.js'], { cwd: root, input, env: cleanEnv, encoding: 'utf8' });
}

test('CLI with no keys: readable message, no stack trace, clean exit', () => {
  const r = runCli('hello\n/provider\n/provider nope\n/help\n/exit\n');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Missing GEMINI_API_KEY/);
  assert.match(r.stdout, /No provider is configured/);
  assert.match(r.stdout, /Unknown provider "nope"/);
  assert.match(r.stdout, /\/clear/);
  assert.ok(!/\n\s+at .*\(.*:\d+:\d+\)/.test(r.stdout + r.stderr), 'stack trace leaked');
});

test('CLI picks up a key and reports provider and model', () => {
  const r = runCli('/exit\n', { GEMINI_API_KEY: 'x' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Provider: gemini\s+Model: /);
});

test('CLI switches provider and model at runtime', () => {
  const r = runCli('/provider openrouter\n/model some/model\n/exit\n', {
    GEMINI_API_KEY: 'x',
    OPENROUTER_API_KEY: 'y',
  });
  assert.match(r.stdout, /Provider: openrouter/);
  assert.match(r.stdout, /Model: some\/model/);
});

test('failed /provider switch keeps the previous provider', () => {
  const r = runCli('/provider openrouter\n/provider\n/exit\n', { GEMINI_API_KEY: 'x' });
  assert.match(r.stdout, /Missing OPENROUTER_API_KEY/);
  assert.match(r.stdout, /Current: gemini/);
});

test('setup saves answers, /memory shows them and /forget removes a line', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-setup-'));
  const answers = ['Sam', 'Sam', '', 'class 10', 'chess', 'tutor', 'formal', 'short'].join('\n');
  const r = runCli(`${answers}\n/memory\n/forget chess\ny\n/memory\n/exit\n`, {
    ATLAS_HOME: home,
    ATLAS_FORCE_SETUP: '1',
  });
  assert.equal(r.status, 0, r.stderr);
  const user = fs.readFileSync(path.join(home, 'memory', 'USER.md'), 'utf8');
  assert.match(user, /- Name: Sam/);
  assert.ok(!user.includes('Age'), 'skipped question must not be saved');
  assert.ok(!user.includes('chess'), 'forgotten line must be gone');
  assert.match(r.stdout, /Atlas is to the user: tutor/);
  fs.rmSync(home, { recursive: true, force: true });
});
