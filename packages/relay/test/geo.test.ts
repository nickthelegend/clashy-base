// The US geofence, against the running relay: money moves from the US and its territories are refused (451) before
// anything is checked or sent; other countries go on to the normal checks. Country comes from the proxy's header
// (Cloudflare's CF-IPCountry). node --test packages/relay/test/geo.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
const RELAY = process.env.CLASHY_RELAY ?? 'http://127.0.0.1:8797';
const post = (path: string, country: string) => fetch(`${RELAY}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'cf-ipcountry': country }, body: '{}' });

test('US and territories are refused on every money route', async () => {
  for (const c of ['US', 'PR', 'GU', 'VI', 'AS', 'MP']) {
    for (const path of ['/relay', '/usdc-transfer', '/desk/open']) {
      const r = await post(path, c);
      assert.equal(r.status, 451, `${c} ${path}`);
      assert.match(((await r.json()) as { error: string }).error, /United States/);
    }
  }
});

test('other countries reach the normal checks, and /geo reports the block', async () => {
  const r = await post('/relay', 'IN');
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { error: string }).error, 'Missing req');
  const response = await fetch(`${RELAY}/geo`, { headers: { 'cf-ipcountry': 'US' } });
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const g = await response.json() as { blocked: boolean };
  assert.equal(g.blocked, true);
  const ok = (await (await fetch(`${RELAY}/geo`, { headers: { 'cf-ipcountry': 'GB' } })).json()) as { blocked: boolean };
  assert.equal(ok.blocked, false);
});
