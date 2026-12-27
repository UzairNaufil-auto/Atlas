// Serves the workspace on this computer only (127.0.0.1, random secret path), so a
// browser can open the pages Atlas builds without being given access to the disk.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveSafe, SECRET } from './tools/sandbox.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.woff2': 'font/woff2',
};
const token = crypto.randomBytes(16).toString('hex');
let started = null;

function serve(req, res) {
  const port = req.socket.localPort;
  const end = (code) => res.writeHead(code).end();
  if (req.headers.host !== `127.0.0.1:${port}` || req.method !== 'GET') return end(403);
  try {
    const [, given, ...rest] = decodeURIComponent(req.url.split(/[?#]/)[0]).split('/');
    if (given !== token) return end(403);
    const rel = rest.join('/');
    let file = resolveSafe(rel || '.');
    if (fs.statSync(file).isDirectory()) file = resolveSafe(path.posix.join(rel, 'index.html'));
    if ([...rel.split('/'), path.basename(file)].some((part) => SECRET.test(part) || part === '.git')) return end(403);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    end(404);
  }
}

export async function previewUrl(rel = '') {
  started ||= new Promise((resolve) => {
    const server = http.createServer(serve);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    server.unref();
  });
  const clean = String(rel).replaceAll('\\', '/').replace(/^\.\//, '');
  return `http://127.0.0.1:${await started}/${token}/${clean.split('/').map(encodeURIComponent).join('/')}`;
}
