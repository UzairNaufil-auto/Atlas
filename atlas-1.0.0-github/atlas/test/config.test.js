import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProvider, PROVIDERS, unwrapErrorArrays } from '../src/config.js';

test('Google array-wrapped error bodies are unwrapped so the SDK can read them', async () => {
  const stub = async () =>
    new Response('[{"error":{"code":404,"message":"model retired"}}]', {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  const res = await unwrapErrorArrays(stub)();
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: { code: 404, message: 'model retired' } });
});

test('successful responses and non-array errors pass through untouched', async () => {
  const ok = await unwrapErrorArrays(async () => new Response('{"a":1}', { status: 200 }))();
  assert.deepEqual(await ok.json(), { a: 1 });
  const plain = await unwrapErrorArrays(async () => new Response('{"error":"x"}', { status: 500 }))();
  assert.deepEqual(await plain.json(), { error: 'x' });
  const text = await unwrapErrorArrays(async () => new Response('oops', { status: 502 }))();
  assert.equal(await text.text(), 'oops');
});

test('missing key gives a readable error naming the variable', () => {
  const saved = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    assert.throws(() => makeProvider('gemini'), /Missing GEMINI_API_KEY/);
  } finally {
    if (saved !== undefined) process.env.GEMINI_API_KEY = saved;
  }
});

test('unknown provider is rejected with the available names', () => {
  assert.throws(() => makeProvider('nope'), /Unknown provider "nope".*gemini.*openrouter/);
});

test('both providers build with keys set and use their own base URLs', () => {
  process.env.GEMINI_API_KEY = 'test-g';
  process.env.OPENROUTER_API_KEY = 'test-o';
  const g = makeProvider('gemini');
  const o = makeProvider('openrouter');
  assert.equal(g.name, 'gemini');
  assert.equal(o.name, 'openrouter');
  assert.equal(g.client.baseURL, PROVIDERS.gemini.baseURL);
  assert.equal(o.client.baseURL, PROVIDERS.openrouter.baseURL);
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
});
