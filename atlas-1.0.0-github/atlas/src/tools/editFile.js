// Changes one piece of a file and leaves the rest exactly as it was.
import fs from 'node:fs';
import path from 'node:path';
import { resolveSafe, resolveForWrite, SECRET } from './sandbox.js';
import { writeWithBackup } from '../undo.js';
import { getWorkspace } from '../config.js';

export const requiresApproval = true;
const FILE_MAX = 2_000_000;

export const schema = {
  type: 'function',
  function: {
    name: 'edit_file',
    description:
      'Change part of an existing file: old_text is replaced with new_text. Prefer this to write_file for any existing file. ' +
      'old_text must match the file exactly (including indentation) and only once, unless replace_all is true. The user must approve.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        old_text: { type: 'string', description: 'Exact text now in the file.' },
        new_text: { type: 'string', description: 'Text to put in its place.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence.' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
};

function plan({ path: p, old_text, new_text, replace_all }) {
  if (typeof old_text !== 'string' || !old_text) throw new Error('old_text must be a non-empty string');
  if (typeof new_text !== 'string') throw new Error('new_text must be a string');
  const real = resolveSafe(p);
  const stat = fs.statSync(real);
  if (stat.isDirectory()) throw new Error(`${p} is a folder.`);
  if (SECRET.test(path.basename(real))) throw new Error(`${p} looks like it holds secrets; edit it yourself.`);
  if (stat.size > FILE_MAX) throw new Error(`${p} is too large to edit (limit 2 MB).`);
  const { abs } = resolveForWrite(p); // also refuses symlinks
  const raw = fs.readFileSync(abs);
  const text = raw.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(raw)) throw new Error(`${p} is not a UTF-8 text file.`);
  // Windows files use CRLF line endings; the model writes plain newlines.
  const fit = (s) => (text.includes('\r\n') ? s.replace(/\r?\n/g, '\r\n') : s);
  const from = fit(old_text);
  const to = fit(new_text);
  if (from === to) throw new Error('old_text and new_text are the same');
  const parts = text.split(from);
  const count = parts.length - 1;
  if (!count) throw new Error(`old_text was not found in ${p}. Read the file again and copy it exactly.`);
  if (count > 1 && replace_all !== true) {
    throw new Error(`old_text appears ${count} times in ${p}. Include more surrounding lines, or set replace_all.`);
  }
  return { abs, next: parts.join(to), count, line: parts[0].split('\n').length };
}

export function validate(args) {
  plan(args);
}

const marked = (text, sign) => {
  const lines = text.split(/\r?\n/);
  const shown = lines.slice(0, 40).map((l) => `${sign} ${l}`);
  if (lines.length > 40) shown.push(`${sign} … ${lines.length - 40} more lines`);
  return shown.join('\n');
};

export function describe(args) {
  const { count, line } = plan(args);
  const where = count > 1 ? `${count} places` : `line ${line}`;
  return `EDIT ${args.path}, ${where} (in ${getWorkspace()}):\n\n${marked(args.old_text, '-')}\n${marked(args.new_text, '+')}`;
}

export function handler(args) {
  const { abs, next, count, line } = plan(args); // re-check at write time
  writeWithBackup(abs, next);
  return `Edited ${args.path}: ${count > 1 ? `${count} replacements` : `1 replacement at line ${line}`}.`;
}
