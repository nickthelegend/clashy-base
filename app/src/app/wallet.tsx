// Wallet: the player's Base wallet (Privy, or a browser wallet). It holds USDC only; Clashy's relay pays every gas fee,
// so there is never ETH to buy. One big balance, Add / Send / Receive as round actions that open bottom drawers, the
// wallet's real USDC history from the chain (USDC Transfer events), and the account rows (Basescan, export key, sign out).
import { router } from 'expo-router';
import { Image } from 'expo-image';
import React, { useEffect, useState, type ComponentRef } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { IS_LOCAL_NET, IS_MAINNET, NET, USDC, chainClient, faucetUsdc, getInfo, same, txUrl, type Address } from '@/chain/client';
import { parseAbiItem } from 'viem';
import { SendUsdc, WalletCard, useChain } from '@/chain/useChain';
import { useDeskColumn } from '@/ui/layout';
import { TourScroll, TourTarget, useScreenTour, useTourScroll } from '@/tour';
import { ART, BackBtn, Btn, ErrorLine, Money, Row, SkeletonRows, Txt } from '@/ui/kit';
import { ArrowDown, ArrowUp, Copy, Plus } from '@/ui/icons';
import { Sheet } from '@/ui/sheet';
import { C, F, FONT, S } from '@/ui/tokens';

type Move = { sig: string; at: number; delta: number; game: boolean; what: string | null };
const explorerTx = (sig: string) => txUrl(sig);
const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

/** The last USDC moves of this wallet, from USDC's Transfer events on chain (since Clashy's deployment on the fork, or
 *  the last ~3 days of Base blocks on mainnet). A move to or from a Clashy contract is a game, a Stash or a chest move. */
async function history(owner: Address): Promise<Move[]> {
  const [c, d] = await Promise.all([chainClient(), getInfo()]);
  const head = await c.getBlockNumber();
  const fromBlock = d.fork ? BigInt(d.deploymentBlock) : head > 1_300_000n ? head - 1_300_000n : 0n;
  const [out, inn] = await Promise.all([
    c.getLogs({ address: d.usdc, event: TRANSFER, args: { from: owner }, fromBlock, toBlock: head }),
    c.getLogs({ address: d.usdc, event: TRANSFER, args: { to: owner }, fromBlock, toBlock: head }),
  ]);
  const games = [d.arena, d.royale];
  const rows = [...out.map((l) => ({ l, delta: -Number(l.args.value) / USDC, other: l.args.to! })), ...inn.map((l) => ({ l, delta: Number(l.args.value) / USDC, other: l.args.from! }))]
    .sort((a, b) => Number(b.l.blockNumber! - a.l.blockNumber!) || b.l.logIndex! - a.l.logIndex!).slice(0, 12);
  const times = new Map<bigint, number>();
  await Promise.all([...new Set(rows.map((r) => r.l.blockNumber!))].map(async (n) => times.set(n, Number((await c.getBlock({ blockNumber: n })).timestamp) * 1000)));
  return rows.map(({ l, delta, other }) => ({
    sig: l.transactionHash!, at: times.get(l.blockNumber!) ?? 0, delta, game: games.some((g) => same(g, other)),
    what: same(other, d.stash) ? (delta < 0 ? 'Saved to the Stash' : 'Taken out of the Stash') : same(other, d.clans) ? (delta < 0 ? 'Into the squad chest' : 'Out of the squad chest') : null,
  }));
}

function Action({ label, icon, onPress, disabled, tint = C.s2 }: { label: string; icon: React.ReactNode; onPress: () => void; disabled?: boolean; tint?: string }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: 8, opacity: disabled ? 0.4 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}>
      <View style={{ width: 60, height: 60, borderRadius: 30, backgroundColor: tint, alignItems: 'center', justifyContent: 'center' }}>{icon}</View>
      <Txt v="small" color={C.ink} style={{ ...FONT.semi }}>{label}</Txt>
    </Pressable>
  );
}

function SettingRow({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, height: 54, borderBottomWidth: 1, borderBottomColor: '#1A1A1F', backgroundColor: pressed ? C.s2 : 'transparent' })}>
      <Txt v="label" color={danger ? C.down : C.ink} style={{ flex: 1 }}>{label}</Txt>
      <Txt v="label" color={C.dim}>›</Txt>
    </Pressable>
  );
}

const what = (m: Move) => m.what ?? (m.game ? (m.delta < 0 ? 'Played a game' : 'Back from a game') : m.delta < 0 ? 'Sent' : 'Received');

