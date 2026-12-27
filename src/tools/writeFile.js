import fs from 'node:fs';
import { resolveForWrite } from './sandbox.js';
import { writeWithBackup } from '../undo.js';
import { MAX_CHARS } from './readFile.js';
import { WRITE_MAX_CHARS, getWorkspace } from '../config.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'write_file',
    description:
      'Create a file, or replace a short one completely; to change an existing file use edit_file. The user must approve. ' +
      'Missing parent folders are created.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to the workspace.' },
        content: { type: 'string', description: 'Full new contents of the file.' },
      },
      required: ['path', 'content'],
    },
  },
};

// Runs BEFORE the user is asked: refuse doomed or illegal calls without bothering them.
export function validate({ path: p, content }) {
  if (typeof content !== 'string') throw new Error('content must be a string');
  if (content.length > WRITE_MAX_CHARS) {
    throw new Error(`content is too large (${content.length} characters, limit ${WRITE_MAX_CHARS}).`);
  }
  const target = resolveForWrite(p);
  // Only the first part of a long file is seen at once, so rewriting it loses text.
  if (target.exists && fs.readFileSync(target.abs, 'utf8').length > MAX_CHARS) {
    throw new Error(`${p} is too long to rewrite safely. Change it with edit_file.`);
  }
}

// Text shown to the user in the approval prompt.
export function describe({ path: p, content }) {
  const target = resolveForWrite(p);
  const preview = content.length > 600 ? content.slice(0, 600) + '\n… (preview truncated)' : content;
  const head = target.exists
    ? `OVERWRITE ${p} (currently ${target.size} bytes) with ${content.length} characters`
    : `CREATE ${p} with ${content.length} characters`;
  return `${head} (in ${getWorkspace()}):\n${preview}`;
}

export function handler({ path: p, content }) {
  const target = resolveForWrite(p); // re-check at write time
  writeWithBackup(target.abs, content);
  return `${target.exists ? 'Overwrote' : 'Created'} ${p} (${content.length} characters).`;
}
