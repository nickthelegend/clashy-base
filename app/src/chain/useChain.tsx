// Shared on-chain plumbing for the duel, squad and Royale screens: the player's wallet (Privy or a browser wallet on
// web), their profile, gasless sends through Clashy's relay with latency, readable errors, and the transaction strip.
// Players hold USDC only; the relay pays every gas fee and every Entropy roll fee.
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Pressable, TextInput, View } from 'react-native';
import { getAddress, isAddress } from 'viem';
import {
  IS_LOCAL_NET, NET, act, addrUrl, faucetUsdc, getInfo, read, readGeo, sendUsdc, short as shortHex, txUrl, usdcBalance,
  type Address, type ContractKey, type Deployment,
} from './client';
import { useWallet } from './wallet';
import { Btn, Card, Row, Txt } from '@/ui/kit';
import { C, FONT } from '@/ui/tokens';

export type Tx = { sig: string; layer: 'Base'; label: string; ms: number; n?: number };
export const short = (s: string) => shortHex(s);
/** Basescan on mainnet; the local fork has no public explorer, so its rows show the hash only. */
export const explorer = (sig: string) => txUrl(sig);

/** Readable error: the contract's own error name (passed on by the relay) or the first line of anything else. */
export function errText(e: unknown): string {
  const x = e as { shortMessage?: string; message?: string; cause?: { data?: { errorName?: string; args?: unknown[] } } };
  const named = x?.cause?.data?.errorName;
  if (named) return `${named}${x.cause?.data?.args?.length ? `(${x.cause.data.args.join(', ')})` : ''}`;
  return String(x?.shortMessage ?? x?.message ?? e).split('\n')[0]!;
}

