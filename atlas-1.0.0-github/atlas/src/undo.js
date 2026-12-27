// A copy of every file as it was before Atlas changed it, so changes can be undone.
// Covers write_file and edit_file. It cannot undo what shell commands do.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getHome, getWorkspace } from './config.js';

const KEEP = 50;
const dir = () => path.join(getHome(), 'backups');
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let counter = 0;

const ids = () => (fs.existsSync(dir()) ? fs.readdirSync(dir()).filter((f) => f.endsWith('.json')).sort() : []);
const load = (id) => JSON.parse(fs.readFileSync(path.join(dir(), id), 'utf8'));

// Writes `content` to `abs`, keeping what was there before.
export function writeWithBackup(abs, content) {
  const before = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
  fs.mkdirSync(dir(), { recursive: true });
  const id = `${String(Date.now()).padStart(15, '0')}-${String(counter++).padStart(6, '0')}.json`;
  const entry = {
    file: abs,
    workspace: getWorkspace(),
    before: before === null ? null : before.toString('base64'),
    after: hash(Buffer.from(content, 'utf8')),
    time: new Date().toISOString(),
  };
  // Saved first: if the backup cannot be written, the file is not touched.
  fs.writeFileSync(path.join(dir(), id), JSON.stringify(entry), 'utf8');
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  for (const old of ids().slice(0, -KEEP)) fs.rmSync(path.join(dir(), old), { force: true });
}

// The change that "undo" would reverse next, or null.
export function lastChange() {
  const id = ids().at(-1);
  if (!id) return null;
  const e = load(id);
  const now = fs.existsSync(e.file) ? hash(fs.readFileSync(e.file)) : null;
  return {
    id,
    file: e.file,
    name: path.relative(e.workspace, e.file) || path.basename(e.file),
    created: e.before === null,
    changedSince: now !== e.after,
  };
}

export function undo(id) {
  const last = lastChange();
  if (!last || last.id !== id) throw new Error('That is no longer the last change.');
  const e = load(id);
  if (fs.existsSync(e.file) && fs.lstatSync(e.file).isSymbolicLink()) throw new Error('The file is now a link; not touching it.');
  if (e.before === null) fs.rmSync(e.file, { force: true });
  else {
    fs.mkdirSync(path.dirname(e.file), { recursive: true });
    fs.writeFileSync(e.file, Buffer.from(e.before, 'base64'));
  }
  fs.rmSync(path.join(dir(), id), { force: true });
  return last;
}
