import readline from 'node:readline';
import { createChat, missedSlash } from './chat.js';
import { bus } from './events.js';
import { PROVIDERS, defaultProvider, makeProvider, getContextLimit } from './config.js';
import * as sessions from './sessions.js';
import * as memory from './memory.js';
import { listSkills } from './skills.js';
import { lastChange, undo } from './undo.js';
import { getWorkspace } from './config.js';
import { setWorkspace } from './workspace.js';
import { runSetup } from './setup.js';
import * as ui from './ui.js';

const chat = createChat();
const { agent } = chat;
bus.on('save_error', ({ error }) => console.log(`! Could not save the chat: ${error}`));

// ── Input: one line queue shared by the main prompt and approval prompts. ──
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lineQueue = [];
const waiters = [];
let closed = false;

rl.on('line', (line) => {
  if (waiters.length) waiters.shift()(line);
  else lineQueue.push(line);
});
rl.on('close', () => {
  closed = true;
  waiters.splice(0).forEach((w) => w(null));
});

function nextLine() {
  return new Promise((resolve) => {
    if (lineQueue.length) resolve(lineQueue.shift());
    else if (closed) resolve(null);
    else waiters.push(resolve);
  });
}

function quit() {
  console.log('\nGoodbye.');
  rl.close();
  process.exit(0);
}
rl.on('SIGINT', quit);

// Ask one question and wait for the typed line (null if input ended).
async function ask(question) {
  rl.setPrompt(`${question} `);
  rl.prompt();
  const answer = await nextLine();
  rl.setPrompt(mainPrompt);
  return answer;
}
const mainPrompt = ui.cyan('you> ');
const confirm = async (question) => /^(y|yes)$/i.test(((await ask(`${question} [y/N]`)) ?? '').trim());

// ── Approval: the user must type y or yes. Anything else (or EOF) is a no. ──
agent.setApprover(async ({ summary }) => {
  ui.box('Atlas wants to', summary);
  // In a real terminal, discard anything typed ahead so a stray "y" typed while the
  // model was thinking cannot approve an action. (Piped input is kept so it can be scripted.)
  if (process.stdin.isTTY) lineQueue.length = 0;
  return confirm('  Allow?');
});

// ── Question forms: numbers pick options; other text is your own answer. ──
agent.setAsker(async (form) => {
  ui.stopSpinner();
  console.log(`\n${ui.safe(form.title)}  (Enter to leave one blank, "skip" to skip all)`);
  const answers = [];
  for (const [i, q] of form.questions.entries()) {
    console.log(`\n${i + 1}. ${ui.safe(q.question)}`);
    q.options.forEach((o, n) => console.log(`   ${n + 1}) ${ui.safe(o)}`));
    const hint = q.type === 'multiple' ? 'numbers like 1,3' : q.type === 'single' ? 'a number' : 'your answer';
    const reply = (await ask(`   ${hint}:`))?.trim();
    if (reply === undefined || reply === 'skip') return null;
    const picks = q.options.length && /^[\d\s,]+$/.test(reply) ? reply.split(/[\s,]+/).map((n) => q.options[n - 1]).filter(Boolean) : [];
    answers.push(picks.length ? (q.type === 'single' ? picks.slice(0, 1) : picks) : reply ? [reply] : []);
  }
  return answers;
});

// ── Event listeners: the agent never prints; the CLI does. ──────────
bus.on('state', (s) => {
  if (s === 'thinking') ui.startSpinner('thinking');
  else if (s === 'idle' || s === 'awaiting_approval' || s === 'awaiting_answer') ui.stopSpinner();
});
bus.on('tool_start', ({ name, args }) => {
  ui.stopSpinner();
  const shown = ui.safe(args).replace(/\s+/g, ' ');
  console.log(ui.dim(`  → ${name} ${shown.length > 120 ? shown.slice(0, 120) + '…' : shown}`));
});
bus.on('tool_end', ({ name, ok, error }) => {
  ui.stopSpinner();
  console.log(`  ${ok ? ui.green('✓') : ui.red('✗')} ${name}`);
  if (error) console.log(ui.red(`    ${ui.safe(error).replace(/\s+/g, ' ')}`));
});
bus.on('approval_result', ({ approved }) => {
  console.log(approved ? ui.green('  approved') : ui.red('  denied'));
  if (approved) ui.startSpinner('working');
});
bus.on('retry', ({ seconds, attempt }) => {
  ui.stopSpinner();
  console.log(ui.dim(`  temporary error, retry ${attempt} in ${seconds}s`));
});
bus.on('compact_start', () => ui.startSpinner('compacting older messages'));
bus.on('compact_end', ({ ok, messages, error }) => {
  ui.stopSpinner();
  console.log(ui.dim(ok ? `  compacted ${messages} older messages` : `  could not compact: ${error}`));
});

