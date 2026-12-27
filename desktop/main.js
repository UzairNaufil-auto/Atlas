import './boot.js';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, safeStorage, shell } from 'electron';
import { createNotifier } from './notify.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createChat, clipArgs } from '../src/chat.js';
import { bus } from '../src/events.js';
import { defaultProvider, getWorkspace, makeProvider } from '../src/config.js';
import { setWorkspace } from '../src/workspace.js';
import { resolveSafe } from '../src/tools/sandbox.js';
import * as history from '../src/undo.js';
import * as skills from '../src/skills.js';
import * as sessions from '../src/sessions.js';
import * as mcp from '../src/mcp.js';
import * as setup from '../src/userSetup.js';
import { createPageChecker } from './pageCheck.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, 'renderer', 'index.html');
const setupPage = path.join(here, 'renderer', 'setup.html');
const chat = createChat();
let win = null;
let busy = false;
let providerError = '';

function useSavedProvider() {
  try {
    chat.agent.setProvider(makeProvider(defaultProvider()));
    providerError = '';
  } catch (err) {
    providerError = err.message;
  }
}

const emit = (type, data = {}) => {
  if (win && !win.isDestroyed()) win.webContents.send('atlas:event', { type, ...data });
};

// Windows needs an application id before it will show notifications.
if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? 'com.uzubuildz.atlas' : process.execPath);
const { notify, clear: clearNotice } = createNotifier({ getWindow: () => win, Notification });

// ── Approvals: every request gets its own id; only an explicit true approves. ──
const pending = new Map();
let nextId = 1;
const forms = new Map(); // open question forms
function denyAll() {
  clearNotice();
  for (const resolve of pending.values()) resolve(false);
  pending.clear();
  for (const resolve of forms.values()) resolve(null);
  forms.clear();
}
chat.agent.setAsker((form) => {
  if (!win || win.isDestroyed()) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = nextId++;
    forms.set(id, resolve);
    emit('questions', { id, form });
    notify('Atlas has questions for you', 'Open Atlas to answer them.');
  });
});
chat.agent.setApprover(({ tool, summary }) => {
  if (!win || win.isDestroyed()) return Promise.resolve(false);
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    emit('approval', { id, tool, summary });
    notify('Atlas needs your permission', `It wants to use ${tool}. Open Atlas to decide.`);
  });
});

chat.agent.pageChecker = createPageChecker({ BrowserWindow });
bus.on('images_refused', () => emit('notice', { text: 'This model did not accept screenshots.' }));

bus.on('state', (state) => emit('state', { state }));
bus.on('tool_start', ({ id, name, args }) => emit('tool', { id, name, args: clipArgs(args) }));
bus.on('tool_end', ({ id, ok, result }) => emit('tool_done', { id, ok, result }));
bus.on('plan', ({ steps }) => emit('plan', { steps }));
bus.on('retry', ({ seconds, attempt }) => emit('notice', { text: `Temporary error. Retry ${attempt} in ${seconds}s…` }));
for (const type of ['shell_start', 'shell_output', 'shell_end']) bus.on(type, (data) => emit(type, data));
bus.on('compact_start', () => emit('notice', { text: 'Compacting older messages…' }));
bus.on('save_error', ({ error }) => emit('notice', { text: `Could not save the chat: ${error}` }));

// Only our own page may call into Atlas.
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.senderFrame?.url !== pathToFileURL(page).href) throw new Error('refused');
    return fn(...args);
  });
}

// What the window shows: messages, plus one line per tool call with its result.
function visible(history) {
  const results = new Map(history.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, String(m.content)]));
  const items = [];
  history.forEach((m, index) => {
    if (m.role === 'user') items.push({ role: 'user', content: m.content, index });
    if (m.role !== 'assistant') return;
    if (m.content) items.push({ role: 'assistant', content: m.content });
    for (const call of m.tool_calls || []) {
      const result = results.get(call.id) ?? '';
      items.push({
        role: 'tool',
        id: call.id,
        name: call.function.name,
        args: clipArgs(call.function.arguments || ''),
        result: result.slice(0, 4000),
        ok: !/^(Error:|The user denied|Stopped by the user)/.test(result),
      });
    }
  });
  return items;
}

