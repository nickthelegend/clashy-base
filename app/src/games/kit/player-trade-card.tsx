// An independent wallet flow: neither preparing nor signing can block a game or its bell.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import { formatEther } from 'viem';
import { chainClient, getInfo } from '@/chain/client';
import { deskRun, playerBuild, playerBuildClose, playerRecord, sendPlayerCalls, type PlayerRun } from '@/chain/desk';
import { useWallet } from '@/chain/wallet';
import { TradeCard, type TradeState } from './trade-card';
import { tradeProgress } from './trade-status';
import type { Leg } from './trade';

type PlayerTradeProps = { run: string; game: string; legs: Leg[]; usd: number; ended: boolean };
export function PlayerTradeCard(props: PlayerTradeProps) {
  const { signer } = useWallet();
  return <PlayerTradeSession key={`${props.run}:${signer?.address.toLowerCase() ?? 'out'}`} {...props} />;
}
function PlayerTradeSession({ run, game, legs, usd, ended }: PlayerTradeProps) {
  const { signer, login } = useWallet();
  const [prepared, setPrepared] = useState<PlayerRun | null>(null);
  const [closeReady, setCloseReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [hasPending, setHasPending] = useState(false);
  const [why, setWhy] = useState<string>();
  const [gasPrice, setGasPrice] = useState<bigint>();
  const mounted = useRef(true);
  const inflight = useRef(false);
  const pending = useRef<{ leg: number; hash: `0x${string}`; close: boolean } | null>(null);
  const storageKey = `clashy:player-trade:${signer?.address.toLowerCase()}:${run}`;
  useEffect(() => {
    mounted.current = true;
    pending.current = null;
    chainClient().then((c) => c.getGasPrice()).then(setGasPrice).catch(() => {});
    deskRun(run).then((r) => { if (mounted.current && 'trader' in r && String(r.trader).toLowerCase() === signer?.address.toLowerCase()) setPrepared(r as PlayerRun); }).catch(() => {});
    AsyncStorage.getItem(storageKey).then((s) => { if (s && mounted.current) { const v = JSON.parse(s); if (v.sending) setUncertain(true); else { pending.current = v; setHasPending(true); } } }).catch(() => {});
    return () => { mounted.current = false; };
  }, [run, signer?.address, storageKey]);
  const progress = tradeProgress(prepared ?? undefined);
  const open = progress.opened > progress.closed;
  const pendingFill = !!prepared?.legs.some((l) => l.openTx && (l.venue !== 'uniswap' && !l.fillTx || l.closeTx && l.venue !== 'uniswap' && !l.closeFillTx));
  const allRefused = !!prepared && prepared.legs.every((l) => !!l.setup);
  const allOpened = !allRefused && prepared?.legs.every((l) => l.setup || l.openTx && (l.venue === 'uniswap' || l.fillTx));
  const closing = ended && !!open;
  const txs = prepared?.legs.flatMap((l) => closing ? l.closeTransactions ?? [] : l.transactions) ?? [];
  const collateral = prepared?.legs.reduce((n, l) => n + (l.setup ? 0 : l.usd ?? 0), 0);
  const gas = txs.reduce((n, t) => n + BigInt(t.gasUsed), 0n);
  const fee = txs.reduce((n, t) => n + BigInt(t.value), 0n);
  const details = prepared ? `Collateral $${collateral?.toFixed(2)} · gas ${gas.toLocaleString()}${gasPrice ? ` (≈${Number(formatEther(gas * gasPrice)).toPrecision(3)} ETH)` : ''} · execution fee ${formatEther(fee)} ETH. Collateral is returned at close with P&L and fees applied.` : 'Your own wallet holds this trade. Review collateral, gas and fees before signing.';
  const act = async () => {
    if (!signer) { login?.(); return; }
    if (inflight.current || uncertain) return;
    inflight.current = true;
    setBusy(true); setWhy(undefined);
    try {
      if (pending.current) {
        const p = pending.current;
        setPrepared(await playerRecord(signer, run, p.leg, p.hash, p.close));
        pending.current = null; setHasPending(false); await AsyncStorage.removeItem(storageKey); return;
      }
      if (!prepared || allRefused) { setPrepared(await playerBuild(signer, run, game, legs, usd)); return; }
      if (closing && !closeReady) { setPrepared(await playerBuildClose(signer, run)); setCloseReady(true); return; }
      for (const [i, leg] of prepared.legs.entries()) {
        if (leg.setup || (closing ? leg.closeTx : leg.openTx)) continue;
        const calls = closing ? leg.closeTransactions ?? [] : leg.transactions;
        if (!calls.length) continue;
        await AsyncStorage.setItem(storageKey, JSON.stringify({ sending: true }));
        setUncertain(true);
        const hash = await sendPlayerCalls(signer, calls);
        setUncertain(false);
        pending.current = { leg: i, hash, close: closing }; setHasPending(true);
        await AsyncStorage.setItem(storageKey, JSON.stringify(pending.current));
        setPrepared((r) => r ? { ...r, legs: r.legs.map((l, j) => j === i ? { ...l, ...(closing ? { closeTx: hash } : { openTx: hash }) } : l) } : r);
        setPrepared(await playerRecord(signer, run, i, hash, closing));
        pending.current = null; setHasPending(false); await AsyncStorage.removeItem(storageKey);
      }
    } catch (e) {
      const m = (e as Error).message;
      if (/reject|denied|declin|4001/i.test(m)) { setUncertain(false); if (!pending.current) await AsyncStorage.removeItem(storageKey); }
      setWhy(/reject|denied|declin|4001/i.test(m) ? 'You declined the wallet request. The game continues.' : m);
    } finally { inflight.current = false; if (mounted.current) setBusy(false); }
  };
  let state: TradeState = !prepared ? { k: 'none', why: ended ? 'The round ended before a trade was signed.' : 'Review the trade, then press Sign the perp in your wallet.' }
    : prepared.closedAt ? { k: 'closed', run: prepared }
    : allRefused ? { k: 'failed', why: 'No trade could be built. Each leg says why.', run: prepared }
    : open ? { k: pendingFill && ended ? 'closing' : 'open', run: prepared } : { k: 'ready', run: prepared };
  if (why) state = { k: 'failed', why, run: prepared ?? undefined };
  const complete = progress.settled || !!allOpened && !closing;
  const disabled = busy || uncertain || !hasPending && (complete || ended && !open);
  const label = uncertain ? 'Check the pending request in your wallet' : hasPending ? 'Verify the transaction' : !signer ? 'Connect wallet' : busy ? 'Waiting for wallet…' : !prepared ? 'Review the perp' : allRefused ? 'Retry the quote' : closing ? closeReady ? 'Sign the close' : 'Review the close' : allOpened ? 'Trade open' : 'Sign the perp';
  return <TradeCard s={state} mainnet action={{ label, onPress: () => { void act(); }, disabled, details }} />;
}

/** Shared on-chain mirrors stay in the existing card and sign only for the connected participant. */
export function MirrorTradeCard(props: { run: string; game: string; legs: Leg[]; usd: number; ended: boolean }) {
  const { signer } = useWallet();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => { getInfo().then((d) => setEnabled(d.chainId === 8453 && d.desk?.mode === 'player')).catch(() => {}); }, []);
  if (!enabled || !signer) return null;
  return <PlayerTradeCard {...props} run={`${props.run}-${signer.address.slice(2).toLowerCase()}`} />;
}