// ── Provider setup: a missing key is a message, not a crash. ────────
function useProvider(name) {
  try {
    const provider = makeProvider(name);
    agent.setProvider(provider);
    console.log(`Provider: ${provider.name}  Model: ${provider.model}`);
    return true;
  } catch (err) {
    console.log(`! ${err.message}`);
    return false;
  }
}

function printHelp() {
  console.log(
    [
      'Commands:',
      '  /provider <name>   switch provider (' + Object.keys(PROVIDERS).join(', ') + ')',
      '  /models            list models the current provider offers',
      '  /model <name>      change the model for the current provider',
      '  /new               start a new chat (/clear does the same)',
      '  /sessions          list saved chats',
      '  /resume <number>   continue a saved chat',
      '  /delete <number>   delete a saved chat',
      '  /memory            show what Atlas remembers',
      '  /forget <text>     remove remembered lines containing the text',
      '  /setup             answer the setup questions again',
      '  /compact           summarise older messages now',
      '  /skills            list the skills you added',
      '  /undo              reverse the last file change Atlas made',
      '  /workspace [path]  show or change the working folder ("default" to reset)',
      '  /status            provider, model, chat and context size',
      '  /help              show this help',
      '  /exit              quit',
      '',
      'Ask Atlas to search the web or read a page when you want it to.',
      'Writing, commands, memory saves and web requests always ask for your approval.',
    ].join('\n')
  );
}

function describeError(err) {
  const cause = err.cause?.message ? ` (cause: ${err.cause.message})` : '';
  return `${err.message}${cause}`;
}