handle('atlas:info', () => ({
  messages: visible(chat.agent.history),
  model: chat.agent.provider?.model ?? '',
  error: providerError,
  title: chat.session?.title ?? '',
  workspace: getWorkspace(),
}));

async function run(turn) {
  if (busy) return { error: 'Atlas is still working.' };
  busy = true;
  try {
    const { text: reply, isFirst, index } = await turn();
    if (isFirst) {
      // Name the chat in the background so the reply is not held up.
      chat.name().then(
        () => emit('title', { title: chat.session?.title ?? '' }),
        () => {}
      );
    }
    return { reply, index, title: chat.session?.title ?? '' };
  } catch (err) {
    const cause = err.cause?.message ? ` (cause: ${err.cause.message})` : '';
    return { error: `${err.message}${cause}` };
  } finally {
    busy = false;
  }
}

const isText = (text) => typeof text === 'string' && text.trim();

handle('atlas:send', (text) => (isText(text) ? run(() => chat.send(text.trim())) : { error: 'Empty message.' }));

handle('atlas:edit', async (index, text) => {
  if (!isText(text) || !Number.isInteger(index)) return { error: 'Empty message.' };
  const result = await run(() => chat.edit(index, text.trim()));
  return { ...result, messages: visible(chat.agent.history) };
});

handle('atlas:stop', () => {
  chat.agent.stop(); // first, so a pending approval cannot go on to run
  denyAll();
});

handle('atlas:new', () => {
  if (busy) return false;
  chat.reset();
  return true;
});

handle('atlas:chats', () => sessions.listSessions().slice(0, 50));

handle('atlas:resume', (file) => {
  if (busy) return { error: 'Atlas is still working.' };
  // Only files that are really in the list can be opened.
  if (!sessions.listSessions().some((s) => s.file === file)) return { error: 'Chat not found.' };
  try {
    const data = chat.resume(file);
    return { title: data.title, messages: visible(data.history) };
  } catch (err) {
    return { error: err.message };
  }
});

// The folder is only ever chosen in the system dialog, never sent by the page.
handle('atlas:pickWorkspace', async (useDefault) => {
  if (busy) return { error: 'Stop Atlas before changing the folder.' };
  try {
    if (useDefault === true) setWorkspace(null);
    else {
      const picked = await dialog.showOpenDialog(win, {
        title: 'Choose the folder Atlas works in',
        properties: ['openDirectory'],
      });
      if (!picked.canceled && picked.filePaths[0]) setWorkspace(picked.filePaths[0]);
    }
    return { workspace: getWorkspace() };
  } catch (err) {
    return { error: err.message };
  }
});

// ── Side panel: a read-only view of the workspace, and undo. ──
handle('atlas:list', (rel) => {
  try {
    const entries = fs
      .readdirSync(resolveSafe(rel || '.'), { withFileTypes: true })
      .filter((e) => e.name !== '.gitkeep')
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
    return { entries: entries.slice(0, 500), more: Math.max(0, entries.length - 500) };
  } catch (err) {
    return { error: err.message };
  }
});

handle('atlas:preview', (rel) => {
  try {
    const file = resolveSafe(rel);
    const size = fs.statSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, 100000));
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buffer, 0, buffer.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (buffer.includes(0)) return { text: '(not a text file)' };
    return { text: buffer.toString('utf8') + (size > buffer.length ? '\n… (only the start is shown)' : '') };
  } catch (err) {
    return { error: err.message };
  }
});

handle('atlas:openWorkspace', () => shell.openPath(getWorkspace()));

