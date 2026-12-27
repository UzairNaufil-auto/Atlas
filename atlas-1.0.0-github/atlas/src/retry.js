// Retries a model request after a temporary failure. Tools are never retried,
// because doing an action twice is not safe.
const WAITS = [2000, 5000, 10000];
const MAX_WAIT = 60000;

export function isTemporary(err) {
  if (err?.status) return [408, 429, 500, 502, 503, 504].includes(err.status);
  return /connection|fetch failed|network|timed? ?out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|premature close|socket/i.test(
    `${err?.name} ${err?.message} ${err?.cause?.message ?? ''}`
  );
}

// Milliseconds to wait before attempt `n` (0-based), or null to give up.
export function retryDelay(err, n) {
  if (n >= WAITS.length || !isTemporary(err)) return null;
  const header = err.headers?.get?.('retry-after') ?? err.headers?.['retry-after'];
  const asked = Number(header) * 1000;
  if (asked > MAX_WAIT) return null; // e.g. a daily limit: waiting will not help
  if (process.env.ATLAS_RETRY_MS) return Number(process.env.ATLAS_RETRY_MS);
  return Math.max(asked || 0, WAITS[n]);
}
