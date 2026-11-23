// Base wallet ids: a 0x address, 20 bytes of hex. The server keeps and compares them lower-case.
const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** A Base address (any case). */
export const isAddress = (s: unknown): s is string => typeof s === 'string' && ADDR.test(s);
/** A Base address already in the lower-case form the server stores. */
export const isWallet = (s: unknown): s is string => typeof s === 'string' && /^0x[0-9a-f]{40}$/.test(s);
/** The lower-case wallet id of an address, or null when it is not one. */
export const walletId = (s: unknown): string | null => (isAddress(s) ? s.toLowerCase() : null);
/** A squad id on ClashyClans: a whole number from 1, as a string. */
export const isClan = (s: unknown): s is string => typeof s === 'string' && /^[1-9]\d{0,9}$/.test(s);
/** A post or message ref: the 32-byte value ClashySocial stores, as 0x + 64 lower-case hex. */
export const isRef = (s: unknown): s is string => typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s);