handle('atlas:undo', async () => {
  if (busy) return { error: 'Stop Atlas before undoing.' };
  try {
    const last = history.lastChange();
    if (!last) return { text: 'Nothing to undo.' };
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', 'Undo'],
      defaultId: 0,
      cancelId: 0,
      message: last.created ? `Delete the new file "${last.name}"?` : `Restore "${last.name}" to how it was?`,
      detail: `${last.file}${last.changedSince ? '\n\nIt has changed since Atlas wrote it. Those later changes will be lost.' : ''}`,
    });
    if (response !== 1) return {};
    history.undo(last.id);
    chat.agent.notes.push(`The user undid your last change to ${last.name}.`);
    return { text: `Undone: ${last.name}` };
  } catch (err) {
    return { error: err.message };
  }
});

handle('atlas:skills', () => skills.listSkills());

handle('atlas:addSkill', async (folder) => {
  try {
    const picked = await dialog.showOpenDialog(win, {
      title: folder === true ? 'Choose a skill folder (with SKILL.md in it)' : 'Choose a skill file',
      ...(folder === true
        ? { properties: ['openDirectory'] }
        : { filters: [{ name: 'Markdown', extensions: ['md'] }], properties: ['openFile'] }),
    });
    if (picked.canceled || !picked.filePaths[0]) return {};
    const chosen = picked.filePaths[0];
    const skill = folder === true ? skills.inspectSkillFolder(chosen) : skills.inspectSkillFile(chosen);
    const list = skill.files ? `FILES (${skill.files.length}):\n${skill.files.slice(0, 25).join('\n')}${skill.files.length > 25 ? '\n…' : ''}\n\n` : '';
    const exists = skills.listSkills().some((s) => s.name === skill.name);
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Cancel', exists ? 'Replace skill' : 'Add skill'],
      defaultId: 0,
      cancelId: 0,
      message: `${exists ? 'Replace' : 'Add'} the skill "${skill.name}"?`,
      detail: `Atlas will follow these instructions. Add only what you have read.\n\n${list}${skill.text.slice(0, 1200)}${skill.text.length > 1200 ? '\n…' : ''}`,
    });
    if (response === 1) skills.saveSkill(skill);
    return {};
  } catch (err) {
    return { error: err.message };
  }
});

handle('atlas:removeSkill', async (name) => {
  if (!skills.listSkills().some((s) => s.name === name)) return { error: 'Skill not found.' };
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', 'Remove'],
    defaultId: 0,
    cancelId: 0,
    message: `Remove the skill "${name}"?`,
  });
  if (response === 1) skills.removeSkill(name);
  return {};
});

handle('atlas:openSkills', () => {
  fs.mkdirSync(skills.skillsDir(), { recursive: true });
  return shell.openPath(skills.skillsDir());
});

// ── MCP servers ──
async function confirmServer(name, server) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cancel', 'Run it'],
    defaultId: 0,
    cancelId: 0,
    message: `Run the MCP server "${name}"?`,
    detail: `This program runs on your computer with your full rights. Allow only what you trust.\n\n${[server.command, ...(server.args ?? [])].join(' ')}`,
  });
  return response === 1;
}
let connecting = false;
async function connectServers() {
  if (busy || connecting) return { error: 'Wait until Atlas has finished.' };
  connecting = true;
  emit('notice', { text: 'Starting MCP servers. The first start can take a few minutes.' });
  try {
    await mcp.startAll({ confirm: confirmServer });
    for (const s of mcp.list().servers) emit('notice', { text: `${s.name}: ${s.status}` });
    return {};
  } catch (err) {
    return { error: err.message };
  } finally {
    connecting = false;
  }
}
handle('atlas:mcp', () => mcp.list());
handle('atlas:mcpReload', connectServers);
handle('atlas:mcpPlaywright', () => {
  try {
    const servers = mcp.readConfig();
    servers.playwright ??= mcp.PLAYWRIGHT;
    mcp.writeConfig(servers);
  } catch (err) {
    return { error: err.message };
  }
  return connectServers();
});
handle('atlas:mcpEdit', () => {
  if (!fs.existsSync(mcp.configFile())) mcp.writeConfig({});
  return shell.openPath(mcp.configFile());
});
handle('atlas:mcpTrust', async (name, on) => {
  if (!mcp.list().servers.some((s) => s.name === name)) return { error: 'Server not found.' };
  if (on === true) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Cancel', 'Stop asking'],
      defaultId: 0,
      cancelId: 0,
      message: `Stop asking before each "${name}" action until Atlas closes?`,
      detail: 'A web page could trick the model into clicking or typing something. Running code and uploading files still ask.',
    });
    if (response !== 1) return {};
  }
  mcp.setTrust(name, on === true);
  return {};
});
app.on('will-quit', () => mcp.stopAll());

