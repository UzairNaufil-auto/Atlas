// Web search with replaceable backends. Tavily's JSON API is tried first (works
// without a key, rate-limited); DuckDuckGo's plain HTML page is the fallback.
// A refusal is reported, never worked around.
import { fetchText, htmlToText, untrusted } from './web.js';

export const requiresApproval = true;

export const schema = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the internet. Use only when the user asks you to search or look something up. The user must approve. Returns titles, addresses and snippets. Always include search words, not only a site: filter; to open a known address use read_webpage.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search words.' } },
      required: ['query'],
    },
  },
};

export function validate({ query }) {
  if (typeof query !== 'string' || !query.trim()) throw new Error('query must be a non-empty string');
  if (query.length > 300) throw new Error('query is too long (limit 300 characters)');
}

const NAMES = { tavily: 'Tavily', duckduckgo: 'DuckDuckGo' };

// ATLAS_SEARCH=tavily or duckduckgo restricts search to that one service.
function chosenBackends() {
  const only = (process.env.ATLAS_SEARCH || '').trim().toLowerCase();
  if (!only) return Object.keys(NAMES);
  if (!Object.hasOwn(NAMES, only)) throw new Error('ATLAS_SEARCH must be "tavily" or "duckduckgo"');
  return [only];
}

export function describe({ query }) {
  const [first, ...rest] = chosenBackends().map((b) => NAMES[b]);
  const services = rest.length ? `${first}; ${rest.join(', ')} if that fails` : first;
  return `SEARCH THE WEB (${services}) FOR:\n${query}`;
}

export function parseResults(html, max = 6) {
  const results = [];
  // Each result starts at its title link; the snippet follows before the next one.
  for (const block of html.split(/(?=<a[^>]+class="result__a")/)) {
    const link = block.match(/^<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    let url = link[1].replace(/&amp;/g, '&');
    const wrapped = url.match(/[?&]uddg=([^&]+)/);
    if (wrapped) {
      try {
        url = decodeURIComponent(wrapped[1]);
      } catch {
        continue;
      }
    }
    if (!/^https?:\/\//.test(url) || url.includes('duckduckgo.com/y.js')) continue; // adverts
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    results.push({ title: htmlToText(link[2]), url, snippet: snippet ? htmlToText(snippet[1]) : '' });
    if (results.length >= max) break;
  }
  return results;
}

async function tavily(query, fetchImpl) {
  const key = process.env.TAVILY_API_KEY;
  const res = await fetchImpl('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: `Bearer ${key}` } : { 'x-tavily-access-mode': 'keyless' }),
    },
    body: JSON.stringify({ query, max_results: 6 }),
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const why = (await res.text()).replace(/\s+/g, ' ').slice(0, 200);
    throw new Error(`status ${res.status} ${why}`.trim());
  }
  const data = await res.json();
  if (!Array.isArray(data?.results)) throw new Error('unexpected reply format');
  return data.results
    .filter((r) => /^https?:\/\//.test(r?.url))
    .slice(0, 6)
    .map((r) => ({ title: String(r.title || r.url), url: r.url, snippet: String(r.content || '').slice(0, 600) }));
}

async function duckduckgo(query, fetchImpl, fetchPage) {
  const page = await fetchPage(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
  const results = page.status === 200 ? parseResults(page.text) : [];
  if (!results.length && (page.status !== 200 || /anomaly|challenge-form/i.test(page.text))) {
    throw new Error(`refused the automated search (status ${page.status})`);
  }
  return results;
}

const BACKENDS = { tavily, duckduckgo };

// The second argument exists for tests, which must not use the network.
export async function handler({ query }, { fetchImpl = fetch, fetchPage = fetchText } = {}) {
  const failures = [];
  for (const name of chosenBackends()) {
    try {
      const results = await BACKENDS[name](query, fetchImpl, fetchPage);
      if (!results.length) {
        failures.push(`${NAMES[name]}: no results`);
        continue;
      }
      const list = results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n');
      return untrusted(`a ${NAMES[name]} search`, list);
    } catch (err) {
      const how = name === 'tavily' ? (process.env.TAVILY_API_KEY ? ' (with your key)' : ' (no key loaded)') : '';
      failures.push(`${NAMES[name]}${how}: ${err.cause?.message || err.message}`);
    }
  }
  throw new Error(
    `SEARCH FAILED, nothing was verified. ${failures.join('; ')}. ` +
      'Tell the user the search failed. If you add anything from memory, say it is unverified and may be out of date.'
  );
}