export default function Wallet() {
  const insets = useSafeAreaInsets();
  const col = useDeskColumn(720);
  const chain = useChain();
  const { wallet, me, bal, busy, guard, faucet, err, tick, refresh } = chain;
  const [moves, setMoves] = useState<Move[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [receiving, setReceiving] = useState(false);

  useEffect(() => {
    if (!me) return;
    let alive = true;
    history(me).then((m) => alive && setMoves(m)).catch(() => alive && setMoves([]));
    return () => { alive = false; };
  }, [me, tick, bal]);

  const ts = useTourScroll<ComponentRef<typeof ScrollView>>();
  useScreenTour('wallet', !!me && moves !== null);

  const copy = async () => {
    if (!me) return;
    if (Platform.OS === 'web' && navigator.clipboard) await navigator.clipboard.writeText(me);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const getTest = guard('faucet', async () => { await faucetUsdc(me!, wallet.signer); refresh(); });
  const explorer = () => me && IS_MAINNET && Linking.openURL(`https://basescan.org/address/${me}`);

  return (
    <ScrollView ref={ts.ref} onScroll={ts.onScroll} scrollEventThrottle={16} style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ ...col, paddingTop: insets.top + 8, paddingHorizontal: S.gutter, paddingBottom: insets.bottom + 30 }}>
      <TourScroll value={ts.scroller}>
      <Row style={{ gap: 10 }}><BackBtn onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} /></Row>

      {!me ? <View style={{ marginTop: 16 }}><WalletCard chain={chain} note="USDC only" need={0} /></View> : (
        <>
          <TourTarget id="wallet-balance" style={{ marginTop: 8 }}>
          <View style={{ alignItems: 'center' }}>
            <Txt v="small">{wallet.signer?.kind === 'privy' ? wallet.signer.label : 'Your wallet'}</Txt>
            <View style={{ marginTop: 4 }}>{bal == null ? <Txt v="title">…</Txt> : <Money value={bal} size={56} />}</View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, backgroundColor: C.s1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5 }}>
              <Image source={ART.logoUSDC} style={{ width: 18, height: 18, borderRadius: 9 }} contentFit="cover" />
              <Txt v="small" color={C.ink}>USDC{IS_MAINNET ? '' : ' · test network, no value'} · no gas fees</Txt>
            </View>
          </View>
          </TourTarget>

          <TourTarget id="wallet-actions" style={{ marginTop: 26, marginBottom: 6 }}>
          <Row>
            {wallet.addFunds ? <Action label="Add" tint={C.up} icon={<Plus color="#04120A" />} onPress={wallet.addFunds} />
              : faucet ? <Action label={busy === 'faucet' ? 'Adding…' : 'Test USDC'} tint={C.up} icon={<Plus color="#04120A" />} disabled={!!busy} onPress={getTest} /> : null}
            <Action label="Send" icon={<ArrowUp />} disabled={!bal} onPress={() => setSending(true)} />
            <Action label="Receive" icon={<ArrowDown />} onPress={() => setReceiving(true)} />
          </Row>
          </TourTarget>
          {err ? <ErrorLine msg={err} /> : null}

          <TourTarget id="wallet-activity" style={{ marginTop: 26 }}>
          <Text style={{ ...FONT.semi, fontSize: 19, letterSpacing: -0.3, color: C.ink, marginBottom: 6 }}>Activity</Text>
          {moves === null ? <SkeletonRows n={3} /> : moves.length === 0 ? (
            <View style={{ alignItems: 'center', paddingVertical: 24 }}>
              <Image source={ART.coinsPile} style={{ width: 90, height: 90 }} contentFit="contain" />
              <Txt v="small" style={{ textAlign: 'center', marginTop: 6 }}>No money moves yet. Add USDC, then save it, invest it or play with it.</Txt>
            </View>
          ) : moves.map((m) => (
            <Pressable key={m.sig} onPress={() => { const u = explorerTx(m.sig); if (u) Linking.openURL(u); }} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, opacity: pressed ? 0.6 : 1 })}>
              <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: m.delta >= 0 ? C.upBg : C.s2, alignItems: 'center', justifyContent: 'center' }}>
                {m.delta >= 0 ? <ArrowDown size={18} color={C.up} /> : <ArrowUp size={18} color={C.ink} />}
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt v="label" lines={1}>{what(m)}</Txt>
                <Txt v="small">{m.at ? new Date(m.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}</Txt>
              </View>
              <Txt v="label" color={m.delta >= 0 ? C.up : C.ink}>{m.delta >= 0 ? '+' : '−'}${Math.abs(m.delta).toFixed(2)}</Txt>
            </Pressable>
          ))}
          </TourTarget>

          <Text style={{ ...FONT.semi, fontSize: 19, letterSpacing: -0.3, color: C.ink, marginTop: 26, marginBottom: 8 }}>Account</Text>
          <View style={{ backgroundColor: C.s1, borderRadius: 20, overflow: 'hidden' }}>
            {IS_MAINNET ? <SettingRow label="View on Basescan" onPress={explorer} /> : null}
            {wallet.exportKey ? <SettingRow label="Export your key" onPress={wallet.exportKey} /> : null}
            {wallet.logout ? <SettingRow label="Sign out" danger onPress={wallet.logout} /> : null}
          </View>
          <Txt v="small" style={{ marginTop: 14, lineHeight: 18 }}>Your money stays in your own wallet until you play. A stake waits in Clashy's escrow contract on Base and comes back to you when the game settles. Clashy never sees your key.</Txt>
        </>
      )}

      <Sheet open={sending} onClose={() => setSending(false)} title="Send USDC">
        <Txt v="small">To any Base address.{bal != null ? ` You have $${bal.toFixed(2)}.` : ''}</Txt>
        <SendUsdc chain={chain} onDone={() => setSending(false)} />
      </Sheet>
      <Sheet open={receiving} onClose={() => setReceiving(false)} title="Receive USDC">
        <View style={{ alignItems: 'center' }}>
          <Image source={ART.coinsPile} style={{ width: 96, height: 96 }} contentFit="contain" />
          <Txt v="small" style={{ textAlign: 'center', marginTop: 6 }}>Send only USDC on Base to this address.</Txt>
        </View>
        <Pressable onPress={copy} style={{ marginTop: 14, backgroundColor: C.s2, borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Txt v="label" style={{ flex: 1, minWidth: 0, wordBreak: 'break-all', lineHeight: 22 } as object}>{me}</Txt>
          {copied ? <Txt v="small" color={C.up}>Copied</Txt> : <Copy color={C.brandSoft} />}
        </Pressable>
        <Btn title={copied ? 'Copied' : 'Copy address'} style={{ marginTop: 12 }} onPress={copy} />
      </Sheet>
      </TourScroll>
    </ScrollView>
  );
}
