// Choosing the folder Atlas works in. Reading inside it needs no approval, so
// folders that would expose far too much are refused.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_ROOT, defaultWorkspace, getHome, readSettings, settingsFile } from './config.js';

const contains = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
};
const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));

export function checkWorkspace(dir) {
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('No folder given.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('That folder does not exist.');
  const target = fs.realpathSync(dir);
  if (contains(real(defaultWorkspace()), target)) return target;
  if (path.parse(target).root === target) throw new Error('A whole drive is too much. Pick a project folder.');
  if (contains(target, real(os.homedir()))) {
    throw new Error('Your user folder is too much. Pick a project folder inside it.');
  }
  for (const own of [APP_ROOT, getHome()]) {
    if (contains(target, real(own)) || contains(real(own), target)) {
      throw new Error("That folder holds Atlas's own files (including your API keys). Pick another.");
    }
  }
  return target;
}

// Pass null to go back to the default workspace folder.
export function setWorkspace(dir) {
  const settings = readSettings();
  if (dir === null) delete settings.workspace;
  else settings.workspace = checkWorkspace(dir);
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
}
