import fs from 'node:fs';
import path from 'node:path';
import { getWorkspace } from '../config.js';

function inside(root, target) {
  const rel = path.relative(root, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false; // different drive on Windows
  return rel !== '..' && !rel.startsWith('..' + path.sep);
}

// Files that usually hold keys. Reading needs no approval, so tools skip them.
export const SECRET = /^(\.env(\.(?!example$|sample$).*)?|.*\.(pem|key|pfx|p12)|id_(rsa|ed25519|ecdsa))$/i;

// Shared checks on the raw model-supplied path.
function checkRaw(p) {
  if (typeof p !== 'string' || p.length === 0) {
    throw new Error('path must be a non-empty string');
  }
  if (path.isAbsolute(p)) {
    throw new Error('Absolute paths are not allowed. Use a path relative to the workspace.');
  }
  // Blocks Windows drive-relative paths ("C:foo") and NTFS alternate data streams ("a.txt:x").
  if (p.includes(':')) {
    throw new Error('Paths containing ":" are not allowed.');
  }
}

function realRoot() {
  const workspace = getWorkspace();
  fs.mkdirSync(workspace, { recursive: true });
  return fs.realpathSync(workspace);
}

// Resolve an EXISTING path inside the workspace. Throws if it is not a string, is
// absolute, escapes the workspace (.. or symlink), or does not exist.
export function resolveSafe(p) {
  checkRaw(p);
  const root = realRoot();
  const target = path.resolve(root, p);
  if (!inside(root, target)) {
    throw new Error('Path is outside the workspace and is not allowed.');
  }
  let real;
  try {
    real = fs.realpathSync(target);
  } catch {
    throw new Error(`Not found: ${p}`);
  }
  if (!inside(root, real)) {
    throw new Error('Path resolves outside the workspace (symlink) and is not allowed.');
  }
  return real;
}

// Resolve a path for WRITING (the file may not exist yet). Returns
// { abs, exists, size }. Missing parent folders are allowed (the caller creates
// them) but every existing ancestor must resolve inside the workspace, and
// writing through a symlink is refused outright.
export function resolveForWrite(p) {
  checkRaw(p);
  const root = realRoot();
  const target = path.resolve(root, p);
  if (!inside(root, target)) {
    throw new Error('Path is outside the workspace and is not allowed.');
  }
  if (target === root) {
    throw new Error('Cannot write to the workspace root itself. Give a file name.');
  }

  // Find the nearest ancestor (or the target itself) that exists.
  let existing = target;
  const rest = [];
  for (;;) {
    try {
      fs.lstatSync(existing);
      break;
    } catch {
      rest.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }

  const stat = fs.lstatSync(existing);
  if (rest.length === 0) {
    if (stat.isSymbolicLink()) {
      throw new Error('Writing through a symlink is not allowed.');
    }
    if (stat.isDirectory()) {
      throw new Error(`${p} is a directory, not a file.`);
    }
    const real = fs.realpathSync(existing);
    if (!inside(root, real)) {
      throw new Error('Path resolves outside the workspace and is not allowed.');
    }
    return { abs: real, exists: true, size: stat.size };
  }

  // The target does not exist: the nearest existing ancestor must be a real
  // directory inside the workspace.
  const realAncestor = fs.realpathSync(existing);
  if (!inside(root, realAncestor)) {
    throw new Error('Path resolves outside the workspace (symlink) and is not allowed.');
  }
  if (!fs.statSync(realAncestor).isDirectory()) {
    throw new Error(`A parent of ${p} is a file, not a folder.`);
  }
  return { abs: path.join(realAncestor, ...rest), exists: false, size: 0 };
}
