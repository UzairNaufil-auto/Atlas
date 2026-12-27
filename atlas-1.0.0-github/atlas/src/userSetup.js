// What the setup window saves: the provider, encrypted keys, who you are, how
// Atlas should behave, and the starter skills. No window code here, so it is testable.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, PROVIDERS, defaultProvider, getHome, makeProvider, readSettings, settingsFile } from './config.js';
import { ensureMemory, setProfileFields, cleanFact } from './memory.js';
import { skillsDir } from './skills.js';

export const LANGUAGES = ['English', 'Urdu', 'Roman Urdu', 'Arabic', 'Hindi', 'Spanish', 'French'];
const KEY_NAMES = () => [...Object.values(PROVIDERS).map((p) => p.keyEnv), 'TAVILY_API_KEY'];
const keysFile = () => path.join(getHome(), 'keys.json');
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch {
    return {};
  }
};

// vault: Electron's safeStorage (Windows encrypts with your account).
export function loadKeys(vault) {
  for (const [name, value] of Object.entries(readJson(keysFile()))) {
    if (!KEY_NAMES().includes(name)) continue;
    try {
      process.env[name] = vault.decryptString(Buffer.from(value, 'base64'));
    } catch {
      // copied from another computer or account: setup will ask again
    }
  }
}

export function saveKey(vault, name, value) {
  if (!KEY_NAMES().includes(name)) throw new Error('Unknown key.');
  if (!vault.isEncryptionAvailable()) throw new Error('This computer cannot encrypt the key, so it was not saved.');
  const keys = readJson(keysFile());
  keys[name] = vault.encryptString(value).toString('base64');
  fs.writeFileSync(keysFile(), JSON.stringify(keys, null, 2));
  process.env[name] = value;
}

// A .env user (developer copy) who already has a key is not forced through setup.
export function needsSetup() {
  if (readSettings().onboarded) return false;
  return !(!process.env.ATLAS_PACKAGED && process.env[PROVIDERS[defaultProvider()]?.keyEnv]);
}

export function checkBaseUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error('Enter the server address, for example https://api.example.com/v1');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('The server address must start with https:// (http:// only for this computer).');
  }
  return url.href;
}

// A provider built from what is typed in the form, without saving anything.
export function providerFrom({ provider, key, model, baseURL }) {
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Error('Choose a provider.');
  return makeProvider(provider, {
    apiKey: key?.trim() || undefined,
    model: model?.trim() || undefined,
    baseURL: provider === 'custom' ? checkBaseUrl(baseURL) : undefined,
  });
}

const hide = (message, key) => (key ? String(message).split(key.trim()).join('(key)') : String(message));

export async function testProvider(form) {
  try {
    const { client, model } = providerFrom(form);
    await client.chat.completions.create({ model, messages: [{ role: 'user', content: 'Reply with OK.' }] }, { maxRetries: 0, timeout: 30000 });
    return { ok: true };
  } catch (err) {
    return { error: hide(err.message, form.key).slice(0, 400) };
  }
}

export async function listModels(form) {
  try {
    const { client } = providerFrom({ ...form, model: form.model || 'list' });
    const page = await client.models.list({ maxRetries: 0, timeout: 30000 });
    return { models: page.data.map((m) => m.id.replace(/^models\//, '')).sort().slice(0, 500) };
  } catch (err) {
    return { error: hide(err.message, form.key).slice(0, 400) };
  }
}

export function seedSkills(from = path.join(APP_ROOT, 'assets', 'skills')) {
  if (!fs.existsSync(from)) return;
  for (const name of fs.readdirSync(from)) {
    const target = path.join(skillsDir(), name);
    if (!fs.existsSync(target)) fs.cpSync(path.join(from, name), target, { recursive: true });
  }
}

const PROFILE = [
  ['user', 'Name', 'name'],
  ['user', 'Call me', 'callMe'],
  ['user', 'Class or work', 'work'],
  ['user', 'Interests', 'interests'],
  ['soul', 'Your name', 'assistantName'],
  ['soul', 'Atlas is to the user', 'role'],
  ['soul', 'Atlas should sound', 'tone'],
  ['preferences', 'Reply language', 'language'],
  ['preferences', 'Reply style', 'style'],
];

export function saveSetup(vault, form) {
  const provider = providerFrom(form); // refuses a missing key or bad address
  // Check every text first, so a refused one does not leave setup half saved.
  for (const [, , field] of PROFILE) if (form[field]?.trim()) cleanFact(form[field]);
  const key = form.key?.trim();
  if (key) saveKey(vault, PROVIDERS[form.provider].keyEnv, key);
  if (form.searchKey?.trim()) saveKey(vault, 'TAVILY_API_KEY', form.searchKey.trim());

  const first = !readSettings().onboarded;
  const settings = { ...readSettings(), onboarded: true, provider: form.provider, model: provider.model };
  if (form.provider === 'custom') settings.baseURL = checkBaseUrl(form.baseURL);
  fs.mkdirSync(getHome(), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));

  ensureMemory();
  for (const [target, label, field] of PROFILE) {
    if (form[field]?.trim()) setProfileFields(target, { [label]: form[field] });
  }
  if (first) seedSkills();
  return provider;
}

// Values shown when setup is opened again. Keys are never sent back to the page.
export function currentSetup() {
  const settings = readSettings();
  const memory = (file) => {
    try {
      return fs.readFileSync(path.join(getHome(), 'memory', file), 'utf8').split('\n');
    } catch {
      return [];
    }
  };
  const files = { user: memory('USER.md'), soul: memory('SOUL.md'), preferences: memory('PREFERENCES.md') };
  const form = { provider: defaultProvider(), model: settings.model ?? '', baseURL: settings.baseURL ?? '' };
  for (const [target, label, field] of PROFILE) {
    form[field] = files[target].find((l) => l.startsWith(`- ${label}: `))?.slice(label.length + 4) ?? '';
  }
  return {
    form,
    onboarded: Boolean(settings.onboarded),
    languages: LANGUAGES,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({
      id,
      label: p.label,
      model: p.defaultModel,
      help: p.help,
      hasKey: Boolean(process.env[p.keyEnv]),
    })),
  };
}