async function listModels() {
  if (!agent.provider) {
    console.log('! No provider is active.');
    return;
  }
  try {
    const ids = [];
    for await (const m of agent.provider.client.models.list()) {
      ids.push(String(m.id).replace(/^models\//, ''));
    }
    console.log(ids.length ? ids.sort().join('\n') : '(no models returned)');
  } catch (err) {
    console.log(`! ${describeError(err)}`);
  }
}

let listed = []; // what the last /sessions showed, so numbers stay stable
function pickSession(arg) {
  if (!listed.length) listed = sessions.listSessions();
  const found = listed[Number(arg) - 1];
  if (!found) console.log('! Give a number from /sessions.');
  return found;
}

function showSessions() {
  listed = sessions.listSessions();
  if (!listed.length) console.log('No saved chats yet.');
  listed.forEach((s, i) => {
    const when = s.updated ? new Date(s.updated).toLocaleString() : '';
    console.log(`  ${String(i + 1).padStart(2)}. ${ui.safe(s.title)}  ${ui.dim(when)}`);
  });
}

function resume(arg) {
  const found = pickSession(arg);
  if (!found) return;
  try {
    const data = chat.resume(found.file);
    console.log(`Resumed: ${ui.safe(data.title)}`);
    const recent = agent.history.filter((m) => ['user', 'assistant'].includes(m.role) && m.content);
    for (const m of recent.slice(-4)) {
      const text = ui.safe(m.content);
      console.log(ui.dim(`  ${m.role === 'user' ? 'you' : 'atlas'}> ${text.slice(0, 300)}`));
    }
  } catch (err) {
    console.log(`! Could not open that chat: ${err.message}`);
  }
}

async function handleCommand(line) {
  const [cmd, ...rest] = line.trim().split(/\s+/);
  const arg = rest.join(' ');
  switch (cmd) {
    case '/undo': {
      const last = lastChange();
      if (!last) console.log('Nothing to undo.');
      else if (
        await confirm(
          `${last.created ? 'Delete the new file' : 'Restore'} ${ui.safe(last.name)}?${last.changedSince ? ' It changed since Atlas wrote it; those changes will be lost.' : ''}`
        )
      ) {
        undo(last.id);
        agent.notes.push(`The user undid your last change to ${last.name}.`);
        console.log('Undone.');
      }
      return true;
    }
    case '/skills':
      console.log(listSkills().map((s) => `  ${s.name}: ${ui.safe(s.description)}`).join('\n') || 'No skills yet.');
      return true;
    case '/workspace':
      try {
        // Keep spaces in folder names exactly as typed.
        const folder = line.trim().slice(cmd.length).trim().replace(/^"|"$/g, '');
        if (folder) setWorkspace(folder === 'default' ? null : folder);
        console.log(`Workspace: ${getWorkspace()}`);
      } catch (err) {
        console.log(`! ${err.message}`);
      }
      return true;
    case '/models':
      await listModels();
      return true;
    case '/provider':
      if (!arg) {
        const cur = agent.provider ? agent.provider.name : '(none)';
        console.log(`Current: ${cur}. Available: ${Object.keys(PROVIDERS).join(', ')}`);
      } else {
        useProvider(arg);
      }
      return true;
    case '/model':
      if (!agent.provider) console.log('! No provider is active.');
      else if (!arg) console.log(`Current model: ${agent.provider.model}`);
      else {
        agent.provider.model = arg;
        console.log(`Model: ${arg}`);
      }
      return true;
    case '/new':
    case '/clear':
      chat.reset();
      console.log('New chat started.');
      return true;
    case '/sessions':
      showSessions();
      return true;
    case '/resume':
      resume(arg);
      return true;
    case '/delete': {
      const found = pickSession(arg);
      if (found && (await confirm(`Delete "${ui.safe(found.title)}"?`))) {
        sessions.deleteSession(found.file);
        if (chat.session?.file === found.file) chat.reset();
        listed = [];
        console.log('Deleted.');
      }
      return true;
    }
    case '/memory':
      console.log(ui.safe(memory.describeMemory()));
      return true;
    case '/forget': {
      const matches = memory.findFacts(arg);
      if (!matches.length) console.log('Nothing matched. Usage: /forget <text from the line>');
      else {
        for (const m of matches) console.log(`  [${m.label}] ${ui.safe(m.line)}`);
        if (await confirm(`Remove ${matches.length} line(s)?`)) {
          memory.removeFacts(matches);
          console.log('Removed from memory. Saved chats may still mention it.');
        }
      }
      return true;
    }
    case '/setup':
      await runSetup(ask);
      return true;
    case '/compact':
      if (await agent.compact()) agent.onCheckpoint();
      else console.log('Nothing was compacted.');
      return true;
    case '/status':
      console.log(
        `Provider: ${agent.provider?.name ?? '(none)'}  Model: ${agent.provider?.model ?? '-'}\n` +
          `Chat: ${ui.safe(chat.session?.title ?? '(new)')}\n` +
          `Context: about ${agent.contextTokens()} of ${getContextLimit()} tokens`
      );
      return true;
    case '/help':
      printHelp();
      return true;
    case '/exit':
      return false;
    default:
      console.log(`! Unknown command ${cmd}. Type /help.`);
      return true;
  }
}

// ── Main ─────────────────────────────────────────────────────────────
ui.banner();
useProvider(defaultProvider());

// Ask the setup questions once, and only when a person is at the keyboard.
if (!memory.hasProfile() && (process.stdin.isTTY || process.env.ATLAS_FORCE_SETUP)) {
  await runSetup(ask);
}

rl.setPrompt(mainPrompt);
rl.prompt();
for (;;) {
  const raw = await nextLine();
  if (raw === null) break;
  const line = raw.trim();
  if (line) {
    let command = line.startsWith('/') ? line : null;
    const guess = command ? null : missedSlash(line);
    if (guess && (await confirm(`Did you mean ${guess}?`))) command = guess;
    if (command) {
      if (!(await handleCommand(command))) quit();
    } else {
      try {
        const { text, isFirst } = await chat.send(line);
        console.log(`\n${ui.gold('atlas>')} ${ui.safe(text)}\n`);
        if (isFirst) {
          ui.startSpinner('naming this chat');
          await chat.name();
          ui.stopSpinner();
        }
      } catch (err) {
        ui.stopSpinner();
        console.log(`! ${describeError(err)}`);
      }
    }
    const name = chat.session?.title ?? 'new chat';
    console.log(ui.dim(`  ${agent.provider?.model ?? 'no model'} · ${ui.safe(name)}`));
  }
  rl.prompt();
}
quit();
