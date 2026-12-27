// A session is one chat, saved as one JSON file in chat_history/.
import fs from 'node:fs';
import path from 'node:path';
import { getHome } from './config.js';

const dir = () => path.join(getHome(), 'chat_history');
const pad = (n) => String(n).padStart(2, '0');

export function slugify(title) {
  const slug = String(title)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'chat';
}

export function fallbackTitle(text) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
  return words.slice(0, 60) || 'New chat';
}

// Ask the model for a short title; fall back to the first words of the message.
export async function makeTitle(provider, text) {
  try {
    const res = await provider.client.chat.completions.create({
      model: provider.model,
      messages: [
        {
          role: 'user',
          content: `Write a title of 3 to 6 words for a chat that starts with the message below. Reply with the title only.\n\n${String(text).slice(0, 1000)}`,
        },
      ],
    });
    const title = res.choices?.[0]?.message?.content?.split('\n')[0].replace(/["'*#`]/g, '').trim();
    return title ? title.slice(0, 60) : fallbackTitle(text);
  } catch {
    return fallbackTitle(text);
  }
}

export function newFileName(title, now = new Date()) {
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = `${stamp}_${slugify(title)}`;
  let name = `${base}.json`;
  for (let i = 2; fs.existsSync(path.join(dir(), name)); i++) name = `${base}-${i}.json`;
  return name;
}

// Write to a temp file first so a crash cannot leave a half-written chat.
export function saveSession(file, data) {
  fs.mkdirSync(dir(), { recursive: true });
  const full = path.join(dir(), file);
  fs.writeFileSync(`${full}.tmp`, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(`${full}.tmp`, full);
}

export function loadSession(file) {
  return JSON.parse(fs.readFileSync(path.join(dir(), path.basename(file)), 'utf8'));
}

export function deleteSession(file) {
  fs.rmSync(path.join(dir(), path.basename(file)), { force: true });
}

// Newest first. Unreadable files are skipped rather than crashing the list.
export function listSessions() {
  if (!fs.existsSync(dir())) return [];
  const out = [];
  for (const file of fs.readdirSync(dir()).filter((f) => f.endsWith('.json'))) {
    try {
      const data = loadSession(file);
      if (!Array.isArray(data.history)) continue;
      out.push({ file, title: data.title || file, updated: data.updated || '' });
    } catch {
      // damaged file: ignore
    }
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}
