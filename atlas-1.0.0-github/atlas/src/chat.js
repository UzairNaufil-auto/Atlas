// Chat state shared by the terminal and the desktop window: one agent plus the
// file its history is saved to.
import { Agent } from './agent.js';
import { bus } from './events.js';
import * as sessions from './sessions.js';

export function createChat() {
  const agent = new Agent();
  let session = null; // { file, title, created }; created on the first message
  let firstMessage = '';

  agent.onCheckpoint = () => {
    try {
      // A failed first turn is rolled back, so remove the file it had started.
      if (!agent.history.length) {
        if (session) sessions.deleteSession(session.file);
        session = null;
        return;
      }
      const now = new Date();
      if (!session) {
        const title = sessions.fallbackTitle(firstMessage);
        session = { file: sessions.newFileName(title, now), title, created: now.toISOString() };
      }
      sessions.saveSession(session.file, {
        title: session.title,
        created: session.created,
        updated: now.toISOString(),
        ...agent.snapshot(),
      });
    } catch (err) {
      bus.emit('save_error', { error: err.message });
    }
  };

  const api = {
    agent,
    get session() {
      return session;
    },

    // Returns { text, isFirst, index }. Call name() afterwards when isFirst.
    async send(line) {
      const isFirst = !session;
      if (isFirst) firstMessage = line;
      const index = agent.history.length;
      const text = await agent.send(line);
      return { text, isFirst, index };
    },

    // Replace your message at `index` and everything after it, then send again.
    // If sending fails, the chat is put back as it was.
    async edit(index, line) {
      if (agent.history[index]?.role !== 'user') throw new Error('Only your own messages can be edited.');
      const before = structuredClone(agent.snapshot());
      const previous = session;
      const cut = { ...before, history: before.history.slice(0, index) };
      // A summary that covers removed messages is no longer true: rebuild it later.
      if (index < before.summarizedUpTo) Object.assign(cut, { summary: '', summarizedUpTo: 0 });
      agent.load(cut);
      try {
        return await api.send(line);
      } catch (err) {
        agent.load(before);
        session = previous;
        agent.onCheckpoint();
        throw err;
      }
    },

    // Swap the placeholder title for a model-written one.
    async name() {
      if (!session) return;
      const current = session;
      const title = await sessions.makeTitle(agent.provider, firstMessage);
      if (session !== current) return; // the user moved to another chat meanwhile
      const old = session.file;
      session.title = title;
      session.file = sessions.newFileName(title, new Date(session.created));
      agent.onCheckpoint();
      if (session.file !== old) sessions.deleteSession(old);
    },

    reset() {
      agent.clear();
      session = null;
    },

    resume(file) {
      const data = sessions.loadSession(file);
      agent.load(data);
      session = { file, title: data.title, created: data.created };
      return data;
    },
  };
  return api;
}

// Tool arguments for the screen: long values are shortened one by one, so the
// result is still valid JSON and the file name is not lost.
export function clipArgs(raw, max = 1500) {
  try {
    return JSON.stringify(JSON.parse(raw), (_k, v) =>
      typeof v === 'string' && v.length > max ? `${v.slice(0, max)}… (${v.length} characters)` : v
    );
  } catch {
    return String(raw ?? '').slice(0, 4000);
  }
}

// "resume 1" without the slash: suggest the command instead of sending it.
export function missedSlash(line) {
  const text = String(line).trim().toLowerCase();
  if (/^(resume|delete) \d+$/.test(text) || /^(sessions|memory|setup|compact|status|models|exit|new)$/.test(text)) {
    return `/${text}`;
  }
  return null;
}
