import fs from 'node:fs';
import path from 'node:path';
import { resolveSafe, SECRET } from './sandbox.js';

export const MAX_CHARS = 20000;

export const schema = {
  type: 'function',
  function: {
    name: 'read_file',
    description:
      'Read a text file from the workspace. Returns up to 20,000 characters; for a longer file call again with start_line.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        start_line: { type: 'integer', description: 'Optional: first line to return, counted from 1.' },
      },
      required: ['path'],
    },
  },
};

export function handler({ path: p, start_line }) {
  const real = resolveSafe(p);
  if (fs.statSync(real).isDirectory()) {
    throw new Error(`${p} is a directory. Use list_dir instead.`);
  }
  if (SECRET.test(path.basename(real))) {
    throw new Error(`${p} looks like it holds secrets, so read_file will not open it.`);
  }
  const text = fs.readFileSync(real, 'utf8');
  const first = Math.max(1, Math.floor(Number(start_line) || 1));
  if (first === 1 && text.length <= MAX_CHARS) return text;

  const lines = text.split('\n');
  if (first > lines.length) throw new Error(`${p} has only ${lines.length} lines.`);
  let out = '';
  let next = first - 1;
  while (next < lines.length && out.length + lines[next].length + 1 <= MAX_CHARS) out += `${lines[next++]}\n`;
  if (next === first - 1) {
    // One line longer than the limit: show its start and move on.
    const more = first < lines.length ? ` Continue with start_line=${first + 1}.` : '';
    return `${lines[next].slice(0, MAX_CHARS)}\n[truncated: file has ${text.length} characters; line ${first} is too long to show in full.${more}]`;
  }
  if (next >= lines.length) return `${out.slice(0, -1)}\n\n[lines ${first}-${next} of ${lines.length}, end of file]`;
  return `${out}\n[truncated: file has ${text.length} characters; this is lines ${first}-${next} of ${lines.length}. Continue with start_line=${next + 1}]`;
}