// ── Setup window. Its own page is the only one that may call these. ──
function handleSetup(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.senderFrame?.url !== pathToFileURL(setupPage).href) throw new Error('refused');
    return fn(...args);
  });
}
const asForm = (form) =>
  Object.fromEntries(Object.entries(form ?? {}).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, v.slice(0, 500)]));
handleSetup('setup:info', () => ({ ...setup.currentSetup(), workspace: getWorkspace() }));
handleSetup('setup:test', (form) => setup.testProvider(asForm(form)));
handleSetup('setup:models', (form) => setup.listModels(asForm(form)));
handleSetup('setup:folder', async () => {
  const picked = await dialog.showOpenDialog(win, { title: 'Choose the folder Atlas works in', properties: ['openDirectory', 'createDirectory'] });
  try {
    if (!picked.canceled && picked.filePaths[0]) setWorkspace(picked.filePaths[0]);
    return { workspace: getWorkspace() };
  } catch (err) {
    return { error: err.message };
  }
});
handleSetup('setup:save', (form, addBrowser) => {
  try {
    chat.agent.setProvider(setup.saveSetup(safeStorage, asForm(form)));
    providerError = '';
    if (addBrowser === true) {
      const servers = mcp.readConfig();
      servers.playwright ??= mcp.PLAYWRIGHT;
      mcp.writeConfig(servers);
    }
    openChatPage();
    return {};
  } catch (err) {
    return { error: err.message };
  }
});
handleSetup('setup:cancel', () => {
  if (!setup.needsSetup()) openChatPage();
  return {};
});
handle('atlas:settings', () => {
  if (busy) return { error: 'Stop Atlas before opening settings.' };
  win.loadFile(setupPage);
  return {};
});

function openChatPage() {
  win.loadFile(page).then(() => {
    if (mcp.list().servers.length) connectServers();
  });
}

ipcMain.on('atlas:answers', (event, { id, answers } = {}) => {
  if (event.senderFrame?.url !== pathToFileURL(page).href) return;
  clearNotice();
  const resolve = forms.get(id);
  if (!resolve) return;
  forms.delete(id);
  const clean = Array.isArray(answers)
    ? answers.slice(0, 10).map((a) => [].concat(a).filter((v) => typeof v === 'string').slice(0, 10))
    : null;
  resolve(clean);
});

ipcMain.on('atlas:approval', (event, { id, approved } = {}) => {
  if (event.senderFrame?.url !== pathToFileURL(page).href) return;
  clearNotice();
  const resolve = pending.get(id);
  if (!resolve) return;
  pending.delete(id);
  resolve(approved === true);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 480,
    minHeight: 560,
    backgroundColor: '#0a0606',
    title: 'Atlas · UZU_BUILDZ',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false, // otherwise it downloads dictionaries from Google
    },
  });
  // The window never leaves our page and never opens others.
  win.webContents.session.setSpellCheckerEnabled(false);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, done) => done(false));
  win.webContents.on('render-process-gone', denyAll);
  win.webContents.on('did-start-loading', denyAll); // a reload cancels open requests
  win.on('closed', () => {
    denyAll();
    win = null;
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  setup.loadKeys(safeStorage);
  useSavedProvider();
  createWindow();
  if (setup.needsSetup()) win.loadFile(setupPage);
  else openChatPage(); // servers you have allowed before start with Atlas
});
app.on('window-all-closed', () => app.quit());

