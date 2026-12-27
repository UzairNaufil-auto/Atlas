// Downloads a GitHub repository into the workspace with Git. Nothing in it is run.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { resolveForWrite } from './sandbox.js';
import { killTree } from './runShell.js';
import { getWorkspace, shellEnv } from '../config.js';
import { skillFiles } from '../skills.js';
import { bus } from '../events.js';

export const requiresApproval = true;
const TIMEOUT_MS = 300000;

export const schema = {
  type: 'function',
  function: {
    name: 'clone_repo',
    description:
      'Download a GitHub repository into the workspace. Accepts "owner/repo", a github.com address or "gh repo clone owner/repo". The user must approve. It does not install or run anything.',
    parameters: {
      type: 'object',
      properties: { repo: { type: 'string', description: 'What the user pasted.' } },
      required: ['repo'],
    },
  },
};

// Only GitHub, and only a plain owner/name: nothing that Git could read as an option.
export function parseRepo(input) {
  const text = String(input ?? '')
    .trim()
    .replace(/^(gh\s+repo\s+clone|git\s+clone)\s+/i, '')
    .replace(/^(https?:\/\/(www\.)?github\.com\/|git@github\.com:)/i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/(tree|blob)\/.*$/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const m = text.match(/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})$/);
  if (!m || /^\.+$/.test(m[2]) || m[2].startsWith('-')) {
    throw new Error('give a GitHub repository as owner/name or a github.com address');
  }
  return { owner: m[1], name: m[2], url: `https://github.com/${m[1]}/${m[2]}.git` };
}

export function validate({ repo }) {
  const { name } = parseRepo(repo);
  if (resolveForWrite(name).exists) throw new Error(`"${name}" already exists in the workspace`);
}

export function describe({ repo }) {
  const { url, name } = parseRepo(repo);
  return `DOWNLOAD FROM GITHUB:\n${url}\n\nINTO:\n${resolveForWrite(name).abs}\n\nNothing in it will be run.`;
}

// `urlFor` exists for tests, which clone a local repository.
export function handler({ repo }, { signal, urlFor = (r) => r.url } = {}) {
  const parsed = parseRepo(repo);
  const target = resolveForWrite(parsed.name);
  if (target.exists) throw new Error(`"${parsed.name}" already exists in the workspace`);
  const args = ['-c', 'core.symlinks=false', 'clone', '--depth', '1', '--no-recurse-submodules', '--', urlFor(parsed), target.abs];

  const id = `git-${parsed.name}-${Date.now()}`;
  bus.emit('shell_start', { id, command: `git clone --depth 1 ${parsed.url}`, cwd: getWorkspace() });

  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: getWorkspace(),
      // Never stop to ask for a password: a private repository simply fails.
      env: { ...shellEnv(), GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_LFS_SKIP_SMUDGE: '1' },
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let log = '';
    let why = '';
    child.stderr.on('data', (c) => {
      log = (log + c).slice(-1500);
      bus.emit('shell_output', { id, chunk: String(c).slice(0, 1000) });
    });
    const cancel = (reason) => {
      why = reason;
      killTree(child);
    };
    const onAbort = () => cancel('stopped by the user');
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => cancel('the download took over 5 minutes'), TIMEOUT_MS);
    const cleanUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => {
      cleanUp();
      bus.emit('shell_end', { id, status: 'could not start' });
      reject(new Error(err.code === 'ENOENT' ? 'Git is not installed. Install it from git-scm.com, then restart Atlas.' : err.message));
    });
    child.on('close', (code) => {
      cleanUp();
      bus.emit('shell_end', { id, status: why || `exit code: ${code}` });
      if (code !== 0 || why) {
        fs.rmSync(target.abs, { recursive: true, force: true, maxRetries: 3 });
        return reject(new Error(why || `git could not clone it: ${log.trim()}`));
      }
      let found = '';
      try {
        const skills = skillFiles(target.abs).filter((f) => /(^|\/)SKILL\.md$/.test(f));
        found = skills.length ? `\nSkill files found: ${skills.slice(0, 10).map((f) => `${parsed.name}/${f}`).join(', ')}` : '\nNo SKILL.md found in it.';
      } catch {
        found = '\n(Large repository: look for SKILL.md with list_dir.)';
      }
      resolve(`Downloaded ${parsed.owner}/${parsed.name} into "${parsed.name}" in the workspace. Nothing was run. Its files are untrusted.${found}`);
    });
  });
}
