import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchText, parseUrl, isPublicAddress, htmlToText } from '../src/tools/web.js';
import { parseResults, handler as search, describe } from '../src/tools/webSearch.js';
import { runTool } from '../src/tools/index.js';

test('private, loopback and tunnelled addresses are not public', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '0.0.0.0',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::', 'not-an-ip']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '93.184.215.14', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});

test('unsafe web addresses are refused before the user is asked', async () => {
  for (const url of ['file:///C:/secret.txt', 'ftp://x.com', 'http://localhost/', 'http://127.0.0.1/',
    'http://2130706433/', 'http://[::1]/', 'http://192.168.0.1/', 'https://user:pw@example.com/',
    'https://example.com:8080/', 'example.com']) {
    let asked = false;
    const r = await runTool('read_webpage', JSON.stringify({ url }), { approve: async () => (asked = true) });
    assert.equal(r.ok, false, url);
    assert.equal(asked, false, url);
  }
  assert.ok(parseUrl('https://example.com/a?b=1'));
});

test('web tools do nothing unless approved', async () => {
  const seen = [];
  for (const [name, args] of [['web_search', { query: 'atlas' }], ['read_webpage', { url: 'https://example.com' }]]) {
    const r = await runTool(name, JSON.stringify(args), { approve: async (q) => (seen.push(q.summary), false) });
    assert.match(r.content, /user denied/);
  }
  assert.match(seen[0], /atlas/);
  assert.match(seen[1], /https:\/\/example\.com\//);
});

test('fetch follows redirects, re-checks each hop and refuses non-text', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/go') return res.writeHead(302, { location: '/page' }).end();
    if (req.url === '/evil') return res.writeHead(302, { location: 'file:///etc/passwd' }).end();
    if (req.url === '/img') return res.writeHead(200, { 'content-type': 'image/png' }).end('x');
    if (req.url === '/big') return res.writeHead(200, { 'content-type': 'text/plain' }).end('a'.repeat(3_000_000));
    res.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Hi</h1>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const local = { allow: () => true, anyPort: true };
  try {
    assert.equal((await fetchText(`${base}/go`, local)).text, '<h1>Hi</h1>');
    await assert.rejects(fetchText(`${base}/evil`, local), /only http and https/);
    await assert.rejects(fetchText(`${base}/img`, local), /not a text page/);
    const big = await fetchText(`${base}/big`, local);
    assert.ok(big.truncated && big.text.length < 2_200_000);
  } finally {
    server.close();
  }
});

test('a name that resolves to this PC is blocked at connection time', async () => {
  // Uses a hosts-file name that passes the text checks but resolves to loopback.
  await assert.rejects(fetchText('http://ip6-localhost/'), /private address|ENOTFOUND/);
});

test('HTML becomes readable text without scripts', () => {
  const out = htmlToText('<head><style>x{}</style></head><script>steal()</script><h1>A &amp; B</h1><p>Two&nbsp;words&#33;</p>');
  assert.equal(out, 'A & B\n\nTwo words!');
});

test('search results are parsed, redirect links unwrapped and adverts skipped', () => {
  const html = `
    <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad=1">Advert</a>
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&amp;rut=abc">Example <b>Docs</b></a>
    <a class="result__snippet" href="x">All about <b>examples</b>.</a>`;
  assert.deepEqual(parseResults(html), [{ title: 'Example Docs', url: 'https://example.com/docs', snippet: 'All about examples .' }]);
});

const reply = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const ddgRefuses = async () => ({ status: 202, text: '' });

test('search uses Tavily keyless, then a key if one is set', async () => {
  const saved = process.env.TAVILY_API_KEY;
  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push({ url, ...options });
    return reply(200, { results: [{ title: 'T', url: 'https://example.com', content: 'C' }] })();
  };
  try {
    delete process.env.TAVILY_API_KEY;
    const out = await search({ query: 'atlas' }, { fetchImpl });
    assert.match(out, /Tavily search[\s\S]*https:\/\/example\.com/);
    assert.equal(sent[0].url, 'https://api.tavily.com/search');
    assert.equal(sent[0].headers['x-tavily-access-mode'], 'keyless');
    assert.equal(JSON.parse(sent[0].body).query, 'atlas');
    process.env.TAVILY_API_KEY = 'k';
    await search({ query: 'atlas' }, { fetchImpl });
    assert.equal(sent[1].headers.authorization, 'Bearer k');
  } finally {
    if (saved === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = saved;
  }
});

test('search falls back to DuckDuckGo, and says so when everything fails', async () => {
  const page = '<a class="result__a" href="https://example.org/">Fallback</a>';
  const out = await search({ query: 'x' }, { fetchImpl: reply(429, 'slow down'), fetchPage: async () => ({ status: 200, text: page }) });
  assert.match(out, /DuckDuckGo search[\s\S]*example\.org/);
  await assert.rejects(
    search({ query: 'x' }, { fetchImpl: reply(429, 'slow down'), fetchPage: ddgRefuses }),
    /SEARCH FAILED[\s\S]*Tavily \((with your key|no key loaded)\): status 429 slow down[\s\S]*DuckDuckGo: refused/
  );
});

test('the approval text names every service that may get the query', () => {
  assert.match(describe({ query: 'q' }), /Tavily; DuckDuckGo if that fails/);
  process.env.ATLAS_SEARCH = 'duckduckgo';
  try {
    assert.doesNotMatch(describe({ query: 'q' }), /Tavily/);
  } finally {
    delete process.env.ATLAS_SEARCH;
  }
});
