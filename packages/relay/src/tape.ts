import { readFileSync } from 'node:fs';
// The Pyth-on-Base tape: every signed Pyth Pro price update that other apps post in Base mainnet transactions (Veranta's
// keepers post one about every 0.4 s), read block by block from a Base mainnet RPC and decoded here. Each update is
// signed by Pyth; ClashyArena checks the signature with Pyth Pro's verifier on Base before it uses a price, so the relay
// can't change one. The relay keeps the last few minutes of updates in memory: the keeper submits them to start, knock
// out and settle games, the app reads the latest prices from /mkt/pyth/marks, and /history samples them once a minute.
//
// With a Pyth API key (PYTH_PRO_API_KEY) this could stream 200 ms updates for any feed straight from Pyth Pro; without
// one, the tape is limited to the ~13 feeds other apps post on Base. Nothing here is made up: if Base can't be read, the
// tape goes stale and every consumer sees how old it is.

const EVM_MAGIC = '2a22999a';
const PAYLOAD_MAGIC = '93c7d375';
const KEEP_MS = 15 * 60_000;
const SALE_KEEP_MS = 5 * 60_000;

/** Pyth Pro feed ids we know by name (Pyth's public symbol list); anything else on the tape is kept by id. */
export const FEEDS: Record<number, string> = {
  1: 'Crypto.BTC/USD', 2: 'Crypto.ETH/USD', 7: 'Crypto.USDC/USD', 271: 'Crypto.VVV/USD', 3183: 'FX.Index.EUR/USD',
  3188: 'Equity.Index.NVDA/USD', 3191: 'Equity.Index.AAPL/USD', 3192: 'Equity.Index.AMZN/USD', 3194: 'Equity.Index.GOOGL/USD',
  3262: 'Equity.Index.META/USD', 3264: 'Equity.Index.SNDK/USD', 3316: 'Equity.Index.SPCX/USD', 3618: 'Equity.Index.ANT/USD',
};

export type TapeUpdate = {
  /** the full signed update, as ClashyArena takes it */
  update: `0x${string}`;
  /** Pyth's timestamp, microseconds */
  tsMicros: number;
  /** feed id -> price (plain number, e.g. 61089.44) */
  prices: Map<number, number>;
  block: number;
  tx: string;
};

const WIDTH: Record<number, number> = { 0: 8, 1: 8, 2: 8, 3: 2, 4: 2, 5: 8, 9: 2, 10: 8, 11: 8 };

/** Every signed Pyth Pro update inside a transaction's calldata. */
export function decodeUpdates(input: string): { update: `0x${string}`; tsMicros: number; prices: Map<number, number> }[] {
  const hex = input.startsWith('0x') ? input.slice(2) : input;
  const out: { update: `0x${string}`; tsMicros: number; prices: Map<number, number> }[] = [];
  let i = 0;
  for (;;) {
    i = hex.indexOf(EVM_MAGIC, i);
    if (i < 0) break;
    if (i % 2) { i += 1; continue; } // not on a byte boundary
    if (i + 142 > hex.length) break;
    const len = parseInt(hex.slice(i + 138, i + 142), 16);
    const p = hex.slice(i + 142, i + 142 + len * 2);
    if (p.length !== len * 2 || p.slice(0, 8) !== PAYLOAD_MAGIC) { i += 8; continue; }
    try {
      const b = Buffer.from(p, 'hex');
      const tsMicros = Number(b.readBigUInt64BE(4));
      const feeds = b[13]!;
      let j = 14;
      const prices = new Map<number, number>();
      for (let f = 0; f < feeds; f++) {
        const id = b.readUInt32BE(j); j += 4;
        const props = b[j]!; j += 1;
        let price = 0n, expo = 0, hasExpo = false;
        for (let k = 0; k < props; k++) {
          const prop = b[j]!; j += 1;
          if (prop === 0) { price = b.readBigInt64BE(j); j += 8; }
          else if (prop === 4) { expo = b.readInt16BE(j); hasExpo = true; j += 2; }
          else if (WIDTH[prop] !== undefined) j += WIDTH[prop]!;
          else if (prop === 6 || prop === 7 || prop === 8 || prop === 12) j += b[j] ? 9 : 1;
          else throw new Error(`unknown property ${prop}`);
        }
        if (price > 0n && hasExpo) prices.set(id, Number(price) * 10 ** expo);
      }
      out.push({ update: `0x${hex.slice(i, i + 142 + len * 2)}`, tsMicros, prices });
    } catch { /* a truncated or unknown payload: skip it, never guess */ }
    i += 142 + len * 2;
  }
  return out;
}

