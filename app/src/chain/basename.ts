// Basenames (Nov 29): a player's Basename (alice.base.eth), from the relay's /basename (checked forward and back on
// Base's own resolvers, packages/relay/src/basenames.ts). null until it loads, and when the wallet has none.
import { useEffect, useState } from 'react';
import { NET, type Address } from './client';

const cache = new Map<string, Promise<string | null>>();
export function basenameOf(a: Address): Promise<string | null> {
  const k = a.toLowerCase();
  if (!cache.has(k)) {
    const p = fetch(`${NET.sponsor}/basename/${a}`).then((r) => (r.ok ? r.json() : null)).then((j) => (j as { name?: string | null } | null)?.name ?? null).catch(() => null);
    cache.set(k, p);
  }
  return cache.get(k)!;
}
export function useBasename(a?: Address | null): string | null {
  const [n, setN] = useState<string | null>(null);
  useEffect(() => { let alive = true; setN(null); if (a) basenameOf(a).then((v) => alive && setN(v)); return () => { alive = false; }; }, [a]);
  return n;
}
