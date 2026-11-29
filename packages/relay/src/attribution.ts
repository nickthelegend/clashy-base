// Base Builder Codes (ERC-8021): every transaction Clashy's relay sends on Base carries Clashy's Builder Code as a
// calldata suffix, so Base attributes the activity to Clashy (docs.base.org/specifications/builder-codes).
//
// Schema 0, byte for byte as ox's Attribution.toDataSuffix (ox 0.15.1, src erc8021/Attribution):
//   codes (ASCII, comma-delimited) ∥ codesLength (1 byte) ∥ schemaId 0x00 (1 byte) ∥ 0x80218021802180218021802180218021
// Contracts ignore trailing calldata, so nothing on chain changes. Contract creations are never suffixed (a creation's
// constructor arguments are read from the end of its init code).
//
// The code comes from CLASHY_BUILDER_CODE (Base Dashboard -> Settings -> Project Settings -> Builder Code). Without it
// the relay sends plain transactions and /info says "Setup required".
import type { Hex } from 'viem';

export const ERC8021_MARKER = '80218021802180218021802180218021';

export function toDataSuffix(codes: string[]): Hex {
  for (const c of codes) if (!/^[\x21-\x2b\x2d-\x7e]{1,32}$/.test(c)) throw new Error(`Builder Code ${JSON.stringify(c)}: printable ASCII, no commas, 1 to 32 characters`);
  const ascii = Buffer.from(codes.join(','), 'ascii');
  if (ascii.length > 255) throw new Error('Builder Codes: at most 255 bytes in all');
  return `0x${ascii.toString('hex')}${ascii.length.toString(16).padStart(2, '0')}00${ERC8021_MARKER}`;
}

/** The ERC-8021 schema-0 codes at the end of some calldata, or null (the offchain parser's algorithm, in reverse). */
export function fromCalldata(data: Hex): string[] | null {
  const h = data.slice(2).toLowerCase();
  if (h.length < 36 || !h.endsWith(ERC8021_MARKER)) return null;
  if (h.slice(-34, -32) !== '00') return null; // schema 0 only
  const len = parseInt(h.slice(-36, -34), 16);
  const end = h.length - 36;
  if (len === 0 || end - len * 2 < 0) return null;
  return Buffer.from(h.slice(end - len * 2, end), 'hex').toString('ascii').split(',');
}

/** The suffix for this relay, or null when CLASHY_BUILDER_CODE is unset. Throws on a malformed code. */
export function builderSuffix(): Hex | null {
  const c = (process.env.CLASHY_BUILDER_CODE ?? '').trim();
  return c ? toDataSuffix([c]) : null;
}

export const builderStatus = () =>
  process.env.CLASHY_BUILDER_CODE ? { code: process.env.CLASHY_BUILDER_CODE, suffix: builderSuffix() }
    : { setup: 'Setup required: CLASHY_BUILDER_CODE (register Clashy on Base Dashboard and copy its Builder Code)' };

const add = (data: Hex | undefined, s: Hex) => `${data ?? '0x'}${s.slice(2)}` as Hex;

/**
 * The same wallet client, with the Builder Code appended to every writeContract and sendTransaction it makes (not to
 * contract creations). With no code set, it is returned unchanged.
 */
export function attributed<W extends object>(wallet: W): W {
  const s = builderSuffix();
  if (!s) return wallet;
  const w = wallet as unknown as { writeContract: (a: { dataSuffix?: Hex }) => Promise<Hex>; sendTransaction: (a: { data?: Hex; to?: string | null }) => Promise<Hex> };
  const write = w.writeContract.bind(w), send = w.sendTransaction.bind(w);
  return Object.assign(Object.create(Object.getPrototypeOf(wallet)), wallet, {
    writeContract: (a: { dataSuffix?: Hex }) => write({ ...a, dataSuffix: add(a.dataSuffix, s) }),
    sendTransaction: (a: { data?: Hex; to?: string | null }) => send(a.to ? { ...a, data: add(a.data, s) } : a),
  });
}
