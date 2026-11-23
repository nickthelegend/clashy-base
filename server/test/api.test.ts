// End to end against a real server process: wallets sign in with real secp256k1 personal_sign signatures (viem
// accounts), then follow, request, accept, message and read. Nothing is mocked. Run: npm test (in server/).
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

const PORT = 18791 + Math.floor(Math.random() * 500);
const URL_ = `http://127.0.0.1:${PORT}`;
const INDEXER = 'i'.repeat(48);
let proc: ChildProcess;
let dir: string;

/** addr: the lower-case wallet id the server uses; account.address is the checksummed form. */
type W = { addr: string; account: PrivateKeyAccount; token?: string };
function wallet(): W {
  const account = privateKeyToAccount(generatePrivateKey());
  return { addr: account.address.toLowerCase(), account };
}
async function call(method: string, path: string, w?: W, body?: unknown) {
  const r = await fetch(URL_ + path, { method, headers: { 'content-type': 'application/json', ...(w?.token ? { authorization: `Bearer ${w.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
}
async function signIn(w: W, tamper?: 'other' | 'text' | 'garbage') {
  // the app sends its checksummed address; the server keys it lower-case
  const c = await call('POST', '/v1/auth/challenge', undefined, { wallet: w.account.address });
  assert.equal(c.status, 200);
  assert.equal(c.json.message, `Sign in to Clashy\nWallet: ${w.addr}\nNonce: ${c.json.nonce}`);
  const signer = tamper === 'other' ? wallet().account : w.account;
  const signature = tamper === 'garbage' ? `0x${'ab'.repeat(65)}` : await signer.signMessage({ message: tamper === 'text' ? 'Sign in to something else' : c.json.message });
  return call('POST', '/v1/auth/verify', undefined, { nonce: c.json.nonce, signature });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'clashy-social-'));
  proc = spawn(process.execPath, ['src/index.ts'], { env: { ...process.env, PORT: String(PORT), CLASHY_DATA: dir, CLASHY_ENV: 'local', CLASHY_INDEXER_SECRET: INDEXER, ...(process.env.TEST_DATABASE_URL ? { CLASHY_DATABASE_URL: process.env.TEST_DATABASE_URL } : {}) }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(URL_ + '/health')).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { proc.kill(); rmSync(dir, { recursive: true, force: true }); });


const ann = wallet(), bo = wallet(), cy = wallet();

test('sign-in accepts the wallet’s own signature and refuses forgeries', async () => {
  for (const [tamper, status] of [['other', 401], ['text', 401], ['garbage', 400]] as const) {
    const r = await signIn(ann, tamper);
    assert.equal(r.status, status, `${tamper}: ${JSON.stringify(r.json)}`);
  }
  for (const w of [ann, bo, cy]) {
    const r = await signIn(w);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    w.token = r.json.token;
  }
  // a nonce works once
  const c = await call('POST', '/v1/auth/challenge', undefined, { wallet: bo.addr });
  const signature = await bo.account.signMessage({ message: c.json.message });
  assert.equal((await call('POST', '/v1/auth/verify', undefined, { nonce: c.json.nonce, signature })).status, 200);
  assert.equal((await call('POST', '/v1/auth/verify', undefined, { nonce: c.json.nonce, signature })).status, 401);
  // not an address
  assert.equal((await call('POST', '/v1/auth/challenge', undefined, { wallet: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr' })).status, 400);
  // a forged token is just signed out
  assert.equal((await call('GET', '/v1/inbox', { ...ann, token: ann.token!.slice(0, -2) + 'AA' })).status, 401);
});

test('public follow is instant; a private account gets a request it can accept', async () => {
  assert.equal((await call('POST', `/v1/follow/${bo.addr}`, ann)).json.follow, 'accepted');
  assert.equal((await call('PUT', '/v1/me/profile', cy, { bio: 'perps only', private: true })).status, 200);
  assert.equal((await call('POST', `/v1/follow/${cy.addr}`, ann)).json.follow, 'pending');
  const inbox = (await call('GET', '/v1/inbox', cy)).json;
  assert.equal(inbox.followRequests.length, 1);
  assert.equal(inbox.followRequests[0].who, ann.addr);
  assert.equal((await call('POST', `/v1/requests/${ann.addr}/accept`, cy)).status, 200);
  const prof = (await call('GET', `/v1/profile/${cy.addr}`, ann)).json;
  assert.equal(prof.followers, 1);
  assert.equal(prof.bio, 'perps only');
  assert.equal(prof.you.follow, 'accepted');
  const annNotes = (await call('GET', '/v1/inbox', ann)).json.notifications;
  assert.ok(annNotes.some((n: { kind: string; actor: string }) => n.kind === 'follow_accept' && n.actor === cy.addr));
  assert.equal((await call('PUT', '/v1/me/profile', cy, { link: 'javascript:alert(1)' })).status, 400);
  assert.equal((await call('POST', `/v1/follow/${ann.addr}`, ann)).status, 400);
});

test('messages: requests until you reply, unread counts and read receipts', async () => {
  const sent = await call('POST', `/v1/dm/${bo.addr}`, cy, { body: 'gm, want a 5 USDC clash?' });
  assert.equal(sent.status, 200);
  let inbox = (await call('GET', '/v1/inbox', bo)).json;
  assert.equal(inbox.counts.messageRequests, 1, 'bo does not follow cy: a request');
  await call('POST', `/v1/dm/${cy.addr}`, bo, { body: 'you are on' });
  inbox = (await call('GET', '/v1/inbox', bo)).json;
  assert.equal(inbox.counts.messageRequests, 0, 'replying accepts it');
  const cyInbox = (await call('GET', '/v1/inbox', cy)).json;
  assert.equal(cyInbox.threads[0].unread, 1);
  const t = (await call('GET', `/v1/dm/${bo.addr}`, cy)).json;
  assert.deepEqual(t.messages.map((x: { body: string }) => x.body), ['gm, want a 5 USDC clash?', 'you are on']);
  await call('POST', `/v1/dm/${bo.addr}/read`, cy, { id: t.messages[1].id });
  assert.equal((await call('GET', '/v1/inbox', cy)).json.threads[0].unread, 0);
  assert.equal((await call('GET', `/v1/dm/${cy.addr}`, bo)).json.theirRead, t.messages[1].id, 'bo sees it was read');
  assert.equal((await call('POST', `/v1/dm/${bo.addr}`, cy, { body: '   ' })).status, 400);
  assert.equal((await call('GET', `/v1/dm/${bo.addr}`)).status, 401);
});

test('archive: only the indexer writes; posts are public; squad history is for members only', async () => {
  const clan = String(1 + Math.floor(Math.random() * 1e6)), refkey = `0x${'0'.repeat(24)}${wallet().addr.slice(2)}`;
  const seq = 1_000_000 + Math.floor(Math.random() * 1e6);
  const batch = {
    posts: [{ seq, author: ann.addr, ts: 1795000000, kind: 4, refkey, replyTo: null, text: 'ETH to 5k', likes: 2, replies: 0 }],
    chat: [{ clan, ch: 0, i: 7, author: bo.addr, ts: 1795000001, kind: 0, refkey, text: 'gm squad' }],
    members: [{ clan, wallets: [bo.addr] }],
  };
  const post = (h: Record<string, string>, b: unknown) => fetch(URL_ + '/internal/archive', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) });
  assert.equal((await post({}, batch)).status, 401);
  assert.equal((await post({ 'x-clashy-indexer': 'i'.repeat(47) + 'j' }, batch)).status, 401);
  assert.equal((await post({ 'x-clashy-indexer': INDEXER }, { posts: [{ ...batch.posts[0], author: 'not-a-wallet' }] })).status, 400);
  assert.equal((await post({ 'x-clashy-indexer': INDEXER }, { chat: [{ ...batch.chat[0], clan: bo.addr }] })).status, 400, 'squads are ids, not addresses');
  assert.equal((await post({ 'x-clashy-indexer': INDEXER }, batch)).status, 200);
  assert.equal((await post({ 'x-clashy-indexer': INDEXER }, { posts: [{ ...batch.posts[0], likes: 5 }] })).status, 200, 'likes update in place');
  const one = (await call('GET', `/v1/posts/${seq}`)).json;
  assert.equal(one.text, 'ETH to 5k'); assert.equal(one.likes, 5); assert.equal(one.replyTo, null);
  const mine = (await call('GET', `/v1/posts?author=${ann.addr}`)).json.posts;
  assert.ok(mine.some((x: { seq: number }) => x.seq === seq));
  assert.equal((await call('GET', `/v1/chat/${clan}/0`, bo)).json.messages[0].text, 'gm squad');
  assert.equal((await call('GET', `/v1/chat/${clan}/0`, ann)).status, 403, 'not a member');
  assert.equal((await call('GET', `/v1/chat/${clan}/0`)).status, 401);
  assert.equal((await call('GET', `/v1/chat/${bo.addr}/0`, bo)).status, 400);
  assert.equal((await call('GET', '/v1/posts/999999999999')).status, 404);
});