export function useChain(foldLabels: string[] = []) {
  const wallet = useWallet();
  const signer = wallet.signer;
  const me: Address | null = signer?.address ?? null;
  const [info, setInfo] = useState<Deployment | null>(null);
  /** USDC in the player's wallet (whole USDC). */
  const [bal, setBal] = useState<number | null>(null);
  /** null until the first read: whether this wallet has picked a name (its profile, which also makes its player record). */
  const [hasProfile, setHasProfile] = useState<boolean | null>(null);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** The US geofence: null until the relay answers. */
  const [geo, setGeo] = useState<{ country: string | null; blocked: boolean } | null>(null);
  useEffect(() => { readGeo().then(setGeo).catch(() => {}); }, []);

  // the relay pays every fee: keep asking until it answers (it may come back after being offline)
  useEffect(() => {
    if (info) return;
    let alive = true;
    const ask = () => getInfo().then((d) => { if (alive) { setInfo(d); setErr(undefined); } }).catch((e) => alive && setErr((e as Error).message));
    ask();
    const h = setInterval(ask, 5000);
    return () => { alive = false; clearInterval(h); };
  }, [info]);

  // repeated labels (polling sends) fold into one row: latest hash, count, average latency
  const log = useCallback((t: Tx) => setTxs((x) => {
    const top = x[0];
    if (top && top.label === t.label && foldLabels.includes(t.label)) {
      const n = (top.n ?? 1) + 1;
      return [{ ...t, n, ms: Math.round((top.ms * (n - 1) + t.ms) / n) }, ...x.slice(1)];
    }
    return [t, ...x].slice(0, 30);
  }), [foldLabels.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Runs one send (anything returning a tx hash), logs it with its latency and refreshes the reads. */
  const onBase = useCallback(async (label: string, run: () => Promise<string>) => {
    const t0 = Date.now();
    const sig = await run();
    log({ sig, layer: 'Base', label, ms: Date.now() - t0 });
    setTick((n) => n + 1);
    return sig;
  }, [log]);

  /** One gasless move on a Clashy contract, signed by the player and sent by the relay. */
  const send = useCallback((label: string, k: ContractKey, fn: string, args: readonly unknown[], opts?: { value?: bigint; usdc?: bigint }) => {
    if (!signer) throw new Error('Sign in first');
    if (geo?.blocked) throw new Error("Clashy's USDC games aren't available in the United States.");
    return onBase(label, () => act(signer, k, fn, args, opts));
  }, [signer, onBase, geo]);

  const guard = (name: string, fn: () => Promise<unknown>) => async () => {
    if (busy) return;
    setBusy(name); setErr(undefined);
    try { await fn(); Haptics.selectionAsync(); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };

  useEffect(() => {
    if (!me || !info) return;
    let alive = true;
    const run = async () => {
      try {
        const [b, prof] = await Promise.all([usdcBalance(me), read('profiles', 'hasProfile', [me])]);
        if (alive) { setBal(b); setHasProfile(!!prof); }
      } catch (e) { if (alive) setErr(`Cannot reach ${NET.label} (${NET.rpc}): ${(e as Error).message}`); }
    };
    run();
    const h = setInterval(run, 3000);
    return () => { alive = false; clearInterval(h); };
  }, [me, info, tick]);

  /** Get started: test USDC from the fork's faucet when short; a wallet with no name goes to pick one first. */
  const setup = (need: number) => guard('setup', async () => {
    if (!me || !info) return;
    if ((bal ?? 0) < need) {
      if (!info.faucet) throw new Error(`Add at least ${need} USDC on Base to ${me} to play`);
      await faucetUsdc(me, signer);
    }
    if (!hasProfile) router.push('/welcome');
    setTick((n) => n + 1);
  });

  /** Joining Clashy: test USDC (fork), then the name and avatar (one profile, which makes the player record). Gasless. */
  const join = (name: string, avatar: number) => guard('join', async () => {
    if (!me || !info) throw new Error('The relay is offline; try again in a minute');
    const handle = name.trim().toLowerCase();
    if (!/^[a-z0-9_]{3,16}$/.test(handle)) throw new Error('Names are 3 to 16 characters: a-z, 0-9 and _');
    const h16 = `0x${[...new TextEncoder().encode(handle)].map((b) => b.toString(16).padStart(2, '0')).join('').padEnd(32, '0')}`;
    const owner = await read('profiles', 'handleOwner', [h16]);
    if (!/^0x0{40}$/i.test(owner)) throw new Error(`@${handle} is taken`);
    if ((bal ?? 0) < 1 && info.faucet) await faucetUsdc(me, signer);
    if (!hasProfile) await send(`Claim @${handle}`, 'profiles', 'createProfile', [handle, avatar]);
    setTick((n) => n + 1);
  });

  return {
    wallet, me, signer, info, geo, sponsor: info?.relayer ?? null, faucet: !!info?.faucet, bal,
    hasPlayer: !!hasProfile, hasProfile, hasStash: true, txs, err, setErr, busy, guard,
    onBase, send, setup, join, tick, refresh: () => setTick((n) => n + 1),
  };
}

const field = { color: C.ink, ...FONT.medium, fontSize: 15, backgroundColor: C.s2, borderRadius: 12, paddingHorizontal: 12, height: 44 } as const;

/** Withdraw USDC to any Base address (the player signs a USDC transfer authorization; the relay pays the gas). */
export function SendUsdc({ chain, onDone }: { chain: ReturnType<typeof useChain>; onDone: () => void }) {
  const { signer, bal, busy, guard, onBase, refresh } = chain;
  const [to, setTo] = useState('');
  const [amt, setAmt] = useState('');
  const send = guard('send', async () => {
    if (!isAddress(to.trim())) throw new Error('That is not a Base address');
    const dest = getAddress(to.trim());
    const n = Number(amt);
    if (!(n > 0)) throw new Error('Enter an amount above 0');
    if (n > (bal ?? 0)) throw new Error(`You have ${(bal ?? 0).toFixed(2)} USDC`);
    await onBase(`Send ${n} USDC to ${short(dest)}`, () => sendUsdc(signer!, dest, n));
    setTo(''); setAmt(''); refresh(); onDone();
  });
  return (
    <View style={{ marginTop: 12, gap: 8 }}>
      <TextInput value={to} onChangeText={setTo} placeholder="Base address (0x…)" placeholderTextColor={C.muted} autoCorrect={false} autoCapitalize="none" style={field} />
      <Row style={{ gap: 8 }}>
        <TextInput value={amt} onChangeText={setAmt} placeholder="USDC" placeholderTextColor={C.muted} keyboardType="decimal-pad" style={[field, { flex: 1 }]} />
        <Btn title="Max" kind="ghost" h={44} onPress={() => setAmt(String(Math.floor((bal ?? 0) * 100) / 100))} />
        <Btn title={busy === 'send' ? 'Sending…' : 'Send'} h={44} disabled={!!busy || !to || !amt} onPress={send} />
      </Row>
      <Txt v="small">USDC on Base only. Fees are on Clashy.</Txt>
    </View>
  );
}

/** The player's wallet: sign in, USDC balance, get started. `need` is the USDC this screen needs. */
export function WalletCard({ chain, note, need = 1 }: { chain: ReturnType<typeof useChain>; note: string; need?: number }) {
  const { wallet, me, bal, hasPlayer, busy, setup, faucet, sponsor, info, geo } = chain;
  const [sending, setSending] = useState(false);
  const ready = hasPlayer && (bal ?? 0) >= need;
  if (geo?.blocked) {
    return <Card style={{ padding: 14 }}><Txt v="label">Not available where you are</Txt><Txt v="small" style={{ marginTop: 4 }}>{geo.country ? `Clashy's USDC games, squad chests and Stash aren't available in the United States (we see ${geo.country}). Practice games stay free.` : "Clashy can't confirm where you are, so USDC play is off. Practice games stay free."}</Txt></Card>;
  }
  if (wallet.status === 'setup' || wallet.status === 'error') {
    return <Card style={{ padding: 14 }}><Txt v="label">Setup required</Txt><Txt v="small" style={{ marginTop: 4 }}>{wallet.error}</Txt></Card>;
  }
  if (wallet.status === 'out') {
    return (
      <Card style={{ padding: 16 }}>
        <Txt v="label">Sign in to play for USDC</Txt>
        <Txt v="small" style={{ marginTop: 4 }}>Email or Google, or your Base wallet. Your Clashy wallet holds USDC only, with no seed phrase and no ETH. Every fee is on us.</Txt>
        <Btn title="Sign in" kind="white" style={{ marginTop: 12 }} onPress={() => wallet.login?.()} />
      </Card>
    );
  }
  if (!me) {
    return <Card style={{ padding: 14 }}><Txt v="small">{wallet.status === 'creating' ? 'Making your Clashy wallet…' : 'Loading your wallet…'}</Txt></Card>;
  }
  const explorerUrl = addrUrl(me);
  return (
    <Card style={{ padding: 14 }}>
      <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Txt v="small" lines={1}>{wallet.signer?.kind === 'privy' ? `Privy · ${wallet.signer.label}` : wallet.signer?.label}</Txt>
          <Txt v="label">{short(me)}</Txt>
        </View>
        <View style={{ alignItems: 'flex-end' }}><Txt v="small">Balance</Txt><Txt v="label">{bal === null ? '…' : `${bal.toFixed(2)} USDC`}</Txt></View>
      </Row>
      <Txt v="small" style={{ marginTop: 8 }}>{note} · gas paid by Clashy{sponsor ? '' : ' (relay offline)'} · {IS_LOCAL_NET ? 'Base mainnet fork' : 'Base'}{info ? ` · arena ${short(info.arena)}` : ''}</Txt>
      {!ready ? (
        <Btn
          title={busy === 'setup' ? 'Setting up…' : (bal ?? 0) < need ? (faucet ? 'Get 100 test USDC and start' : `Add ${need} USDC to start`) : 'Pick your name'}
          kind="white" style={{ marginTop: 10 }} disabled={!!busy || !sponsor || (!faucet && (bal ?? 0) < need)} onPress={setup(need)}
        />
      ) : null}
      {sending ? <SendUsdc chain={chain} onDone={() => setSending(false)} /> : null}
      <Row style={{ marginTop: 12, gap: 16, flexWrap: 'wrap' }}>
        {wallet.addFunds ? <Pressable onPress={wallet.addFunds} hitSlop={8}><Txt v="small" color={C.brandSoft}>Add USDC</Txt></Pressable> : null}
        {(bal ?? 0) > 0 ? <Pressable onPress={() => setSending((v) => !v)} hitSlop={8}><Txt v="small" color={C.brandSoft}>{sending ? 'Close' : 'Send USDC'}</Txt></Pressable> : null}
        {explorerUrl ? <Pressable onPress={() => Linking.openURL(explorerUrl)} hitSlop={8}><Txt v="small" color={C.muted}>Basescan</Txt></Pressable> : null}
        {wallet.exportKey ? <Pressable onPress={wallet.exportKey} hitSlop={8}><Txt v="small" color={C.muted}>Export key</Txt></Pressable> : null}
        {wallet.logout ? <Pressable onPress={wallet.logout} hitSlop={8}><Txt v="small" color={C.muted}>Sign out</Txt></Pressable> : null}
      </Row>
    </Card>
  );
}

export function TxStrip({ txs }: { txs: Tx[] }) {
  return (
    <>
      <Txt v="h2" style={{ marginTop: 22, marginBottom: 8 }}>Transactions</Txt>
      {txs.length === 0 ? <Txt v="small">Every action here is a real Base transaction, paid for by Clashy's relay. They show up here with their latency and a Basescan link on mainnet.</Txt> : txs.map((t) => {
        const url = explorer(t.sig);
        return (
          <Pressable key={t.sig} onPress={() => url && Linking.openURL(url)} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line }}>
            <View style={{ backgroundColor: C.s2, borderRadius: 7, paddingHorizontal: 7, paddingVertical: 3 }}><Txt v="small" color={C.ink} style={{ fontSize: 11 }}>{t.layer}</Txt></View>
            <View style={{ flex: 1 }}><Txt v="small" color={C.ink}>{t.label}{t.n ? ` ×${t.n}` : ''}</Txt><Txt v="small" style={{ fontSize: 11 }}>{short(t.sig)}</Txt></View>
            <Txt v="small" color={t.ms < 1500 ? C.up : C.muted}>{t.n ? 'avg ' : ''}{t.ms} ms</Txt>
          </Pressable>
        );
      })}
    </>
  );
}

