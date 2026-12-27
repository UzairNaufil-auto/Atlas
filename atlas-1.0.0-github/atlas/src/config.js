import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenAI from 'openai';

// The installed app takes keys from its setup window, never from a .env file.
if (!process.env.ATLAS_PACKAGED) dotenv.config();

const here = path.dirname(fileURLToPath(import.meta.url));

export const APP_ROOT = path.resolve(here, '..');

// Where chat_history/, memory/, skills/ and settings.json live: the project folder
// (not the workspace, so the file tools cannot touch them). Tests override with ATLAS_HOME.
export function getHome() {
  return process.env.ATLAS_HOME ? path.resolve(process.env.ATLAS_HOME) : APP_ROOT;
}

export const defaultWorkspace = () => process.env.ATLAS_DEFAULT_WORKSPACE || path.join(APP_ROOT, 'workspace');
export const settingsFile = () => path.join(getHome(), 'settings.json');

export function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

// The folder the file and shell tools work in. Read at call time.
export function getWorkspace() {
  if (process.env.ATLAS_WORKSPACE) return path.resolve(process.env.ATLAS_WORKSPACE);
  const saved = readSettings().workspace;
  // A folder that has gone (renamed, drive unplugged) falls back to the default.
  if (typeof saved === 'string' && fs.existsSync(saved)) return saved;
  return defaultWorkspace();
}

// Auto-compaction: when a request reaches COMPACT_AT of this many tokens, older
// turns are summarised. The full chat stays on disk.
export function getContextLimit() {
  return Number(process.env.ATLAS_CONTEXT_TOKENS) || 50000;
}
export const COMPACT_AT = 0.7;
export const KEEP_TURNS = 3; // latest user turns kept word for word

// Limits for the shell and write tools. Read at call time so tests can override.
export function getShellTimeoutMs() {
  return Number(process.env.ATLAS_SHELL_TIMEOUT_MS) || 30000;
}
export const SHELL_MAX_OUTPUT = 10000; // characters returned to the model
export const WRITE_MAX_CHARS = 200000;

// Environment passed to shell commands: everything except API keys, so a
// command (or a prompt-injected one) cannot print your secrets.
export function shellEnv() {
  const env = {};
  const keyVars = new Set(Object.values(PROVIDERS).map((p) => p.keyEnv));
  for (const [k, v] of Object.entries(process.env)) {
    if (keyVars.has(k) || /(_API_KEY|_SECRET|_TOKEN|_PASSWORD)$/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

// Google sometimes returns errors as a one-element JSON array ([{"error": ...}]),
// which the OpenAI SDK cannot read (it reports "no body"). Unwrap it so the real
// message is shown.
export function unwrapErrorArrays(baseFetch = (...a) => globalThis.fetch(...a)) {
  return async (...args) => {
    const res = await baseFetch(...args);
    if (res.ok) return res;
    const text = await res.text();
    let body = text;
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed) && parsed.length === 1) body = JSON.stringify(parsed[0]);
    } catch {
      // not JSON: pass through unchanged
    }
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  };
}

// Both providers speak the OpenAI chat-completions format.
// Model names change over time: override via env vars or /model if one is rejected.
export const PROVIDERS = {
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    label: 'Google Gemini',
    help: 'Create a key at aistudio.google.com',
    keyEnv: 'GEMINI_API_KEY',
    modelEnv: 'GEMINI_MODEL',
    defaultModel: 'gemini-3.5-flash-lite',
  },
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    label: 'OpenRouter',
    help: 'Create a key at openrouter.ai/keys',
    keyEnv: 'OPENROUTER_API_KEY',
    modelEnv: 'OPENROUTER_MODEL',
    defaultModel: 'google/gemini-2.5-flash',
  },
  custom: {
    label: 'Other (OpenAI-compatible server)',
    help: 'Enter the server address, key and model name from your provider',
    baseURL: '',
    keyEnv: 'CUSTOM_API_KEY',
    modelEnv: 'CUSTOM_MODEL',
    defaultModel: '',
  },
};

export const DEFAULT_PROVIDER = process.env.ATLAS_PROVIDER || 'gemini';
export const defaultProvider = () => readSettings().provider || DEFAULT_PROVIDER;

// Returns { name, model, client }. Throws a readable Error if the name or key is bad.
export function makeProvider(name, typed = {}) {
  const preset = PROVIDERS[name];
  if (!preset) {
    throw new Error(
      `Unknown provider "${name}". Available: ${Object.keys(PROVIDERS).join(', ')}`
    );
  }
  const apiKey = typed.apiKey || process.env[preset.keyEnv];
  if (!apiKey) {
    throw new Error(
      `Missing ${preset.keyEnv}. Copy .env.example to .env and add your key.`
    );
  }
  const saved = readSettings();
  const model =
    typed.model || process.env[preset.modelEnv] || (saved.provider === name && saved.model) || preset.defaultModel;
  const baseURL = typed.baseURL || preset.baseURL || saved.baseURL;
  if (!model || !baseURL) throw new Error('Enter the server address and model name in Settings.');
  return {
    name,
    model,
    // Use Node's built-in fetch: the SDK's bundled node-fetch can fail with
    // "Premature close" on newer Node versions and hides the real error body.
    client: new OpenAI({ apiKey, baseURL, fetch: unwrapErrorArrays() }),
  };
}
