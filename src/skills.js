// Skills are instructions you add: skills/<name>/SKILL.md. Only the name and one
// line of each are always sent; the full text is loaded when a task needs it.
import fs from 'node:fs';
import path from 'node:path';
import { getHome } from './config.js';

export const SKILL_MAX = 20000;
export const skillsDir = () => path.join(getHome(), 'skills');

export const skillSlug = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);

const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();

export function parseSkill(text, fallbackName) {
  const front = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const field = (key) => {
    const lines = (front?.[1] ?? '').split(/\r?\n/);
    const at = lines.findIndex((l) => l.startsWith(`${key}:`));
    if (at < 0) return '';
    let value = lines[at].slice(key.length + 1).trim();
    // YAML block form: "description: >" followed by indented lines.
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      for (const l of lines.slice(at + 1)) {
        if (l.trim() && !/^\s/.test(l)) break;
        block.push(l.trim());
      }
      value = block.join(' ');
    }
    return value.replace(/^["']|["']$/g, '');
  };
  const body = front ? text.slice(front[0].length) : text;
  const firstLine = body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  return {
    name: skillSlug(field('name') || fallbackName),
    description: oneLine(field('description') || firstLine || '').slice(0, 200),
  };
}

export function listSkills() {
  if (!fs.existsSync(skillsDir())) return [];
  const out = [];
  for (const entry of fs.readdirSync(skillsDir(), { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name !== skillSlug(entry.name)) continue;
    try {
      const text = fs.readFileSync(path.join(skillsDir(), entry.name, 'SKILL.md'), 'utf8');
      out.push({ name: entry.name, description: parseSkill(text, entry.name).description });
    } catch {
      // a folder without a readable SKILL.md is not a skill
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const FILES_MAX = 200;
const BYTES_MAX = 5_000_000;
const SKIP = /^(\.git|node_modules|__pycache__|\.venv|venv|\.env(\..*)?|\.DS_Store)$/i;

// Every file in a skill folder, as "a/b.txt" paths. Links are never followed.
export function skillFiles(root) {
  const out = [];
  let bytes = 0;
  const walk = (dir, prefix, depth) => {
    if (depth > 6) throw new Error('That folder is nested too deeply to be a skill.');
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`, depth + 1);
      else if (entry.isFile()) {
        bytes += fs.statSync(full).size;
        out.push(prefix + entry.name);
        if (out.length > FILES_MAX || bytes > BYTES_MAX) {
          throw new Error(`Too big for a skill (limit ${FILES_MAX} files, 5 MB).`);
        }
      }
    }
  };
  walk(root, '', 0);
  return out.sort();
}

// A path inside a skill: relative, no "..", no drive letters.
export function cleanRelative(file) {
  const parts = String(file ?? '').replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (!parts.length || /^[\\/]/.test(file) || parts.some((p) => p === '..' || p.includes(':') || SKIP.test(p))) {
    throw new Error(`"${file}" is not an allowed file path for a skill.`);
  }
  return parts.join('/');
}

export function readSkill(name, file) {
  const slug = skillSlug(name);
  if (!listSkills().some((s) => s.name === slug)) throw new Error(`no skill "${name}"`);
  const root = path.join(skillsDir(), slug);
  const files = skillFiles(root);
  if (file) {
    const wanted = cleanRelative(file);
    if (!files.includes(wanted)) throw new Error(`the skill "${slug}" has no file "${file}"`);
    return fs.readFileSync(path.join(root, wanted), 'utf8').slice(0, SKILL_MAX);
  }
  const text = fs.readFileSync(path.join(root, 'SKILL.md'), 'utf8').slice(0, SKILL_MAX);
  const others = files.filter((f) => f !== 'SKILL.md');
  if (!others.length) return text;
  return `${text}\n\n---\nThis skill's folder is ${root}\nOther files (open with read_skill and "file"):\n${others.join('\n')}`;
}

function checkSkillText(text, fallbackName) {
  if (!text.trim()) throw new Error('SKILL.md is empty.');
  if (text.length > SKILL_MAX) throw new Error(`SKILL.md is too long (limit ${SKILL_MAX} characters).`);
  const info = parseSkill(text, fallbackName);
  if (!info.name) throw new Error('The skill needs a name made of letters or digits.');
  return { ...info, text };
}

// Reads a .md file the user picked and says what it would become.
export function inspectSkillFile(file) {
  if (!/\.md$/i.test(file)) throw new Error('A skill is a Markdown (.md) file.');
  const base = path.basename(file, path.extname(file));
  const fallback = /^skill$/i.test(base) ? path.basename(path.dirname(file)) : base;
  return checkSkillText(fs.readFileSync(file, 'utf8'), fallback);
}

// The same for a whole folder with SKILL.md at its top.
export function inspectSkillFolder(folder) {
  const files = skillFiles(folder);
  if (!files.includes('SKILL.md')) {
    const inner = files.filter((f) => f.endsWith('/SKILL.md')).slice(0, 5);
    throw new Error(
      `No SKILL.md at the top of that folder.${inner.length ? ` Choose one of these instead: ${inner.map((f) => path.dirname(f)).join(', ')}` : ''}`
    );
  }
  const text = fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8');
  return { ...checkSkillText(text, path.basename(folder)), files, source: folder };
}

// `source` copies a folder; `extra` is [{ path, content }] written by Atlas.
export function saveSkill({ name, text, source, files, extra = [] }) {
  const slug = skillSlug(name);
  if (!slug) throw new Error('The skill needs a name made of letters or digits.');
  const dir = path.join(skillsDir(), slug);
  if (source) {
    const from = fs.realpathSync(source);
    if (fs.existsSync(dir) && fs.realpathSync(dir) === from) throw new Error('That skill is already installed.');
    fs.rmSync(dir, { recursive: true, force: true }); // a replaced skill keeps no old files
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.copyFileSync(path.join(from, file), path.join(dir, file));
    }
    return slug;
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const f of extra) {
    const target = path.join(dir, cleanRelative(f.path));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content, 'utf8');
  }
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text, 'utf8');
  return slug;
}

export function removeSkill(name) {
  if (!listSkills().some((s) => s.name === name)) throw new Error(`no skill "${name}"`);
  fs.rmSync(path.join(skillsDir(), name), { recursive: true, force: true });
}

export function skillPrompt() {
  const list = listSkills();
  if (!list.length) return '';
  return (
    '# Skills the user added\nWhen a task matches one, or the user names it, open it with read_skill and follow it.\n' +
    list.map((s) => `- ${s.name}: ${s.description}`).join('\n')
  );
}
