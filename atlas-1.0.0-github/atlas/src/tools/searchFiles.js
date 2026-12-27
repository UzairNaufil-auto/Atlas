// Finds text in the workspace. Read-only, so no approval is needed.
import fs from 'node:fs';
import path from 'node:path';
import { resolveSafe, SECRET } from './sandbox.js';

const SKIP_DIR = /^(\.git|node_modules|\.venv|venv|__pycache__|dist|build)$/i;
const MAX_HITS = 100;
const MAX_FILES = 5000;
const MAX_SIZE = 1_000_000;

export const schema = {
  type: 'function',
  function: {
    name: 'search_files',
    description: 'Find text in workspace files (not case sensitive). Returns file, line number and the line.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to find.' },
        path: { type: 'string', description: 'Optional folder to search, default the whole workspace.' },
      },
      required: ['query'],
    },
  },
};

export function handler({ query, path: p = '.' }) {
  if (typeof query !== 'string' || !query) throw new Error('query must be a non-empty string');
  const root = resolveSafe(p || '.');
  const needle = query.toLowerCase();
  const hits = [];
  let files = 0;
  const look = (full, shown) => {
    if (SECRET.test(path.basename(full)) || fs.statSync(full).size > MAX_SIZE) return;
    const text = fs.readFileSync(full, 'utf8');
    if (text.includes('\0')) return; // binary
    text.split('\n').forEach((line, i) => {
      if (hits.length < MAX_HITS && line.toLowerCase().includes(needle)) {
        hits.push(`${shown}:${i + 1}: ${line.trim().slice(0, 200)}`);
      }
    });
  };
  const walk = (folder, prefix, depth) => {
    for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
      if (hits.length >= MAX_HITS || files >= MAX_FILES) return;
      const full = path.join(folder, e.name);
      try {
        if (e.isDirectory() && depth < 12 && !SKIP_DIR.test(e.name)) walk(full, `${prefix}${e.name}/`, depth + 1);
        else if (e.isFile()) {
          files++;
          look(full, prefix + e.name);
        }
      } catch {
        // unreadable entry: carry on
      }
    }
  };
  if (fs.statSync(root).isDirectory()) walk(root, p === '.' || !p ? '' : `${p.replace(/[\\/]+$/, '')}/`, 0);
  else look(root, p);
  const note = hits.length >= MAX_HITS || files >= MAX_FILES ? '\n[search stopped early; narrow it]' : '';
  return hits.length ? hits.join('\n') + note : `No matches for "${query}".${note}`;
}
