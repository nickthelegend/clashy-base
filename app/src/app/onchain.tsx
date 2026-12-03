// On-chain knockout duel on Base: ClashyArena, with Pyth Entropy rolling the coin and signed Pyth Pro prices for the
// entry, knockouts and the bell. Two devices (or two browser tabs) are two real players. Every step is a signed
// transaction sent by Clashy's relay; the strip at the bottom shows each hash and how long it took.
import { MirrorTradeCard } from '@/games/kit/player-trade-card';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Image } from 'expo-image';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  COIN_SYMBOLS, CRYPTO_MASK, STOCK_MASK, USDC, eventFrom, fmtUsdc, isZero, openDuels, pickHash, pnlBps, priceOf, random32, readDuel, rollFee, same,
  type DuelView, type Hex,
} from '@/chain/client';
import { TxStrip, WalletCard, errText, useChain } from '@/chain/useChain';
import { ClayLoop } from '@/ui/clay';
import { FX, Hit } from '@/ui/fx';
import { WinExtras } from '@/ui/result';
import { Sheet } from '@/ui/sheet';
import { ProfileAvatar } from '@/ui/feed';
import { useProfiles } from '@/chain/social';
import { Taunts } from '@/ui/taunts';
import { CallButtons, CoinRoll, CoinToken, FaceOff, LiveBoard, ModeRow, OpenClash, PERPS_LEVERAGE, Searching, coinName, symbolsIn } from '@/ui/clash';
import { Lottie } from '@/ui/lottie';
import { ART, BackBtn, Btn, ErrorLine, LiveChart, LiveDot, Row, Txt } from '@/ui/kit';
import { useDeskColumn } from '@/ui/layout';
import { C, FONT, S } from '@/ui/tokens';
import { TourScroll, TourTarget, useScreenTour, useTourScroll } from '@/tour';

type Secrets = { salt?: Hex; side?: number; lev?: number; coin?: number };
/** ClashyArena's SETUP_SECS: after this a matched duel that never went live can be aborted. */
const DUEL_SETUP_SECS = 600;
/** Each player's stake, in USDC. */
const STAKE_USDC = 5;
/** Three kinds of clash: a 60 s call on crypto, a slow one-hour call on a real stock (both without leverage), or perps:
 *  60 s on crypto with leverage, where a side that loses its whole stake is liquidated and loses on the spot. */
const MODES = {
  crypto: { mask: CRYPTO_MASK, secs: 60, label: 'Crypto · 60 s', note: 'BTC, ETH or VVV' },
  stocks: { mask: STOCK_MASK, secs: 3600, label: 'Stocks · 1 hour', note: 'NVIDIA, Apple, Amazon, Alphabet or Meta' },
  perps: { mask: CRYPTO_MASK, secs: 60, label: 'Perps · 60 s', note: 'BTC, ETH or VVV with leverage' },
  /** Coin clash: no roll, each player seals their own coin as well as the call; best return wins. */
  coinclash: { mask: CRYPTO_MASK | STOCK_MASK, secs: 60, label: 'Coin clash · 60 s', note: 'each picks their own coin' },
} as const;
type Mode = keyof typeof MODES;
const isMode = (m: unknown): m is Mode => typeof m === 'string' && m in MODES;
const secretKey = (duel: string) => `clashy:base:secret:${duel}`;