export type SignedPriceProof = { txHash: string; block: number; publishTime: number };
export type FollowProof = { newest: SignedPriceProof; older: SignedPriceProof; gapSec: number };
export const signedPriceProof = (u: TapeUpdate): SignedPriceProof => ({ txHash: u.tx, block: u.block, publishTime: u.tsMicros / 1e6 });
/** Newest eligible older quote, never an arbitrary first quote or a narrow sampling window. */
export function signedMove(history: readonly TapeUpdate[], feed: number) {
  const quotes = history.filter((u) => u.prices.has(feed)).sort((a, b) => a.tsMicros - b.tsMicros);
  const now = quotes.at(-1);
  const then = now && quotes.findLast((u) => now.tsMicros - u.tsMicros >= 45e6 && now.tsMicros - u.tsMicros <= 900e6);
  if (!now || !then) return undefined;
  const a = then.prices.get(feed)!, b = now.prices.get(feed)!;
  const follow: FollowProof = { newest: signedPriceProof(now), older: signedPriceProof(then), gapSec: (now.tsMicros - then.tsMicros) / 1e6 };
  const side = b >= a ? 'long' as const : 'short' as const;
  return { side, follow, note: `follows the last signed move (${Math.round(follow.gapSec)} s): ${b >= a ? 'rose' : 'fell'} ${Math.abs((b / a - 1) * 100).toFixed(3)}%, so a ${side}` };
}

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
const rpcQueues = new Map<string, { tail: Promise<unknown>; next: number }>();
async function paced<T>(url: string, count: number, f: () => Promise<T>): Promise<T> {
  let q = rpcQueues.get(url);
  if (!q) { q = { tail: Promise.resolve(), next: 0 }; rpcQueues.set(url, q); }
  const p = q.tail.then(async () => {
    const delay = q!.next - Date.now();
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    q!.next = Date.now() + Math.ceil(count / 18 * 1000);
    return f();
  });
  q.tail = p.catch(() => undefined);
  return p;
}
const transientRpc = (why: string) => /limit|429|5\d\d|timeout|aborted|fetch failed|too many|temporar/i.test(why);
export function rpcClient(url: string, timeoutMs = 15_000): Rpc {
  let id = 0;
  return async (method, params) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await paced(url, 1, async () => {
          const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
          if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`);
          const j = (await r.json()) as { result?: unknown; error?: { message: string } };
          if (j.error) throw new Error(j.error.message);
          return j.result;
        });
      } catch (e) {
        if (attempt >= 4 || !transientRpc((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, Math.min(8000, 1000 * 2 ** attempt)));
      }
    }
  };
}

/** One bounded JSON-RPC batch avoids a request per 200 ms Base block while replaying the archive. */
export async function rpcBatch(url: string, calls: { method: string; params: unknown[] }[]): Promise<unknown[]> {
  if (!calls.length) return [];
  if (calls.length > 24) {
    const out: unknown[] = [];
    for (let i = 0; i < calls.length; i += 24) out.push(...await rpcBatch(url, calls.slice(i, i + 24)));
    return out;
  }
  // Keep public endpoints inside their per-second allowance even when the response arrives immediately.
  const body = JSON.stringify(calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c })));
  for (let attempt = 0; ; attempt++) {
    try {
      return await paced(url, calls.length, async () => {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`${url} batch answered HTTP ${r.status}`);
        const result = await r.json() as { id: number; result?: unknown; error?: { message: string } }[];
        if (!Array.isArray(result)) throw new Error(`RPC batch: ${JSON.stringify(result)}`);
        if (result.length !== calls.length) throw new Error('RPC batch returned an incomplete response');
        return calls.map((_, id) => { const item = result.find((x) => x.id === id); if (!item || item.error) throw new Error(item?.error?.message ?? 'RPC batch missing response'); return item.result; });
      });
    } catch (e) {
      if (attempt >= 4 || !transientRpc((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, Math.min(8000, 1000 * 2 ** attempt)));
    }
  }
}

const updates: TapeUpdate[] = [];
const latest = new Map<number, { price: number; ts: number }>();
let lastBlock = 0;
let lastReadAt = 0;
let lastError: string | undefined;
/** The keyed Pyth Pro source (runProTape): when it last answered, and why it didn't. */
let proAt = 0;
let proError: string | undefined;
let proOn = false;
const listeners = new Set<(u: TapeUpdate) => void>();

export function onTape(f: (u: TapeUpdate) => void) { listeners.add(f); return () => listeners.delete(f); }

/** Latest price per feed (ms timestamps), for /mkt/pyth/marks. */
export function tapeMarks() {
  const marks: Record<string, { symbol: string; price: number; ts: number }> = {};
  for (const [id, m] of latest) marks[String(id)] = { symbol: FEEDS[id] ?? `pyth-pro:${id}`, price: m.price, ts: m.ts };
  return { at: lastReadAt, block: lastBlock, error: lastError, marks, pro: { on: proOn, at: proAt, error: proError } };
}

/** The last `secs` of signed prices per feed (ms timestamps, oldest first), at most one point every 5 s unless the
 *  price moved, for /mkt/pyth/recent: a game that ranks recent moves opens on real history instead of collecting it. */
export function tapeRecent(secs: number) {
  const from = (tapeTime() - secs * 1000) * 1000;
  const feeds: Record<string, { symbol: string; points: [number, number][] }> = {};
  for (const u of updates) {
    if (u.tsMicros < from) continue;
    const t = Math.floor(u.tsMicros / 1000);
    for (const [id, price] of u.prices) {
      const f = (feeds[String(id)] ??= { symbol: FEEDS[id] ?? `pyth-pro:${id}`, points: [] });
      const last = f.points.at(-1);
      if (!last || (t > last[0] && (price !== last[1] || t - last[0] >= 5000))) f.points.push([t, price]);
    }
  }
  return { at: lastReadAt, secs, feeds };
}

/** The first update for `feed` stamped at or after `fromSec` (and no later than `toSec`), or undefined. */
export function firstAfter(feed: number, fromSec: number, toSec: number): TapeUpdate | undefined {
  return updates.find((u) => u.prices.has(feed) && u.tsMicros >= fromSec * 1e6 && u.tsMicros <= (toSec + 1) * 1e6 - 1);
}

/** One update holding both feeds, stamped in [fromSec, toSec]. */
export function firstWithBoth(a: number, b: number, fromSec: number, toSec: number): TapeUpdate | undefined {
  return updates.find((u) => u.prices.has(a) && u.prices.has(b) && u.tsMicros >= fromSec * 1e6 && u.tsMicros <= (toSec + 1) * 1e6 - 1);
}

/** The newest update holding `feed`. */
export function newest(feed: number): TapeUpdate | undefined {
  for (let i = updates.length - 1; i >= 0; i--) if (updates[i]!.prices.has(feed)) return updates[i];
  return undefined;
}

export function tapeUpdates(): readonly TapeUpdate[] { return updates; }

/** Snapshot the signed updates for the paid tape before accepting a payment. */
export function saleFeeds(tape: readonly TapeUpdate[], nowMs: number) {
  const feeds: Record<string, { symbol: string; price: number; publishTimeUs: number; update: string }> = {};
  for (const u of tape) {
    const age = nowMs - u.tsMicros / 1000;
    if (age < 0 || age >= SALE_KEEP_MS) continue;
    for (const [id, price] of u.prices) {
      if (!feeds[id] || feeds[id]!.publishTimeUs < u.tsMicros) {
        feeds[id] = { symbol: FEEDS[id] ?? `pyth-pro:${id}`, price, publishTimeUs: u.tsMicros, update: u.update };
      }
    }
  }
  return Object.keys(feeds).length ? feeds : null;
}

/** Files an update in time order and tells the listeners (the keeper, the price stream). */
export function ingestTapeUpdate(tu: TapeUpdate) {
  if (updates.some((x) => x.update === tu.update)) return;
  const at = updates.findIndex((x) => x.tsMicros > tu.tsMicros);
  if (at < 0) updates.push(tu); else updates.splice(at, 0, tu);
  for (const [id, price] of tu.prices) {
    const prev = latest.get(id);
    if (!prev || prev.ts <= tu.tsMicros / 1000) latest.set(id, { price, ts: Math.floor(tu.tsMicros / 1000) });
  }
  listeners.forEach((f) => f(tu));
}

/** Pyth Pro's REST API (https://docs.pyth.network/pro): with an API key from a free Pyth Terminal account
 *  (app.pyth.com), the relay asks for a fresh signed EVM update holding every Clashy coin once a second, so a game
 *  never waits for another Base app to post one. The bytes are the same format the block reader finds on Base, and
 *  ClashyArena checks them with Pyth Pro's verifier either way. Without a key this doesn't run.
 *  Not yet run against the live API (no key yet): the first call with a key logs exactly what came back. */
export async function runProTape(key: string, feeds: number[], opts: { log?: (s: string) => void; url?: string } = {}) {
  const url = opts.url ?? 'https://pyth-lazer.dourolabs.app/v1/latest_price';
  const log = opts.log ?? (() => {});
  proOn = true;
  let first = true;
  for (;;) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'fixed_rate@200ms', formats: ['evm'], jsonBinaryEncoding: 'hex', parsed: false, priceFeedIds: feeds, properties: ['price', 'exponent'] }),
        signal: AbortSignal.timeout(5_000),
      });
      if (r.status === 401 || r.status === 403) throw new Error(`Pyth Pro refused the API key (HTTP ${r.status})`);
      if (!r.ok) throw new Error(`Pyth Pro answered HTTP ${r.status}: ${(await r.text()).slice(0, 120)}`);
      const j = (await r.json()) as { evm?: { encoding?: string; data?: string } | null };
      const data = j.evm?.data;
      if (!data || j.evm?.encoding !== 'hex') throw new Error(`Pyth Pro sent no hex EVM update (got keys: ${Object.keys(j).join(', ')})`);
      const us = decodeUpdates(data.startsWith('0x') ? data : `0x${data}`);
      if (!us.length) throw new Error(`Pyth Pro's EVM update didn't decode (starts ${data.slice(0, 16)})`);
      for (const u of us) ingestTapeUpdate({ ...u, block: 0, tx: 'pyth-pro-api' });
      if (first) { log(`Pyth Pro API: signed updates flowing (${us[0]!.prices.size} feeds per update)`); first = false; }
      proAt = Date.now();
      proError = undefined;
      await new Promise((res) => setTimeout(res, 1000));
    } catch (e) {
      const m = (e as Error).message;
      if (m !== proError) log(`Pyth Pro API: ${m}`);
      proError = m;
      await new Promise((res) => setTimeout(res, 5000));
    }
  }
}

type TapeBlock = { number: string; timestamp: string; transactions: { hash: string; input: string }[] };
let replayTime: number | undefined;
/** Wall clock for live data, or the actual local block time during a historical fork test. */
export const tapeTime = () => replayTime ?? Date.now();
/** Veranta must not see even a fractional future timestamp on a whole-second fork clock. */
export const replayPriceReady = (u: Pick<TapeUpdate, 'tsMicros'>, nowMs: number) => u.tsMicros / 1000 <= nowMs;

function ingest(blk: TapeBlock, nowMs?: number, deferred?: TapeUpdate[]) {
  for (const tx of blk.transactions) {
    if (!tx.input.includes(EVM_MAGIC)) continue;
    for (const u of decodeUpdates(tx.input)) {
      const update = { ...u, block: Number(blk.number), tx: tx.hash };
      if (deferred && !replayPriceReady(update, nowMs!)) deferred.push(update); else ingestTapeUpdate(update);
    }
  }
  lastBlock = Number(blk.number);
}

/** Reads actual Base transactions. An opt-in Anvil replay starts at the fork's original block and
 * releases subsequent archive blocks only when the local chain reaches their timestamps. */
export async function runTape(upstreamRpc: string, opts: { log?: (s: string) => void; forkRpc?: string } = {}) {
  const rpc = rpcClient(upstreamRpc);
  const log = opts.log ?? (() => {});
  const replay = opts.forkRpc && process.env.CLASHY_REPLAY_FORK === '1' ? rpcClient(opts.forkRpc) : null;
  // A bounded, genuine archive manifest lets per-engine proofs hold the fork clock still during deployment.
  // Always re-read public transaction calldata; the manifest supplies hashes only, never prices or signatures.
  if (replay && process.env.CLASHY_REPLAY_TRANSACTIONS) {
    if (Number(await replay('eth_chainId', [])) !== 31337) throw new Error('Pinned tape requires a chain-31337 fork');
    const hashes = JSON.parse(readFileSync(process.env.CLASHY_REPLAY_TRANSACTIONS, 'utf8')) as string[];
    const recorded: TapeUpdate[] = [];
    for (let i = 0; i < hashes.length; i += 12) {
      const txs = await rpcBatch(upstreamRpc, hashes.slice(i, i + 12).map((hash) => ({ method: 'eth_getTransactionByHash', params: [hash] }))) as { input: string; hash: string; blockNumber: string }[];
      for (const tx of txs) {
        if (!tx?.blockNumber) throw new Error('Pinned tape transaction is unavailable in Base archive');
        for (const u of decodeUpdates(tx.input)) recorded.push({ ...u, block: Number(tx.blockNumber), tx: tx.hash });
      }
    }
    recorded.sort((a, b) => a.tsMicros - b.tsMicros);
    log(`Pinned fork: decoded ${recorded.length} genuine archive updates from ${hashes.length} Base transactions`);
    for (;;) {
      const block = await replay('eth_getBlockByNumber', ['latest', false]) as { timestamp: string };
      replayTime = Number(block.timestamp) * 1000;
      for (const u of recorded) if (replayPriceReady(u, replayTime) && u.tsMicros / 1000 >= replayTime - KEEP_MS) ingestTapeUpdate(u);
      lastReadAt = Date.now();
      lastBlock = Number(await replay('eth_blockNumber', []));
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  let pending: TapeBlock[] = [];
  const deferred: TapeUpdate[] = [];
  if (replay) {
    if (Number(await replay('eth_chainId', [])) !== 31337) throw new Error('Archive replay requires a chain-31337 Anvil fork');
    const node = await replay('anvil_nodeInfo', []) as { forkConfig: { forkBlockNumber: number } };
    lastBlock = Number(node.forkConfig.forkBlockNumber);
    if (!Number.isSafeInteger(lastBlock) || lastBlock <= 0) throw new Error('Archive replay needs a pinned Base fork block');
    // Read the preceding 15 minutes for follow legs, including when a reader joins a running fork.
    const local = await replay('eth_getBlockByNumber', ['latest', false]) as { timestamp: string };
    replayTime = Number(local.timestamp) * 1000;
    const cutoff = Number(local.timestamp) - 900;
    const beforeCutoff = async (n: number) => {
      const b = await rpc('eth_getBlockByNumber', [`0x${n.toString(16)}`, false]) as { timestamp: string } | null;
      return b && Number(b.timestamp) < cutoff;
    };
    let lo = Math.max(0, lastBlock - 5000), hi = lastBlock;
    while (hi - lo > 1) {
      const mid = Math.floor((hi + lo) / 2);
      if (await beforeCutoff(mid)) lo = mid; else hi = mid;
    }
    lastBlock = lo;
    log(`Replaying Base archive transactions from block ${lastBlock} on the fork clock`);
  }
  for (;;) {
    try {
      if (replay) {
        const local = await replay('eth_getBlockByNumber', ['latest', false]) as { timestamp: string };
        replayTime = Number(local.timestamp) * 1000;
        if (!pending.length) {
          pending = await rpcBatch(upstreamRpc, Array.from({ length: 48 }, (_, k) => ({ method: 'eth_getBlockByNumber', params: [`0x${(lastBlock + 1 + k).toString(16)}`, true] }))) as TapeBlock[];
          if (pending.some((b) => !b)) { pending = []; throw new Error('Archive block unavailable'); }
        }
        while (pending.length && Number(pending[0]!.timestamp) * 1000 <= replayTime) ingest(pending.shift()!, replayTime, deferred);
        for (let i = deferred.length - 1; i >= 0; i--) if (replayPriceReady(deferred[i]!, replayTime)) { ingestTapeUpdate(deferred[i]!); deferred.splice(i, 1); }
      } else {
        const head = Number(await rpc('eth_blockNumber', []));
        if (!lastBlock || head - lastBlock > 40) lastBlock = head - 6;
        const count = Math.max(0, Math.min(12, head - lastBlock));
        const blocks = await Promise.all(Array.from({ length: count }, (_, k) =>
          rpc('eth_getBlockByNumber', [`0x${(lastBlock + 1 + k).toString(16)}`, true]) as Promise<TapeBlock>));
        for (const blk of blocks) {
          if (!blk) break;
          ingest(blk);
        }
      }
      lastReadAt = Date.now();
      lastError = undefined;
      const cut = (tapeTime() - KEEP_MS) * 1000;
      while (updates.length && updates[0]!.tsMicros < cut) updates.shift();
      if (!replay || pending.length) await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      lastError = (e as Error).message;
      log(`tape: ${lastError}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
