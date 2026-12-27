import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ATLAS_PACKAGED = '1';
process.env.ATLAS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-setup-'));
for (const k of ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'CUSTOM_API_KEY']) delete process.env[k];

const setup = await import('../src/userSetup.js');
const { listSkills } = await import('../src/skills.js');
const { shellEnv } = await import('../src/config.js');
const file = (name) => fs.readFileSync(path.join(process.env.ATLAS_HOME, name), 'utf8');
// Stands in for Windows encryption.
const vault = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from([...Buffer.from(s)].map((b) => b ^ 90)),
  decryptString: (b) => Buffer.from([...b].map((x) => x ^ 90)).toString(),
};

test('a fresh install asks for setup, then saves it with the key encrypted', () => {
  assert.equal(setup.needsSetup(), true);
  assert.throws(() => setup.saveSetup(vault, { provider: 'gemini' }), /Missing/);
  const form = { provider: 'gemini', key: 'test-key-123456', name: 'Sam', language: 'Urdu', assistantName: 'Nova' };
  setup.saveSetup(vault, form);
  assert.equal(setup.needsSetup(), false);
  assert.ok(!file('keys.json').includes('test-key') && !file('settings.json').includes('test-key'));
  assert.match(file('memory/USER.md'), /Name: Sam/);
  assert.match(file('memory/PREFERENCES.md'), /Reply language: Urdu/);
  assert.match(file('memory/SOUL.md'), /Your name: Nova/);
  assert.equal(listSkills().length, 5);
  assert.equal(shellEnv().GEMINI_API_KEY, undefined);

  delete process.env.GEMINI_API_KEY;
  setup.loadKeys(vault);
  assert.equal(process.env.GEMINI_API_KEY, 'test-key-123456');
  const again = setup.currentSetup();
  assert.equal(again.form.name, 'Sam');
  assert.ok(!JSON.stringify(again).includes('test-key'));
});

test('a refused answer saves nothing; a custom server must be safe', () => {
  const before = file('settings.json');
  assert.throws(() => setup.saveSetup(vault, { provider: 'openrouter', key: 'k', name: 'password: hunter2' }));
  assert.equal(file('settings.json'), before);
  assert.throws(() => setup.checkBaseUrl('http://example.com/v1'), /https/);
  assert.equal(setup.checkBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
});
