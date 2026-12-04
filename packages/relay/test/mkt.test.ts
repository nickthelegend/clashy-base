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
test('CASHCAT, the meme Veranta lists that Coinbase doesn't, prices live on DexScreener through the cache', async () => {
  const pairs = JSON.parse((await mkt('/veranta/v2/pairs')).body).data as { from: string; isPairListed?: boolean }[];
  assert.ok(pairs.some((p) => p.from === 'CASHCAT' && p.isPairListed), 'Veranta lists CASHCAT');
  const search = await mkt('/dexscreener/latest/dex/search?q=CASHCAT');
  assert.equal(search.status, 200);
  const best = (JSON.parse(search.body).pairs as { chainId: string; baseToken: { symbol: string; address: string }; liquidity: { usd?: number } }[])
    .filter((p) => p.baseToken.symbol === 'CASHCAT').sort((a, b) => (b.liquidity.usd ?? 0) - (a.liquidity.usd ?? 0))[0];
  assert.ok(best && (best.liquidity.usd ?? 0) >= 50_000, 'CASHCAT has a pool with at least $50k of liquidity');
  const live = await mkt(`/dexscreener/tokens/v1/${best.chainId}/${best.baseToken.address}`);
  assert.equal(live.status, 200);
  assert.ok(Number(JSON.parse(live.body)[0].priceUsd) > 0);
  assert.equal((await mkt('/dexscreener/latest/dex/search?q=cashcat;drop')).status, 404);
  assert.equal((await mkt('/dexscreener/orders/v1/solana/x')).status, 404);
});
