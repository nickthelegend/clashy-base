import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheBackoffMs, mkt } from '../src/mkt.ts';
test('rate limit backoff grows, honors Retry-After, and stays bounded', () => {
  assert.equal(cacheBackoffMs(1, null), 30_000);
  assert.equal(cacheBackoffMs(2, null), 60_000);
  assert.equal(cacheBackoffMs(1, '120'), 120_000);
  assert.equal(cacheBackoffMs(1, new Date(120_000).toUTCString(), 0), 120_000);
  assert.equal(cacheBackoffMs(20, '999999'), 900_000);
});
test('concurrent real catalog requests share the cached body and report its age', async () => {
  const rs = await Promise.all(Array.from({ length: 5 }, () => mkt('/veranta/v2/pairs')));
  for (const r of rs) {
    assert.equal(r.status, 200);
    assert.equal(r.body, rs[0]!.body);
    assert.match(r.headers!.Age!, /^\d+$/);
    assert.ok(Array.isArray(JSON.parse(r.body).data));
  }
});
