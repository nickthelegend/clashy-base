// Sign in with a Base wallet, no new wallet feature needed. The server hands out a one-time nonce; the app signs a fixed
// sign-in text carrying it with EIP-191 personal_sign (not a transaction: it can never move anything), and the server
// recovers the secp256k1 signer with viem's verifyMessage and checks it is the wallet that asked. Privy's embedded
// wallets and the device test wallets sign messages silently, so this works for both.
// A session is an HMAC token: v1.<wallet>.<expiry>.<mac>, where wallet is the lower-case 0x address. The secret comes
// from CLASHY_SOCIAL_SECRET (or a random one kept in the data folder for local runs) and is never logged.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyMessage } from 'viem';
import { walletId } from './wallet.ts';

const NONCE_TTL = 5 * 60_000;
export const SESSION_TTL = 7 * 24 * 3600_000;

export function loadSecret(dataDir: string, prod: boolean): Buffer {
  const env = process.env.CLASHY_SOCIAL_SECRET;
  if (env) {
    if (env.length < 32) throw new Error('Setup required: CLASHY_SOCIAL_SECRET must be at least 32 characters');
    return Buffer.from(env, 'utf8');
  }
  if (prod) throw new Error('Setup required: CLASHY_SOCIAL_SECRET (a long random string) is needed outside the local stack');
  const file = join(dataDir, '.session-secret');
  if (!existsSync(file)) writeFileSync(file, randomBytes(48).toString('hex'), { mode: 0o600 });
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'utf8');
}

const nonces = new Map<string, { wallet: string; exp: number }>();
export function challenge(address: string) {
  const wallet = walletId(address);
  if (!wallet) throw new HttpError(400, 'wallet: a Base address (0x + 40 hex)');
  const now = Date.now();
  for (const [k, v] of nonces) if (v.exp < now) nonces.delete(k);
  if (nonces.size > 50_000) throw new HttpError(503, 'Too many sign-ins in flight. Try again in a minute.');
  const nonce = randomBytes(16).toString('hex');
  nonces.set(nonce, { wallet, exp: now + NONCE_TTL });
  return { nonce, message: signInText(wallet, nonce) };
}
export const signInText = (wallet: string, nonce: string) => `Sign in to Clashy\nWallet: ${wallet}\nNonce: ${nonce}`;

/** Checks the personal_sign signature (0x + 65 bytes) over this nonce's sign-in text; returns the wallet it proves. */
export async function verifySignIn(nonce: string, signature: string): Promise<string> {
  const pending = nonces.get(nonce);
  if (!pending || pending.exp < Date.now()) throw new HttpError(401, 'This sign-in expired. Try again.');
  nonces.delete(nonce);
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new HttpError(400, 'signature: 0x + 65 bytes of hex');
  let ok = false;
  try {
    ok = await verifyMessage({ address: pending.wallet as `0x${string}`, message: signInText(pending.wallet, nonce), signature: signature as `0x${string}` });
  } catch {
    throw new HttpError(400, 'signature: not a valid secp256k1 signature');
  }
  if (!ok) throw new HttpError(401, 'The signature does not match this wallet');
  return pending.wallet;
}

export function issueToken(secret: Buffer, wallet: string) {
  const exp = Date.now() + SESSION_TTL;
  const body = `v1.${wallet}.${exp}`;
  return { token: `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`, expires: exp };
}
/** The wallet a session token belongs to, or null when it is missing, forged or expired. */
export function readToken(secret: Buffer, header?: string): string | null {
  const t = /^Bearer (v1\.0x[0-9a-f]{40}\.\d{13}\.[A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
  if (!t) return null;
  const [v, wallet, exp, mac] = t.split('.');
  const want = createHmac('sha256', secret).update(`${v}.${wallet}.${exp}`).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want) || Number(exp) < Date.now()) return null;
  return wallet;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}
