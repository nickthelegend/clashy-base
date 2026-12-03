// On-chain Royale on Base (ClashyRoyale): entries escrowed in USDC, Pyth Entropy rolls one coin, every round each
// player calls up or down, wrong or missing calls cost a life, and the survivors split the pot. Rounds start and end on
// signed Pyth Pro prices; Clashy's keeper resolves each round and settles (anyone could: resolveRound is permissionless).
// The look lives in ui/royale.tsx; wallet and transaction proof live in the bottom drawer.
import { MirrorTradeCard } from '@/games/kit/player-trade-card';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  COIN_SYMBOLS, CRYPTO_MASK, NET, USDC, allTours, eventFrom, priceOf, priceUpdate, readTour, rollFee, same, type Address, type TourView,
} from '@/chain/client';
import { useProfiles, type Profile } from '@/chain/social';
import { TxStrip, WalletCard, errText, short, useChain } from '@/chain/useChain';
import { CallButtons, coinName } from '@/ui/clash';
import { ClayLoop } from '@/ui/clay';
import { FX, Hit, RoundBanner } from '@/ui/fx';
import { ART, BackBtn, ErrorLine, LiveDot, Row, Txt } from '@/ui/kit';
import { useDeskColumn } from '@/ui/layout';
import { TourScroll, TourTarget, useScreenTour, useTourScroll } from '@/tour';
import { Lottie } from '@/ui/lottie';
import { BigCta, EDGE, GOLD, Hearts, HowItWorks, OpenRoyale, RoundRing, SURFACE, Segmented, StatusPill, Table, TableRoll, type Seat } from '@/ui/royale';
import { Sheet } from '@/ui/sheet';
import { C, F, FONT, S, fmtUsd } from '@/ui/tokens';

