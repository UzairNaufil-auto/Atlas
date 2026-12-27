// Layered memory, stored as plain Markdown so you can read and edit it.
//   memory/SOUL.md         who Atlas is and what it is to you   (always loaded)
//   memory/USER.md         who you are                          (always loaded)
//   memory/PREFERENCES.md  how you want replies                 (always loaded)
//   memory/INDEX.md        one line per topic file              (always loaded)
//   memory/topics/*.md     details                              (loaded on demand)
import fs from 'node:fs';
import path from 'node:path';
import { getHome } from './config.js';

export const CORE = { soul: 'SOUL.md', user: 'USER.md', preferences: 'PREFERENCES.md' };
const TITLES = { soul: 'Soul', user: 'User', preferences: 'Preferences' };
export const CORE_MAX = 4000; // characters per always-loaded file
const TOPIC_MAX = 20000;
const FACT_MAX = 500;

const memDir = () => path.join(getHome(), 'memory');
const topicDir = () => path.join(memDir(), 'topics');
const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
};

export function topicSlug(name) {
  const slug = String(name ?? '')
    .toLowerCase()
    .replace(/\.md$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
  if (!slug) throw new Error('topic needs a name made of letters or digits');
  return slug;
}

export const hasProfile = () => fs.existsSync(path.join(memDir(), CORE.user));

// Creates the core files if missing. Never overwrites.
export function ensureMemory() {
  for (const [key, file] of Object.entries(CORE)) {
    const full = path.join(memDir(), file);
    if (!fs.existsSync(full)) write(full, `# ${TITLES[key]}\n`);
  }
}

// One entry = one line, so a saved fact cannot add headings or fake sections.
export function cleanFact(text) {
  if (typeof text !== 'string') throw new Error('text must be a string');
  const line = text.replace(/\s+/g, ' ').replace(/^[-*#>\s]+/, '').trim();
  if (!line) throw new Error('text is empty');
  if (line.length > FACT_MAX) throw new Error(`text is too long (limit ${FACT_MAX} characters)`);
  if (/(AIza[\w-]{20,}|sk-[\w-]{20,}|gh[pousr]_\w{20,})/.test(line) || /password\s*(is|:|=)/i.test(line)) {
    throw new Error('refusing to store what looks like a password or API key');
  }
  return line;
}

// Works out the change without writing it (used for the approval prompt too).
export function planSave({ target, topic, description, text }) {
  const fact = cleanFact(text);
  let file, label, title, max;
  if (Object.hasOwn(CORE, target)) {
    file = path.join(memDir(), CORE[target]);
    label = CORE[target];
    title = TITLES[target];
    max = CORE_MAX;
  } else if (target === 'topic') {
    const slug = topicSlug(topic);
    file = path.join(topicDir(), `${slug}.md`);
    label = `topics/${slug}.md`;
    title = slug;
    max = TOPIC_MAX;
  } else {
    throw new Error('target must be one of: soul, user, preferences, topic');
  }
  const current = read(file) || `# ${title}\n`;
  if (current.split('\n').includes(`- ${fact}`)) throw new Error('already saved');
  const next = `${current.trimEnd()}\n- ${fact}\n`;
  if (next.length > max) {
    throw new Error(`${label} is full (${max} characters). Ask the user to /forget old lines.`);
  }
  const desc = target === 'topic' ? String(description ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return { file, label, fact, next, desc, slug: target === 'topic' ? topicSlug(topic) : null };
}

function readIndex() {
  const map = new Map();
  for (const line of read(path.join(memDir(), 'INDEX.md')).split('\n')) {
    const m = line.match(/^- ([a-z0-9-]+): (.*)$/);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

function writeIndex(map) {
  const lines = [...map].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `- ${k}: ${v}`);
  write(path.join(memDir(), 'INDEX.md'), ['# Index', ...lines, ''].join('\n'));
}

export function saveFact(input) {
  const plan = planSave(input);
  write(plan.file, plan.next);
  if (plan.slug) {
    const index = readIndex();
    index.set(plan.slug, plan.desc || index.get(plan.slug) || plan.fact.slice(0, 80));
    writeIndex(index);
  }
  return `Saved to ${plan.label}: ${plan.fact}`;
}

export function readTopic(name) {
  const text = read(path.join(topicDir(), `${topicSlug(name)}.md`));
  if (!text) throw new Error(`no memory topic "${name}"`);
  return text;
}

// Text added to the system prompt on every request.
export function corePrompt() {
  const parts = [];
  for (const file of Object.values(CORE)) {
    const text = read(path.join(memDir(), file)).slice(0, CORE_MAX).trim();
    if (text.split('\n').length > 1) parts.push(text);
  }
  const index = [...readIndex()].map(([k, v]) => `- ${k}: ${v}`);
  if (index.length) {
    parts.push(`# Memory topics (use read_memory to open one when relevant)\n${index.join('\n')}`);
  }
  return parts.join('\n\n');
}

// Every stored fact as { file, label, line }.
function allFacts() {
  const files = Object.values(CORE).map((f) => [path.join(memDir(), f), f]);
  if (fs.existsSync(topicDir())) {
    for (const f of fs.readdirSync(topicDir()).filter((f) => f.endsWith('.md')).sort()) {
      files.push([path.join(topicDir(), f), `topics/${f}`]);
    }
  }
  return files.flatMap(([file, label]) =>
    read(file)
      .split(/\r?\n/)
      .filter((l) => l.startsWith('- '))
      .map((line) => ({ file, label, line }))
  );
}

export const findFacts = (query) => {
  const q = String(query).trim().toLowerCase();
  return q ? allFacts().filter((f) => f.line.toLowerCase().includes(q)) : [];
};

export function removeFacts(matches) {
  for (const file of new Set(matches.map((m) => m.file))) {
    const drop = new Set(matches.filter((m) => m.file === file).map((m) => m.line));
    const kept = read(file).split(/\r?\n/).filter((l) => !drop.has(l));
    write(file, `${kept.join('\n').trimEnd()}\n`);
    // An emptied topic disappears from disk and from the index.
    if (path.dirname(file) === topicDir() && !kept.some((l) => l.startsWith('- '))) {
      fs.rmSync(file, { force: true });
      const index = readIndex();
      index.delete(path.basename(file, '.md'));
      writeIndex(index);
    }
  }
}

export function describeMemory() {
  const facts = allFacts();
  if (!facts.length) return '(memory is empty)';
  const out = [];
  let label = '';
  for (const f of facts) {
    if (f.label !== label) out.push(`${out.length ? '\n' : ''}[${(label = f.label)}]`);
    out.push(f.line);
  }
  return out.join('\n');
}

// Setup answers: "- Key: value". Re-running replaces the same keys, keeps the rest.
export function setProfileFields(target, fields) {
  ensureMemory();
  const file = path.join(memDir(), CORE[target]);
  let lines = read(file).trimEnd().split(/\r?\n/);
  for (const [key, value] of Object.entries(fields)) {
    if (!value?.trim()) continue;
    const line = `- ${key}: ${cleanFact(value)}`;
    const at = lines.findIndex((l) => l.startsWith(`- ${key}: `));
    if (at >= 0) lines[at] = line;
    else lines.push(line);
  }
  write(file, `${lines.join('\n')}\n`);
}
