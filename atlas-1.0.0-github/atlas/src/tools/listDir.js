import fs from 'node:fs';
import { resolveSafe } from './sandbox.js';

export const schema = {
  type: 'function',
  function: {
    name: 'list_dir',
    description:
      'List the entries of a directory in the workspace. Directories end with "/". Use "." for the workspace root.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Directory path relative to the workspace. Use "." for the root.',
        },
      },
      required: ['path'],
    },
  },
};

export function handler({ path: p }) {
  const real = resolveSafe(p);
  if (!fs.statSync(real).isDirectory()) {
    throw new Error(`${p} is a file. Use read_file instead.`);
  }
  const entries = fs
    .readdirSync(real, { withFileTypes: true })
    .filter((e) => e.name !== '.gitkeep')
    .map((e) => (e.isDirectory() ? e.name + '/' : e.name))
    .sort();
  return entries.length ? entries.join('\n') : '(empty directory)';
}
