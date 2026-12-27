import { fetchText, parseUrl, htmlToText, untrusted } from './web.js';

const MAX_CHARS = 15000;
export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'read_webpage',
    description:
      'Read the text of one public web page. Use only when the user asks you to look something up or read a page. The user must approve.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Full address, starting with https://' } },
      required: ['url'],
    },
  },
};

export function validate({ url }) {
  parseUrl(url);
}

export function describe({ url }) {
  return `OPEN WEB PAGE:\n${parseUrl(url).href}`;
}

export async function handler({ url }) {
  const page = await fetchText(url);
  if (page.status >= 400) throw new Error(`the site answered with error ${page.status}`);
  let text = /html/i.test(page.type) || /^\s*</.test(page.text) ? htmlToText(page.text) : page.text;
  if (!text) return 'The page has no readable text (it may need JavaScript).';
  if (text.length > MAX_CHARS || page.truncated) text = `${text.slice(0, MAX_CHARS)}\n[page truncated]`;
  return untrusted(page.url, text);
}
