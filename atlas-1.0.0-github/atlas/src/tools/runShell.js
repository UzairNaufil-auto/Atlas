import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { bus } from '../events.js';
import { getWorkspace, getShellTimeoutMs, SHELL_MAX_OUTPUT, shellEnv } from '../config.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'run_shell',
    description:
      'Run a shell command with the workspace as the working directory. The user must ' +
      'approve each command. Commands are killed after a timeout, and output is truncated. ' +
      'The command cannot read input, so avoid interactive programs.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line to run.' },
      },
      required: ['command'],
    },
  },
};

export function validate({ command }) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new Error('command must be a non-empty string');
  }
}

export function describe({ command }) {
  return `RUN COMMAND (working folder: ${getWorkspace()}, timeout ${getShellTimeoutMs() / 1000}s):\n${command}`;
}

let runs = 0;

export function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGKILL'); // whole process group (spawned detached)
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

export function handler({ command }, { signal } = {}) {
  const cwd = getWorkspace();
  fs.mkdirSync(cwd, { recursive: true });
  const timeoutMs = getShellTimeoutMs();

  const id = ++runs;
  bus.emit('shell_start', { id, command, cwd });

  return new Promise((resolve) => {
    let output = '';
    let truncated = false;
    let settled = false;

    const child = spawn(command, {
      shell: true,
      cwd,
      env: shellEnv(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const finish = (text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const note = truncated ? `\n[output truncated at ${SHELL_MAX_OUTPUT} characters]` : '';
      bus.emit('shell_end', { id, status: text.replace(/^\[|\]$/g, '') });
      resolve(`${text}\n${output}${note}`.trimEnd());
    };

    const collect = (chunk) => {
      if (output.length >= SHELL_MAX_OUTPUT) {
        truncated = true; // keep draining the pipe, but stop storing
        return;
      }
      const piece = chunk.toString('utf8').slice(0, SHELL_MAX_OUTPUT - output.length);
      bus.emit('shell_output', { id, chunk: piece });
      output += chunk.toString('utf8');
      if (output.length > SHELL_MAX_OUTPUT) {
        output = output.slice(0, SHELL_MAX_OUTPUT);
        truncated = true;
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const timer = setTimeout(() => {
      killTree(child);
      finish(`[timed out after ${timeoutMs / 1000}s and was killed]`);
    }, timeoutMs);

    const onAbort = () => {
      killTree(child);
      finish('[stopped by the user and killed]');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => finish(`[could not start command: ${err.message}]`));
    child.on('close', (code, signal) =>
      finish(signal ? `[terminated by signal ${signal}]` : `exit code: ${code}`)
    );
  });
}