export default function OnChainDuel() {
  const insets = useSafeAreaInsets();
  const col = useDeskColumn(820);
  const chain = useChain();
  // the Arena drawer links here as /clash?mode=perps (or stocks / crypto)
  const params = useLocalSearchParams<{ mode?: string }>();
  const [mode, setMode] = useState<Mode>(isMode(params.mode) ? params.mode : 'crypto');
  useEffect(() => { if (isMode(params.mode)) setMode(params.mode); }, [params.mode]);
  const [lev, setLev] = useState<number>(10);
  /** Arriving from the game picker (a ?mode= link) means "start a new one": a remembered clash that already
   *  ended (settled or cancelled) gives way to the lobby once, instead of showing its old result. */
  const freshFromPicker = useRef(!!params.mode);
  const [stake, setStake] = useState(STAKE_USDC);
  const { me: wallet, sponsor, bal, hasPlayer, txs, err, setErr, busy, guard, send } = chain;
  const [board, setBoard] = useState<DuelView[]>([]);
  const [boardErr, setBoardErr] = useState<string>();
  const [active, setActive] = useState<string | null>(null);
  const [duel, setDuel] = useState<DuelView | null>(null);
  const [price, setPrice] = useState<number | null>(null);
  /** Live price of each player's coin (a Coin clash has two). */
  const [prices, setPrices] = useState<[number | null, number | null]>([null, null]);
  /** The coin this player is about to seal in a Coin clash. */
  const [myCoin, setMyCoin] = useState<number | null>(null);
  const inflight = useRef(new Set<string>());
  const [proof, setProof] = useState(false);
  /** Prices seen while the clash is live, for the chart. */
  const [hist, setHist] = useState<number[]>([]);
  const { width: winW } = useWindowDimensions();
  const profiles = useProfiles();
  const names = profiles.status === 'ready' ? profiles.data : new Map();
  /** The roll lands for a beat before the call buttons take over. */
  const [rolledSeen, setRolledSeen] = useState(false);

  // the challenge board is public: shown whether or not this device has signed in
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try { const b = await openDuels(); if (alive) { setBoard(b); setBoardErr(undefined); } }
      catch (e) { if (alive) setBoardErr(`Cannot read the challenge board: ${errText(e)}`); }
    };
    tick();
    const h = setInterval(tick, 3000);
    return () => { alive = false; clearInterval(h); };
  }, []);
  useEffect(() => { AsyncStorage.getItem('clashy:base:active').then((v) => v && setActive(v)).catch(() => {}); }, []);

  // the active duel's state machine, polled every second. The roll arrives from Pyth Entropy; the start, any knockout
  // and the settle come from Clashy's keeper with signed Pyth Pro prices. This device only seals and reveals its pick.
  useEffect(() => {
    if (!active || !wallet || !sponsor) return;
    let alive = true;
    const step = async () => {
      const d = await readDuel(active).catch(() => null);
      if (!alive || !d) return;
      setDuel(d);
      // the chart follows your own coin (in a Coin clash each player has one)
      const mine = d.mode === 1 ? d.coins[same(d.joiner, wallet) ? 1 : 0] : d.coin;
      if (mine < COIN_SYMBOLS.length) setPrice(await priceOf(mine).catch(() => null));
      if (d.mode === 1 && d.status >= 3) setPrices(await Promise.all(d.coins.map((c) => (c < COIN_SYMBOLS.length ? priceOf(c).catch(() => null) : Promise.resolve(null)))) as [number | null, number | null]);
      const me = same(d.creator, wallet) ? 0 : same(d.joiner, wallet) ? 1 : -1;
      // a duel remembered on this device from another wallet (signed in as someone else): not ours to show
      if (me < 0) { setActiveDuel(null); return; }
      const raw = await AsyncStorage.getItem(secretKey(active));
      const sec: Secrets | null = raw ? JSON.parse(raw) : null;
      const once = async (tag: string, fn: () => Promise<unknown>) => {
        if (inflight.current.has(tag)) return;
        inflight.current.add(tag);
        try { await fn(); } catch (e) {
          inflight.current.delete(tag);
          const now = await readDuel(active).catch(() => null);
          if (now && now.picksRevealed !== d.picksRevealed) return;
          setErr(errText(e));
        }
      };
      // ROLLED: once both picks are sealed, reveal mine
      if (d.status === 2 && sec?.salt && d.picksCommitted === 0b11 && !(d.picksRevealed & (1 << me))) {
        await once(`reveal-${me}`, () => send('Reveal sealed pick', 'arena', 'revealPick', [d.id, sec.coin ?? d.coin, sec.side!, sec.lev!, sec.salt!]));
      }
    };
    step();
    const h = setInterval(step, 1000);
    return () => { alive = false; clearInterval(h); };
  }, [active, wallet, sponsor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!duel || duel.status !== 3 || price === null) { if (!duel || duel.status < 3) setHist([]); return; }
    setHist((h) => (h[h.length - 1] === price ? h : [...h, price].slice(-240)));
  }, [price, duel?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!duel || duel.status !== 2) { if (!duel || duel.status < 2) setRolledSeen(false); return; }
    if (rolledSeen) return;
    const h = setTimeout(() => setRolledSeen(true), 1800);
    return () => clearTimeout(h);
  }, [duel?.status, duel?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const setActiveDuel = async (key: string | null) => {
    setActive(key); setDuel(null); inflight.current.clear();
    if (key) await AsyncStorage.setItem('clashy:base:active', key); else await AsyncStorage.removeItem('clashy:base:active');
  };
  useEffect(() => {
    if (!freshFromPicker.current || !duel) return;
    freshFromPicker.current = false;
    if (duel.status >= 5) setActiveDuel(null);
  }, [duel?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = guard('open', async () => {
    if (!wallet || !sponsor) return;
    const units = BigInt(stake * USDC);
    // a perps clash carries its leverage on chain, so the board and the joiner see it before anyone picks
    const hash = await send('Open duel · escrow USDC stake', 'arena', 'openDuel', [mode === 'coinclash' ? 1 : 0, units, MODES[mode].mask, MODES[mode].secs, 900n, mode === 'perps' ? lev : 1], { usdc: units });
    const ev = await eventFrom(hash, 'arena', 'DuelOpened');
    await setActiveDuel(String(ev.id));
  });
  const join = (d: DuelView) => guard('join', async () => {
    if (!wallet) return;
    // the relay pays the Pyth Entropy fee for the coin roll that this join asks for (a Coin clash has no roll)
    await send(d.mode === 1 ? 'Join coin clash · escrow USDC stake' : 'Join duel · escrow USDC stake · roll the coin', 'arena', 'joinDuel', [d.id], { usdc: BigInt(d.stake), value: d.mode === 1 ? 0n : await rollFee() });
    await setActiveDuel(d.key);
  })();
  const pick = (side: 1 | 2, lev: number) => guard('pick', async () => {
    if (!wallet || !active || !duel) return;
    const salt = random32();
    const coin = duel.mode === 1 ? myCoin : duel.coin;
    if (coin === null) throw new Error('Pick your coin first');
    // the hash binds this arena, chain, duel and player (and the coin), so a rival cannot copy it
    const hash = await pickHash(duel.id, wallet, coin, side, lev, salt);
    await AsyncStorage.setItem(secretKey(active), JSON.stringify({ salt, side, lev, coin } satisfies Secrets));
    await send('Commit sealed pick', 'arena', 'commitPick', [duel.id, hash]);
  })();
  const cancel = guard('cancel', async () => {
    if (!wallet || !duel) return;
    await send('Cancel · refund USDC stake', 'arena', 'cancelDuel', [duel.id]);
    await setActiveDuel(null);
  });
  // a matched duel that never goes live can be aborted by anyone after the 10 min setup window: both stakes
  // refunded (or, if only one player revealed after both sealed, that player takes the pot)
  const abort = guard('abort', async () => {
    if (!duel) return;
    await send('Abort the stuck duel · refund', 'arena', 'abortDuel', [duel.id]);
  });
  // +3 s: the contract needs the chain's clock strictly past the window, and it can trail this device's by a second or two
  const setupLeft = duel && (duel.status === 1 || duel.status === 2) && duel.picksRevealed !== 3 ? duel.matchedAt + DUEL_SETUP_SECS + 3 - Date.now() / 1000 : null;
  const me = duel && wallet ? (same(duel.creator, wallet) ? 0 : same(duel.joiner, wallet) ? 1 : -1) : -1;
  const ready = hasPlayer && (bal ?? 0) >= stake;
  // live: P&L from the latest signed Pyth price on Base (the contract writes it only at the settle); settled: the contract's
  const pxOf = (i: number) => (duel?.mode === 1 ? prices[i] : price);
  const livePnl = (i: number) => (duel && (duel.status === 3 || duel.status === 4) && pxOf(i) != null && duel.entryPrices[i] ? pnlBps(duel.entryPrices[i], pxOf(i)!, duel.side[i]!, duel.lev[i]!) : duel?.pnlBps[i] ?? 0) / 100;
  const myPnl = duel && me >= 0 ? livePnl(me) : 0;
  const theirPnl = duel && me >= 0 ? livePnl(1 - me) : 0;

  // a Coin clash shows your own coin (each player has one)
  const coinClash = duel?.mode === 1;
  const mi = (me < 1 ? 0 : 1) as 0 | 1;
  const ti = (1 - mi) as 0 | 1;
  const sym2 = duel ? (COIN_SYMBOLS[coinClash && me >= 0 ? duel.coins[mi] : duel.coin] ?? (coinClash && myCoin !== null ? COIN_SYMBOLS[myCoin]! : '…')) : '…';
  const theirSym = duel && coinClash && me >= 0 ? COIN_SYMBOLS[duel.coins[ti]] : undefined;
  const meProf = wallet ? names.get(wallet.toLowerCase()) : undefined;
  const rivalKey = duel && me >= 0 ? (me === 0 ? duel.joiner : duel.creator) : null;
  const rivalProf = rivalKey && !isZero(rivalKey) ? names.get(rivalKey.toLowerCase()) : undefined;
  const left = duel && duel.status === 3 && duel.startTs ? Math.max(0, duel.startTs + duel.lenSecs - Date.now() / 1000) : duel && duel.status === 4 ? 0 : null;
  const won = duel && duel.status === 5 && duel.winner === me + 1;
  const tie = duel && duel.status === 5 && duel.winner === 3;
  const others = board.filter((d) => !wallet || !same(d.creator, wallet));
  /** The leverage this clash was opened at (1 = a plain clash); both players pick at it. */
  const duelLev = duel ? duel.duelLev || 1 : 1;
  const perps = duelLev > 1;
  const koMe = !!duel && me >= 0 && !!(duel.ko & (1 << me));
  const koThem = !!duel && me >= 0 && !!(duel.ko & (1 << (1 - me)));
  const pot = (stake * 2 * 0.97).toFixed(2);
  // first visit: a short tour of the setup (modes, stake, find a rival, open clashes, the proof strip)
  const ts = useTourScroll<React.ComponentRef<typeof ScrollView>>();
  useScreenTour('clash', !duel || duel.status === 6 || !active);

  return (
    <View style={{ flex: 1, backgroundColor: '#07070A' }}>
      <ScrollView ref={ts.ref} onScroll={ts.onScroll} scrollEventThrottle={16} contentContainerStyle={{ ...col, paddingTop: insets.top + 6, paddingHorizontal: S.gutter, paddingBottom: insets.bottom + 40 }}>
        <TourScroll value={ts.scroller}>
        <Row style={{ gap: 10, marginBottom: 6 }}>
          <BackBtn onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
          <View style={{ flex: 1 }} />
          <TourTarget id="clash-wallet">
          <Pressable onPress={() => setProof(true)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#15151B', borderRadius: 14, paddingHorizontal: 12, height: 34 }}>
            <LiveDot color={C.up} /><Txt v="small" color={C.ink} style={{ ...FONT.semi }}>{bal === null ? 'Wallet' : `${bal.toFixed(2)} USDC`}</Txt>
          </Pressable>
          </TourTarget>
        </Row>
        {err ? <ErrorLine msg={err} /> : null}

        {!active || !duel || duel.status >= 5 ? (
          <>
            {duel && duel.status === 5 ? (
              <Animated.View entering={FadeInDown.springify()} style={{ alignItems: 'center', paddingTop: 6 }}>
                <View>
                  <ClayLoop name={won ? 'win' : tie ? 'duel' : 'ko'} size={170} loop={!!won} style={{ borderRadius: 36 }} />
                  {won ? <Lottie name="confetti" size={300} style={{ position: 'absolute', left: -65, top: -70 }} /> : null}
                </View>
                <Text style={{ ...FONT.bold, fontSize: 38, letterSpacing: -1.2, color: won ? C.up : tie ? C.ink : C.down, marginTop: 8 }}>{won ? 'You won' : koMe && !koThem ? 'Liquidated' : tie ? 'Dead heat' : 'You lost'}</Text>
                {duel.ko ? <Txt v="label" color={koMe && !koThem ? C.down : koThem && !koMe ? C.up : C.ink} style={{ textAlign: 'center' }}>{koMe && koThem ? 'Both sides liquidated' : koMe ? `Liquidated · your ${duel.lev[me]}× position lost its whole stake` : `Liquidated · ${rivalProf?.name ?? 'your rival'} lost it all at ${duel.lev[1 - me]}×`}</Txt> : null}
                <Text style={{ ...FONT.display, fontSize: 30, color: C.ink }}>{won ? `+${fmtUsdc(duel.stake * 2 - Math.floor((duel.stake * 2 * 300) / 10_000))}` : tie ? `${fmtUsdc(duel.stake)} back` : `−${fmtUsdc(duel.stake)}`}</Text>
                <Txt v="small" style={{ marginTop: 6, textAlign: 'center' }}>{coinClash ? `you ${coinName(sym2)} ${duel.entryPrices[mi].toFixed(2)} → ${duel.exitPrices[mi].toFixed(2)} · ${rivalProf?.name ?? 'rival'} ${coinName(theirSym ?? '…')} ${duel.entryPrices[ti].toFixed(2)} → ${duel.exitPrices[ti].toFixed(2)} · ` : `${coinName(sym2)} ${duel.entryPrice.toFixed(2)} → ${duel.exitPrice.toFixed(2)} · `}you {koMe ? 'liquidated' : `${myPnl >= 0 ? '+' : ''}${myPnl.toFixed(2)}%`}{duel.lev[me] > 1 ? ` at ${duel.lev[me]}×` : ''} · {rivalProf?.name ?? 'rival'} {koThem ? 'liquidated' : `${theirPnl >= 0 ? '+' : ''}${theirPnl.toFixed(2)}%`}{duel.lev[1 - me] > 1 ? ` at ${duel.lev[1 - me]}×` : ''}</Txt>
                {won && active ? <WinExtras chain={chain} duel={duel.id} winnings={(duel.stake * 2 - Math.floor((duel.stake * 2 * 300) / 10_000)) / USDC} /> : null}
                <Btn title="Clash again" kind="white" h={56} style={{ marginTop: 14, alignSelf: 'stretch', borderRadius: 20 }} onPress={() => setActiveDuel(null)} />
              </Animated.View>
            ) : duel && duel.status === 6 ? (
              <Animated.View entering={FadeInDown.springify()} style={{ alignItems: 'center', backgroundColor: '#15151B', borderRadius: 26, padding: 18, marginBottom: 6 }}>
                <Image source={ART.stash} style={{ width: 90, height: 90 }} contentFit="contain" />
                <Text style={{ ...FONT.display, fontSize: 26, color: C.ink, marginTop: 6 }}>{fmtUsdc(duel.stake)} IS BACK</Text>
                <Txt v="small" style={{ textAlign: 'center', marginTop: 4 }}>{isZero(duel.joiner) ? 'Nobody took your clash in time, so your stake went straight back to your wallet.' : 'The clash never got going, so both stakes went back. No one lost a cent.'}</Txt>
                <Btn title="Find another rival" kind="white" style={{ marginTop: 12, alignSelf: 'stretch' }} onPress={() => setActiveDuel(null)} />
              </Animated.View>
            ) : null}

            {!duel || duel.status === 6 || !active ? (
              <>
                <Animated.View entering={FadeInDown.duration(320)} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 2 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ ...FONT.bold, fontSize: 34, letterSpacing: -1, color: C.ink }}>Clash</Text>
                    <Txt v="small" style={{ marginTop: 2, lineHeight: 19 }}>One coin, two sealed calls. The better call takes the pot.</Txt>
                  </View>
                  <ClayLoop name="duel" size={92} style={{ borderRadius: 26 }} />
                </Animated.View>

                <Txt v="small" style={{ ...FONT.semi, color: C.dim, marginTop: 22, marginBottom: 8 }}>Pick a game</Txt>
                <TourTarget id="clash-modes" style={{ gap: 8 }}>
                  <ModeRow index={0} title="Crypto" sub="60 seconds · BTC, ETH or VVV, up or down" on={mode === 'crypto'} onPress={() => setMode('crypto')}
                    art={<Row style={{ gap: -14 }}><CoinToken sym="ETH" size={30} /><CoinToken sym="BTC" size={30} /></Row>} />
                  <ModeRow index={1} title="Perps" tag="Up to 50×" sub="60 seconds with leverage · liquidated means out" on={mode === 'perps'} onPress={() => setMode('perps')}
                    art={<Row style={{ gap: -14 }}><CoinToken sym="ETH" size={30} /><CoinToken sym="BTC" size={30} /></Row>} />
                  <ModeRow index={2} title="Stocks" sub="1 hour · NVIDIA, Apple, Amazon, Alphabet or Meta" on={mode === 'stocks'} onPress={() => setMode('stocks')}
                    art={<ClayLoop name="stocks" size={60} />} />
                  <ModeRow index={3} title="Coin clash" sub="60 seconds · you each pick your own coin, best return wins" on={mode === 'coinclash'} onPress={() => setMode('coinclash')}
                    art={<Row style={{ gap: -14 }}><CoinToken sym="NVDA" size={30} /><CoinToken sym="BTC" size={30} /></Row>} />
                </TourTarget>

                {mode === 'perps' ? (
                  <Animated.View entering={FadeInDown.duration(260)}>
                    <Row style={{ justifyContent: 'space-between', marginTop: 20, marginBottom: 8, gap: 10 }}>
                      <Txt v="small" style={{ ...FONT.semi, color: C.dim }}>Leverage</Txt>
                      <Txt v="small" lines={1} style={{ flexShrink: 1 }}>A {(100 / lev).toFixed(lev >= 25 ? 1 : 0)}% move against you liquidates you</Txt>
                    </Row>
                    <View style={{ flexDirection: 'row', backgroundColor: '#0F0F13', borderRadius: 18, padding: 4, gap: 4 }}>
                      {PERPS_LEVERAGE.map((n) => (
                        <Pressable key={n} onPress={() => setLev(n)} accessibilityRole="button" accessibilityState={{ selected: lev === n }}
                          style={({ pressed }) => ({ flex: 1, height: 42, borderRadius: 14, backgroundColor: lev === n ? C.ink : 'transparent', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.95 : 1 }] })}>
                          <Text style={{ ...FONT.semi, fontSize: 15.5, color: lev === n ? '#000' : C.ink }}>{`${n}×`}</Text>
                        </Pressable>
                      ))}
                    </View>
                  </Animated.View>
                ) : null}

                <TourTarget id="clash-stake">
                <Row style={{ justifyContent: 'space-between', marginTop: 20, marginBottom: 8, gap: 10 }}>
                  <Txt v="small" style={{ ...FONT.semi, color: C.dim }}>Stake</Txt>
                  <Txt v="small" lines={1} style={{ flexShrink: 1 }}>{bal === null ? 'USDC' : `${bal.toFixed(2)} USDC in your wallet`}</Txt>
                </Row>
                <View style={{ flexDirection: 'row', backgroundColor: '#0F0F13', borderRadius: 18, padding: 4, gap: 4 }}>
                  {[5, 10, 25].map((n) => (
                    <Pressable key={n} onPress={() => setStake(n)} accessibilityRole="button" accessibilityState={{ selected: stake === n }}
                      style={({ pressed }) => ({ flex: 1, height: 46, borderRadius: 14, backgroundColor: stake === n ? C.ink : 'transparent', alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.95 : 1 }] })}>
                      <Text style={{ ...FONT.semi, fontSize: 18, color: stake === n ? '#000' : C.ink }}>${n}</Text>
                    </Pressable>
                  ))}
                </View>

                <View style={{ marginTop: 12, backgroundColor: '#0F0F13', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 12, gap: 8 }}>
                  <Row style={{ justifyContent: 'space-between' }}><Txt v="small">You put in</Txt><Txt v="label" style={{ fontVariant: ['tabular-nums'] }}>{stake.toFixed(2)} USDC</Txt></Row>
                  <Row style={{ justifyContent: 'space-between' }}><Txt v="small">Winner takes</Txt><Txt v="label" color={C.up} style={{ fontVariant: ['tabular-nums'] }}>{pot} USDC</Txt></Row>
                  <Row style={{ justifyContent: 'space-between' }}><Txt v="small">Dead heat or no rival</Txt><Txt v="small" color={C.ink}>Your stake comes back</Txt></Row>
                </View>
                </TourTarget>

                <TourTarget id="clash-go">
                <Pressable onPress={ready ? open : () => setProof(true)} disabled={!!busy} accessibilityRole="button"
                  style={({ pressed }) => ({ marginTop: 14, height: 62, borderRadius: 31, backgroundColor: C.opp, alignItems: 'center', justifyContent: 'center', transform: [{ scale: pressed ? 0.97 : 1 }], shadowColor: C.opp, shadowOpacity: 0.45, shadowRadius: 18, shadowOffset: { width: 0, height: 6 } })}>
                  <Text style={{ ...FONT.bold, fontSize: 20, color: '#fff' }}>{busy === 'open' ? 'Opening…' : ready ? (mode === 'perps' ? `Find a rival · $${stake} at ${lev}×` : `Find a rival · $${stake}`) : 'Set up your wallet'}</Text>
                </Pressable>
                </TourTarget>
                <Txt v="small" style={{ textAlign: 'center', marginTop: 8, lineHeight: 18 }}>{mode === 'perps' ? `You both go long or short at ${lev}×, sealed until you both lock. Best return wins; liquidated loses on the spot.` : 'Your call is sealed until both of you lock. Best call wins.'}</Txt>

                <TourTarget id="clash-open">
                <Row style={{ justifyContent: 'space-between', marginTop: 28, marginBottom: 10 }}>
                  <Text style={{ ...FONT.bold, fontSize: 20, color: C.ink }}>Open clashes</Text>
                  <Txt v="small">{others.length} waiting</Txt>
                </Row>
                {boardErr ? <ErrorLine msg={boardErr} /> : null}
                {others.length === 0 ? (
                  <View style={{ alignItems: 'center', backgroundColor: '#15151B', borderRadius: 22, padding: 18 }}>
                    <Image source={ART.bellArt} style={{ width: 70, height: 70 }} contentFit="contain" />
                    <Txt v="small" style={{ textAlign: 'center', marginTop: 6 }}>No open clashes right now. Start one and the first rival in takes you on.</Txt>
                  </View>
                ) : others.map((d) => (
                  <OpenClash key={d.key} who={names.get(d.creator.toLowerCase())} stake={d.stake / USDC} secs={d.lenSecs} mask={d.poolMask ?? 0b111} lev={d.duelLev || 1} disabled={!ready || !!busy} onJoin={() => join(d)} />
                ))}
                </TourTarget>
              </>
            ) : null}
          </>
        ) : (
          <Animated.View entering={FadeInDown.springify()} style={{ marginTop: 6 }}>
            {duel.status === 0 ? (
              <View style={{ alignItems: 'center' }}>
                <Searching><View style={{ borderRadius: 70, borderWidth: 4, borderColor: C.brand, padding: 3 }}><ProfileAvatar p={meProf} size={110} /></View></Searching>
                <Text style={{ ...FONT.display, fontSize: 36, color: C.ink, marginTop: 34 }}>Finding a rival</Text>
                <Txt v="small" style={{ textAlign: 'center' }}>Your {fmtUsdc(duel.stake)} is in escrow on Base. The first player to join takes you on.</Txt>
                {me === 0 ? <Pressable onPress={cancel} disabled={!!busy} style={{ marginTop: 18 }}><Txt v="label" color={C.muted}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel and get it back'}</Txt></Pressable> : null}
              </View>
            ) : duel.mode === 0 && (duel.status === 1 || (duel.status === 2 && !rolledSeen)) ? (
              <View style={{ alignItems: 'center' }}>
                <FaceOff me={meProf} rival={rivalProf ?? undefined} meLabel={meProf?.name ?? 'You'} rivalLabel={rivalProf?.name ?? 'Rival'} />
                <View style={{ height: 22 }} />
                <CoinRoll pool={symbolsIn(duel.poolMask ?? 0b111)} landed={duel.status === 2 ? sym2 : null} />
              </View>
            ) : duel.status === 2 ? (
              <View style={{ alignItems: 'center' }}>
                {coinClash && me >= 0 && !(duel.picksCommitted & (1 << me)) ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginBottom: 14 }}>
                    {symbolsIn(duel.poolMask).map((s) => {
                      const i = COIN_SYMBOLS.indexOf(s);
                      return (
                        <Pressable key={s} onPress={() => setMyCoin(i)} accessibilityRole="radio" accessibilityState={{ checked: myCoin === i }}
                          style={{ borderRadius: 30, borderWidth: 3, borderColor: myCoin === i ? C.brand : 'transparent', padding: 2 }}>
                          <CoinToken sym={s} size={50} />
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <CoinToken sym={sym2} size={130} />
                <Text style={{ ...FONT.bold, fontSize: 38, letterSpacing: -1.2, color: C.ink, marginTop: 8 }}>{coinName(sym2)}</Text>
                <Txt v="small" style={{ textAlign: 'center' }}>{coinClash ? `Pick your coin, then call it. ${rivalProf?.name ?? 'Your rival'} picks theirs; the better return in ${duel.lenSecs} seconds wins.` : perps ? `Long or short at ${duelLev}× for ${duel.lenSecs} seconds. A ${(100 / duelLev).toFixed(duelLev >= 25 ? 1 : 0)}% move against you and you're liquidated.` : duel.lenSecs >= 3600 ? 'Where is it in 1 hour?' : `Where is it in ${duel.lenSecs} seconds?`}</Txt>
                <View style={{ alignSelf: 'stretch', marginTop: 20 }}>
                  {me >= 0 && !(duel.picksCommitted & (1 << me)) ? <CallButtons onUp={() => pick(1, duelLev)} onDown={() => pick(2, duelLev)} disabled={!!busy || (coinClash && myCoin === null)} {...(perps ? { upLabel: 'Long', downLabel: 'Short' } : {})} /> : (
                    <View style={{ alignItems: 'center', backgroundColor: '#15151B', borderRadius: 24, padding: 18 }}>
                      <Text style={{ ...FONT.display, fontSize: 28, color: C.ink }}>🔒 Locked</Text>
                      <Txt v="small" style={{ marginTop: 4, textAlign: 'center' }}>{duel.picksCommitted === 0b11 ? (duel.picksRevealed === 0b11 ? 'Both calls in. Going live…' : 'Both calls in. Revealing…') : `Sealed. Waiting for ${rivalProf?.name ?? 'your rival'} to call it…`}</Txt>
                    </View>
                  )}
                </View>
                <View style={{ alignSelf: 'stretch', marginTop: 26, backgroundColor: '#0E0E13', borderRadius: 26, paddingVertical: 18 }}>
                  <FaceOff me={meProf} rival={rivalProf} meLabel={meProf?.name ?? 'You'} rivalLabel={rivalProf?.name ?? 'Rival'} size={60} />
                  <Txt v="small" style={{ textAlign: 'center', marginTop: 12 }}>Winner takes {fmtUsdc(duel.stake * 2 - Math.floor((duel.stake * 2 * 300) / 10_000))}. Calls stay sealed until you both lock.</Txt>
                </View>
              </View>
            ) : (
              <>
                <LiveBoard me={meProf} rival={rivalProf} myPnl={myPnl} theirPnl={theirPnl} myCall={duel.side[me]} theirCall={duel.side[1 - me]} sym={sym2} price={coinClash ? pxOf(me) : price} entry={coinClash ? duel.entryPrices[mi] : duel.entryPrice} left={left} live={duel.status === 3}
                  perps={perps || duel.lev.some((l) => l > 1) ? { myLev: duel.lev[me] || duelLev, theirLev: duel.lev[1 - me] || duelLev, myKo: koMe, theirKo: koThem } : undefined} />
                {duel.status === 3 || duel.status === 4 ? <Taunts rival={rivalKey && !isZero(rivalKey) ? rivalKey : null} since={duel.startTs || duel.matchedAt} rivalName={rivalProf?.name ?? 'your rival'} /> : null}
                {price !== null ? (
                  <View style={{ marginTop: 18, backgroundColor: '#0E0E13', borderRadius: 24, paddingVertical: 10, overflow: 'hidden' }}>
                    <LiveChart data={[duel.entryPrice, ...hist, price]} w={Math.min(winW, 820) - 2 * S.gutter} h={230} refLine={duel.entryPrice} refLabel="start" color={myPnl >= theirPnl ? C.brand : C.opp} />
                  </View>
                ) : null}
              </>
            )}
            {setupLeft !== null && setupLeft < DUEL_SETUP_SECS - 30 ? (
              setupLeft <= 0
                ? <Btn title={busy === 'abort' ? 'Getting your money back…' : `${rivalProf?.name ?? 'Your rival'} went quiet · get your ${STAKE_USDC} USDC back`} kind="white" style={{ marginTop: 18 }} disabled={!!busy} onPress={abort} />
                : <Txt v="small" style={{ marginTop: 14, textAlign: 'center' }}>If it never starts, your money comes back: unlocks in {Math.floor(setupLeft / 60)}:{String(Math.floor(setupLeft % 60)).padStart(2, '0')}.</Txt>
            ) : null}
            <Hit k={duel.status === 4 && duel.ko ? 1 : 0} src={FX.ko} />
          </Animated.View>
        )}
        </TourScroll>
      </ScrollView>

      <Sheet open={proof} onClose={() => setProof(false)} title="Wallet and on-chain proof">
        <WalletCard chain={chain} note={`${STAKE_USDC} USDC each · 3% rake`} need={STAKE_USDC} />
        <Txt v="small" style={{ marginTop: 10 }}>Every step of a clash is a real Base transaction: stakes in a USDC escrow, the coin from Pyth Entropy, the entry, knockouts and the bell on signed Pyth Pro prices, the payout in the same contract.</Txt>
        {duel && me >= 0 && duel.status >= 3 && duel.status <= 5 ? <MirrorTradeCard run={`duel-8453-${duel.id}`} game="mirror-duel" legs={[{ sym: COIN_SYMBOLS[duel.coins[me as 0 | 1]]!, side: duel.side[me] === 2 ? 'short' : 'long' }]} usd={Math.min(1000, Math.max(5, duel.stake / 1e6 * 2))} ended={duel.status >= 4 || left === 0} /> : null}
        <TxStrip txs={txs} />
      </Sheet>
    </View>
  );
}