const ACTIVE = 'clashy:base:tour';
const NO_COIN = 255;
/** A coin Pyth Entropy has rolled: any of the Arena's coins (crypto or a stock), never NO_COIN. */
const rolled = (coin: number) => coin !== NO_COIN && coin < COIN_SYMBOLS.length;
/** Royale entry, in USDC. */
const ENTRY_USDC = 2;
const ROUND_SECS = 10;
const MAX_ROUNDS = 10;
/** ClashyArena's rake, in basis points. */
const RAKE_BPS = 300;
/** Lobbies older than this go under "Older": they are real and still open, but most likely abandoned. */
const STALE_MIN = 30;
/** The Royale coin is rolled from the three cryptos. */
const POOL = COIN_SYMBOLS.slice(0, 3);
const ago = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'opened just now';
  if (m < 60) return `opened ${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `opened ${h} h ago` : `opened ${Math.round(h / 24)} days ago`;
};
/** What the survivors share once a table is full: every entry minus the rake, as the contract computes it. */
const potAfterRake = (entryBase: number, n: number) => (entryBase * n - Math.floor((entryBase * n * RAKE_BPS) / 10_000)) / USDC;

export default function OnchainRoyale() {
  const insets = useSafeAreaInsets();
  const col = useDeskColumn(820);
  const chain = useChain(['Resolve round']);
  const { me: wallet, sponsor, hasPlayer, bal, busy, guard, send, err, setErr } = chain;
  const profiles = useProfiles();
  const names: Map<string, Profile> = profiles.status === 'ready' ? profiles.data : new Map();

  const [active, setActive] = useState<string | null>(null);
  const [tour, setTour] = useState<TourView | null>(null);
  const [lobby, setLobby] = useState<TourView[]>([]);
  const [lobbyErr, setLobbyErr] = useState<string>();
  const [price, setPrice] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now() / 1000);
  const [proof, setProof] = useState(false);
  const [showOld, setShowOld] = useState(false);
  /** My hearts as last seen, to flash a broken heart the moment I lose one. */
  const myLives = useRef<number | null>(null);
  const [lostK, setLostK] = useState(0);

  // host form (Pyth Entropy rolls the coin as soon as the Royale is created)
  const [seats, setSeats] = useState<'2' | '4' | '8' | '16'>('4');
  const [lives, setLives] = useState<'1' | '2' | '3'>('2');

  const setActiveTour = async (k: string | null) => {
    setActive(k); setTour(null); myLives.current = null;
    if (k) await AsyncStorage.setItem(ACTIVE, k); else await AsyncStorage.removeItem(ACTIVE);
  };
  useEffect(() => { AsyncStorage.getItem(ACTIVE).then((v) => v && setActive(v)).catch(() => {}); }, []);
  useEffect(() => { const h = setInterval(() => setNow(Date.now() / 1000), 250); return () => clearInterval(h); }, []);

  // the lobby is public: shown whether or not this device has signed in
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const all = await allTours();
        if (alive) { setLobby(all.filter((t) => t.status === 0).sort((a, b) => Number(b.id - a.id))); setLobbyErr(undefined); }
      } catch (e) { if (alive) setLobbyErr(`Cannot read open Royales from ${NET.label}: ${errText(e)}`); }
    };
    load();
    const h = setInterval(load, 3000);
    return () => { alive = false; clearInterval(h); };
  }, []);

  // the active Royale, polled every second; the keeper resolves rounds and settles, this device only calls
  useEffect(() => {
    if (!active || !wallet || !sponsor) return;
    let alive = true;
    const step = async () => {
      const t = await readTour(active).catch(() => null);
      if (!alive || !t) return;
      setTour(t);
      if (rolled(t.coin)) setPrice(await priceOf(t.coin).catch(() => null));
    };
    step();
    const h = setInterval(step, 1000);
    return () => { alive = false; clearInterval(h); };
  }, [active, wallet, sponsor]); // eslint-disable-line react-hooks/exhaustive-deps

  const host = guard('host', async () => {
    const entry = BigInt(ENTRY_USDC * USDC);
    const hash = await send('Host a Royale · escrow USDC entry', 'royale', 'createTour', [entry, +seats, CRYPTO_MASK, +lives, MAX_ROUNDS, ROUND_SECS], { usdc: entry });
    const ev = await eventFrom(hash, 'royale', 'TourCreated');
    await send('Roll the coin · Pyth Entropy', 'royale', 'requestTourCoin', [ev.id], { value: await rollFee() });
    await setActiveTour(String(ev.id));
  });
  const join = (t: TourView) => guard(`join-${t.key}`, async () => {
    await send('Join · escrow USDC entry', 'royale', 'joinTour', [t.id], { usdc: BigInt(t.entry) });
    await setActiveTour(t.key);
  })();
  const goLive = guard('live', async () => {
    if (!tour) return;
    await send('Start round 1 · signed Pyth price', 'royale', 'startTour', [tour.id, await priceUpdate(tour.coin)]);
  });
  const cancel = guard('cancel', async () => {
    if (!tour) return;
    await send('Cancel · refund every entry', 'royale', 'cancelTour', [tour.id]);
    await setActiveTour(null);
  });
  const call = (dir: 1 | 2) => guard(`call-${dir}`, () => send(`Call ${dir === 1 ? 'up ▲' : 'down ▼'}`, 'royale', 'callRound', [tour!.id, dir]))();

  const me = tour && wallet ? tour.players.findIndex((p) => same(p, wallet)) : -1;
  const isHost = !!(tour && wallet && same(tour.creator, wallet));
  const sym = tour && rolled(tour.coin) ? COIN_SYMBOLS[tour.coin] : null;
  const left = tour ? Math.max(0, tour.roundStartedAt + tour.roundSecs - now) : 0;
  const move = tour && price ? price - tour.roundPrice : 0;
  const movePct = tour && price && tour.roundPrice ? (move / tour.roundPrice) * 100 : 0;
  const ready = hasPlayer && (bal ?? 0) >= ENTRY_USDC;
  /** The pot in USDC. */
  const pot = tour ? (tour.entry * tour.count) / USDC : 0;
  const top = tour ? Math.max(0, ...tour.lives) : 0;
  // payout exactly as the program does it: rake = floor(pot * 300 bps), survivors split the rest
  const survivors = tour && top > 0 ? tour.lives.filter((l) => l === top).length : 0;
  const payout = tour ? potAfterRake(tour.entry, tour.count) : 0;
  const survived = !!tour && top > 0 && me >= 0 && tour.lives[me] === top;
  const share = survivors ? payout / survivors : 0;
  const aliveNow = tour ? tour.lives.filter((l) => l > 0).length : 0;

  // a broken heart flashes the moment a resolved round takes one of mine
  useEffect(() => {
    if (!tour || me < 0) return;
    const l = tour.lives[me];
    if (myLives.current !== null && l < myLives.current) setLostK((k) => k + 1);
    myLives.current = l;
  }, [tour?.lives.join(','), me]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (k: Address) => (wallet && same(k, wallet) ? 'You' : names.get(k.toLowerCase())?.name ?? `Player ${k.slice(2, 6)}`);
  const seatsOf = (t: TourView, winnersOnly = false): Seat[] => t.players.map((p, i) => ({
    key: p, profile: names.get(p.toLowerCase()), name: nameOf(p), lives: t.lives[i]!, you: !!wallet && same(p, wallet), host: same(p, t.creator),
    called: t.calls[i] !== 0, winner: winnersOnly && top > 0 && t.lives[i] === top,
  }));

  const fresh = lobby.filter((t) => Date.now() - t.createdAt * 1000 < STALE_MIN * 60_000);
  const older = lobby.filter((t) => Date.now() - t.createdAt * 1000 >= STALE_MIN * 60_000);
  const lobbyCard = (t: TourView, stale: boolean) => {
    const mine = !!wallet && t.players.some((p) => same(p, wallet));
    return (
      <OpenRoyale key={t.key} host={names.get(t.creator.toLowerCase())} hostName={nameOf(t.creator)} taken={t.count} max={t.maxPlayers} lives={t.startLives}
        pot={(t.entry * t.count) / USDC} age={`${(t.entry / USDC).toFixed(0)} USDC in · ${ago(Date.now() - t.createdAt * 1000)}`} mine={mine} stale={stale}
        disabled={!!busy} onOpen={() => setActiveTour(t.key)} onJoin={() => (ready ? join(t) : setProof(true))} />
    );
  };

  const inGame = !!active && !!tour && tour.status < 3;
  const over = !!active && !!tour && tour.status >= 3;
  const ts = useTourScroll<ComponentRef<typeof ScrollView>>();
  // the lobby only: no tour while a Royale is open on this device (or still being looked up)
  useScreenTour('royale', !active);

  return (
    <View style={{ flex: 1, backgroundColor: '#07070A' }}>
      <ScrollView ref={ts.ref} onScroll={ts.onScroll} scrollEventThrottle={16} contentContainerStyle={{ ...col, paddingTop: insets.top + 6, paddingHorizontal: S.gutter, paddingBottom: insets.bottom + 40 }}>
        <TourScroll value={ts.scroller}>
        <Row style={{ gap: 10, marginBottom: 6 }}>
          <BackBtn onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
          <View style={{ flex: 1 }} />
          <TourTarget id="royale-wallet">
          <Pressable onPress={() => setProof(true)} accessibilityRole="button" accessibilityLabel="Wallet and on-chain proof"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: SURFACE, borderRadius: 16, paddingHorizontal: 12, height: 44 }}>
            <LiveDot color={C.up} /><Txt v="small" color={C.ink} style={{ ...FONT.semi }}>{bal === null ? 'Wallet' : `${bal.toFixed(2)} USDC`}</Txt>
          </Pressable>
          </TourTarget>
        </Row>
        {err ? <ErrorLine msg={err} /> : null}

        {over && tour ? (
          tour.status === 3 ? (
            /* ---------- results ---------- */
            <Animated.View entering={FadeInDown.springify()} style={{ alignItems: 'center', paddingTop: 6 }}>
              <View>
                <ClayLoop name={survived ? 'win' : me >= 0 ? 'ko' : 'royale'} size={170} loop={survived} style={{ borderRadius: 36 }} />
                {survived ? <Lottie name="confetti" size={300} style={{ position: 'absolute', left: -65, top: -70 }} /> : null}
              </View>
              <Text style={{ ...FONT.display, fontSize: 38, color: me < 0 ? C.ink : survived ? C.up : C.down, marginTop: 8, letterSpacing: -1, textAlign: 'center' }}>
                {me < 0 ? 'Royale over' : survived ? 'You survived' : 'Knocked out'}
              </Text>
              {me >= 0 ? (
                <Text style={{ ...FONT.display, fontSize: 30, color: survived ? GOLD : C.ink }}>{survived ? `+${share.toFixed(2)} USDC` : `−${(tour.entry / USDC).toFixed(2)} USDC`}</Text>
              ) : null}
              <Txt v="small" style={{ textAlign: 'center', marginTop: 6 }}>
                {survivors === 0 ? 'Nobody had a heart left.' : survivors === 1 ? 'Last one standing took the pot.' : `${survivors} survivors split ${payout.toFixed(2)} USDC.`}
                {' '}{tour.round} round{tour.round === 1 ? '' : 's'} on {sym ? coinName(sym) : 'the coin'}.
              </Txt>
              <View style={{ alignSelf: 'stretch', marginTop: 20, backgroundColor: '#0E0E13', borderRadius: 26, paddingVertical: 18, paddingHorizontal: 10 }}>
                <Text style={{ ...FONT.semi, fontSize: 18, color: C.ink, textAlign: 'center', marginBottom: 14 }}>The table</Text>
                <Table seats={seatsOf(tour, true)} startLives={tour.startLives} />
              </View>
              <BigCta title="Back to the lobby" color={C.ink} onPress={() => setActiveTour(null)} />
            </Animated.View>
          ) : (
            /* ---------- cancelled ---------- */
            <Animated.View entering={FadeInDown.springify()} style={{ alignItems: 'center', backgroundColor: SURFACE, borderRadius: 26, padding: 18, marginTop: 6 }}>
              <Image source={ART.stash} style={{ width: 90, height: 90 }} contentFit="contain" />
              <Text style={{ ...FONT.display, fontSize: 26, color: C.ink, marginTop: 6, textAlign: 'center' }}>{(tour.entry / USDC).toFixed(2)} USDC IS BACK</Text>
              <Txt v="small" style={{ textAlign: 'center', marginTop: 4 }}>The Royale was cancelled before round 1, so every entry went straight back to its player.</Txt>
              <BigCta title="Back to the lobby" color={C.ink} onPress={() => setActiveTour(null)} />
            </Animated.View>
          )
        ) : inGame && tour ? (
          <Animated.View entering={FadeInDown.springify()} style={{ marginTop: 6 }}>
            {tour.status === 0 ? (
              /* ---------- waiting room ---------- */
              <View style={{ alignItems: 'center' }}>
                <TableRoll pool={POOL} landed={sym} />
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 20, alignSelf: 'stretch' }}>
                  {[['Pot', fmtUsd(pot)], ['Seats', `${tour.count}/${tour.maxPlayers}`], ['Hearts', `${tour.startLives}`]].map(([k, v]) => (
                    <View key={k} style={{ flex: 1, backgroundColor: SURFACE, borderRadius: 20, paddingVertical: 12, alignItems: 'center' }}>
                      <Text style={{ ...FONT.bold, fontSize: 10.5, color: C.muted, letterSpacing: 1 }}>{k}</Text>
                      <Text style={{ ...FONT.semi, fontSize: 19, letterSpacing: -0.3, color: k === 'Pot' ? GOLD : C.ink, marginTop: 2 }} numberOfLines={1}>{v}</Text>
                    </View>
                  ))}
                </View>
                <View style={{ alignSelf: 'stretch', marginTop: 14, backgroundColor: '#0E0E13', borderRadius: 26, paddingVertical: 18, paddingHorizontal: 10 }}>
                  <Table seats={seatsOf(tour)} startLives={tour.startLives} empty={Math.max(0, tour.maxPlayers - tour.count)} />
                </View>
                {isHost && !tour.onEr ? (
                  <View style={{ alignSelf: 'stretch' }}>
                    <BigCta
                      title={busy === 'live' ? 'Starting…' : tour.count < 2 ? 'Waiting for players' : !rolled(tour.coin) ? 'Rolling the coin…' : `Start · ${tour.count} Players`}
                      disabled={!!busy || tour.count < 2 || !rolled(tour.coin)} onPress={goLive} />
                    <Txt v="small" style={{ textAlign: 'center', marginTop: 8 }}>{tour.count < 2 ? 'Share the table: anyone with a Clashy wallet can join from the lobby.' : 'Start whenever you like. Empty seats just stay empty.'}</Txt>
                    <Pressable onPress={cancel} disabled={!!busy} style={{ marginTop: 10, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                      <Txt v="label" color={C.muted}>{busy === 'cancel' ? 'Refunding…' : 'Cancel and refund everyone'}</Txt>
                    </Pressable>
                  </View>
                ) : (
                  <View style={{ alignItems: 'center', marginTop: 18 }}>
                    <Text style={{ ...FONT.display, fontSize: 24, color: C.ink, textAlign: 'center' }}>{tour.onEr ? 'Starting round 1…' : 'Waiting for the host'}</Text>
                    <Txt v="small" style={{ textAlign: 'center', marginTop: 4 }}>{tour.onEr ? 'Get ready to call it.' : `${nameOf(tour.creator)} starts the Royale. Your ${(tour.entry / USDC).toFixed(2)} USDC is held safely until then.`}</Txt>
                  </View>
                )}
              </View>
            ) : tour.status === 1 ? (
              /* ---------- live round ---------- */
              <View style={{ alignItems: 'center' }}>
                <RoundBanner round={tour.round} />
                <Row style={{ gap: 8 }}>
                  <StatusPill text={`Round ${tour.round} / ${tour.maxRounds}`} color={GOLD} dot={false} />
                  <StatusPill text={`${aliveNow} Left`} color={C.opp} />
                </Row>
                <View style={{ marginTop: 16 }}><RoundRing sym={sym ?? 'SOL'} left={left} total={tour.roundSecs} /></View>
                <Text style={{ ...FONT.bold, fontSize: 38, letterSpacing: -1.2, color: move > 0 ? C.up : move < 0 ? C.down : C.ink, marginTop: 10 }}>{price ? fmtUsd(price) : '…'}</Text>
                <Txt v="small">{sym ? coinName(sym) : 'Coin'} from {fmtUsd(tour.roundPrice)} · {movePct >= 0 ? '+' : ''}{movePct.toFixed(3)}%</Txt>
                <Text style={{ ...FONT.semi, fontSize: 20, color: left > 0 && left < 3 ? C.opp : C.muted, marginTop: 8 }}>{left > 0 ? `${Math.ceil(left)} S to call` : 'Calling it…'}</Text>
                <View style={{ alignSelf: 'stretch', marginTop: 16 }}>
                  {me >= 0 && tour.lives[me] > 0 ? (
                    tour.calls[me] ? (
                      <View style={{ alignItems: 'center', backgroundColor: SURFACE, borderRadius: 24, padding: 18, borderWidth: 2, borderColor: tour.calls[me] === 1 ? C.up : C.down }}>
                        <Text style={{ ...FONT.display, fontSize: 24, color: tour.calls[me] === 1 ? C.up : C.down, textAlign: 'center' }}>{tour.calls[me] === 1 ? '▲ You called up' : '▼ You called down'}</Text>
                        <Txt v="small" style={{ marginTop: 4, textAlign: 'center' }}>Locked in. Wrong call costs a heart when the clock hits zero.</Txt>
                      </View>
                    ) : <CallButtons onUp={() => call(1)} onDown={() => call(2)} disabled={!!busy || left <= 0} />
                  ) : me >= 0 ? (
                    <View style={{ alignItems: 'center', backgroundColor: SURFACE, borderRadius: 24, padding: 18 }}>
                      <Text style={{ ...FONT.display, fontSize: 30, color: C.down }}>You're out</Text>
                      <Txt v="small" style={{ marginTop: 4, textAlign: 'center' }}>No hearts left. Watch who outlasts the table.</Txt>
                    </View>
                  ) : null}
                </View>
                {me >= 0 && tour.lives[me] > 0 ? (
                  <Row style={{ gap: 8, marginTop: 14 }}><Txt v="small">Your hearts</Txt><Hearts lives={tour.lives[me]} max={tour.startLives} size={22} /></Row>
                ) : null}
                <View style={{ alignSelf: 'stretch', marginTop: 20, backgroundColor: '#0E0E13', borderRadius: 26, paddingVertical: 18, paddingHorizontal: 10 }}>
                  <Text style={{ ...FONT.semi, fontSize: 18, color: C.ink, textAlign: 'center', marginBottom: 14 }}>STILL STANDING · {aliveNow}</Text>
                  <Table seats={seatsOf(tour)} startLives={tour.startLives} showCalls />
                </View>
              </View>
            ) : (
              /* ---------- final round resolved, paying out ---------- */
              <View style={{ alignItems: 'center' }}>
                <ClayLoop name="royale" size={150} style={{ borderRadius: 34 }} />
                <Text style={{ ...FONT.display, fontSize: 34, color: C.ink, marginTop: 8, textAlign: 'center' }}>Final bell</Text>
                <Txt v="small" style={{ textAlign: 'center' }}>{tour.onEr ? 'Locking in the last round…' : `Paying ${fmtUsd(payout)} to the survivors…`}</Txt>
                <View style={{ alignSelf: 'stretch', marginTop: 20, backgroundColor: '#0E0E13', borderRadius: 26, paddingVertical: 18, paddingHorizontal: 10 }}>
                  <Table seats={seatsOf(tour, true)} startLives={tour.startLives} />
                </View>
              </View>
            )}
            <Hit k={lostK} src={FX.heartBroken} />
          </Animated.View>
        ) : (
          /* ---------- lobby ---------- */
          <>
            <TourTarget id="royale-intro" style={{ marginTop: 4 }}>
            <View style={{ alignItems: 'center' }}>
              <ClayLoop name="royale" size={150} style={{ borderRadius: 34 }} />
              <Text style={{ ...FONT.bold, fontSize: 42, letterSpacing: -1.4, color: C.ink, marginTop: -4 }}>Royale</Text>
              <Txt v="small" style={{ textAlign: 'center' }}>{ENTRY_USDC} USDC in. Last one standing takes the pot.</Txt>
            </View>
            <HowItWorks secs={ROUND_SECS} />
            </TourTarget>
            <Segmented label="Seats" value={seats} onChange={setSeats} items={(['2', '4', '8', '16'] as const).map((k) => ({ key: k, label: k }))} />
            <Segmented label="Hearts each" value={lives} onChange={setLives} items={(['1', '2', '3'] as const).map((k) => ({
              key: k,
              label: (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Text style={{ ...FONT.semi, fontSize: 18, color: lives === k ? '#000' : C.ink }}>{k}</Text>
                  <Image source={FX.heart} style={{ width: 18, height: 18 }} contentFit="contain" />
                </View>
              ),
            }))} />
            <TourTarget id="royale-host" style={{ marginTop: 12 }}>
            <Txt v="small" style={{ textAlign: 'center' }}>
              A full table of {seats} pays <Text style={{ ...FONT.bold, color: GOLD }}>{fmtUsd(potAfterRake(ENTRY_USDC * USDC, +seats))}</Text> to whoever is left.
            </Txt>
            <BigCta title={busy === 'host' ? 'Hosting…' : ready ? `Host · ${ENTRY_USDC} USDC` : 'Set up your wallet'} disabled={!!busy} onPress={ready ? host : () => setProof(true)} />
            </TourTarget>

            <TourTarget id="royale-open" style={{ marginTop: 28 }}>
            <Row style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <Text style={{ ...FONT.display, fontSize: 24, color: C.ink }}>Open royales</Text>
              <Txt v="small">{fresh.length} open</Txt>
            </Row>
            {lobbyErr ? <ErrorLine msg={lobbyErr} /> : null}
            {fresh.length === 0 ? (
              <View style={{ alignItems: 'center', backgroundColor: SURFACE, borderRadius: 22, padding: 18 }}>
                <Image source={ART.bellArt} style={{ width: 70, height: 70 }} contentFit="contain" />
                <Txt v="small" style={{ textAlign: 'center', marginTop: 6 }}>No fresh tables right now. Host one and players can jump in from here.</Txt>
              </View>
            ) : fresh.map((t) => lobbyCard(t, false))}
            </TourTarget>

            {older.length ? (
              <>
                <Pressable onPress={() => setShowOld((s) => !s)} accessibilityRole="button" style={{ height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8 }}>
                  <Txt v="label" color={C.muted}>Older tables · {older.length}</Txt>
                  <Txt v="small" color={C.muted}>{showOld ? 'Hide ▲' : 'Show ▼'}</Txt>
                </Pressable>
                {showOld ? (
                  <>
                    <Txt v="small" style={{ marginBottom: 8 }}>Opened over {STALE_MIN} minutes ago. Still open on chain, but the host may be gone.</Txt>
                    {older.map((t) => lobbyCard(t, true))}
                  </>
                ) : null}
              </>
            ) : null}
          </>
        )}
        </TourScroll>
      </ScrollView>

      <Sheet open={proof} onClose={() => setProof(false)} title="Wallet and on-chain proof">
        <WalletCard chain={chain} note={`entry ${ENTRY_USDC} USDC · ${ROUND_SECS} s rounds · 3% rake · fees and rent paid by Clashy`} need={ENTRY_USDC} />
        <Txt v="small" style={{ marginTop: 10 }}>
          Every step of a Royale is a real transaction on {NET.label}: entries in a USDC escrow, the coin rolled by Pyth Entropy, every round called on chain and resolved on signed Pyth Pro prices, the survivors paid in the same contract.
          {active ? ` This Royale: #${active}.` : ''}
        </Txt>
        {tour && me >= 0 && tour.status >= 1 && tour.coin !== 255 ? <MirrorTradeCard run={`royale-8453-${tour.id}`} game="mirror-royale" legs={[{ sym: COIN_SYMBOLS[tour.coin]!, side: 'follow' }]} usd={Math.min(1000, Math.max(5, tour.entry * tour.count / 1e6 * 2))} ended={tour.status >= 2} /> : null}
        <TxStrip txs={chain.txs} />
      </Sheet>
    </View>
  );
}
