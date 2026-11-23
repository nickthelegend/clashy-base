// What comes after a settled duel: move part of a win into the Stash (automatically, at the share the player set
// on chain, or with one tap), see where the result put you in your clan, and share it to the calls feed.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { USDC, readMany, same, type Address } from '@/chain/client';
import { errText, type useChain } from '@/chain/useChain';
import { readClanServer, readMyClan, readProfile, usePoll, useProfiles } from '@/chain/social';
import { ProfileAvatar } from './feed';
import { Lottie } from './lottie';
import { Btn, Card, ErrorLine, Row, Txt } from './kit';
import { C, F, FONT, fmtUsd } from './tokens';

type Chain = ReturnType<typeof useChain>;
const RP_WIN = 25;

/** Clan members by rank points, and how many places this win moved you up. */
async function clanStanding(me: Address) {
  const clan = await readMyClan(me);
  if (!clan) return null;
  const server = await readClanServer(clan);
  if (!server) return null;
  const players = await readMany(server.members.map((m) => ({ k: 'profiles' as const, fn: 'players', args: [m] })));
  const rows = server.members.map((m, i) => ({ owner: m, rp: Number((players[i] as unknown[])[2] ?? 0) })).sort((a, b) => b.rp - a.rp);
  const mine = rows.find((r) => same(r.owner, me));
  if (!mine) return null;
  const now = rows.findIndex((r) => same(r.owner, me));
  const before = rows.filter((r) => !same(r.owner, me) && r.rp > mine.rp - RP_WIN).length;
  return { name: server.name, rows, place: now + 1, climbed: Math.max(0, before - now) };
}

export function WinExtras({ chain, duel, winnings }: { chain: Chain; duel: bigint; winnings: number }) {
  const { me, send } = chain;
  const prof = usePoll(() => (me ? readProfile(me) : Promise.resolve(null)), 15000, [me]);
  const standing = usePoll(() => (me ? clanStanding(me) : Promise.resolve(null)), 15000, [me, duel.toString()]);
  const profiles = useProfiles();
  const names = profiles.status === 'ready' ? profiles.data : new Map();
  const [saved, setSaved] = useState<number | null>(null);
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string>();
  const flag = `clashy:base:won-saved:${duel}`;
  const save = async (share: number) => {
    if (!me) return;
    const amt = Math.floor(winnings * share * USDC);
    if (amt <= 0) return;
    setBusy('save'); setErr(undefined);
    try {
      await send(`Save ${(amt / USDC).toFixed(2)} USDC of the win`, 'stash', 'save', [BigInt(amt), 2], { usdc: BigInt(amt) });
      await AsyncStorage.setItem(flag, String(amt / USDC));
      setSaved(amt / USDC);
    } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  // the player's own setting saves a share of every win automatically, once per duel
  useEffect(() => {
    const p = prof.status === 'ready' ? prof.data : null;
    if (!p || saved !== null) return;
    AsyncStorage.getItem(flag).then((v) => {
      if (v) setSaved(Number(v));
      else if (p.saveBps > 0) save(p.saveBps / 10_000);
    }).catch(() => {});
  }, [prof.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const share = async () => {
    if (!me) return;
    setBusy('share'); setErr(undefined);
    try {
      // board 1 is the public calls feed; kind 2 is a clash, its ref the duel id
      await send('Share the win', 'social', 'post', [1, `Won a duel: +${winnings.toFixed(2)} USDC.`, 2, duel, 18446744073709551615n]);
      setShared(true);
    } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  const st = standing.status === 'ready' ? standing.data : null;
  const p = prof.status === 'ready' ? prof.data : null;
  return (
    <View style={{ alignSelf: 'stretch', marginTop: 12, gap: 10 }}>
      <Card style={{ padding: 12, backgroundColor: '#0D0D10' }}>
        {saved !== null ? (
          <Row style={{ gap: 8 }}>
            <Lottie name="coin" size={44} />
            <Txt v="label" color={C.up} style={{ flex: 1 }}>Saved {fmtUsd(saved)} to your Stash{p && p.saveBps ? ` (your ${p.saveBps / 100}% setting)` : ''}</Txt>
          </Row>
        ) : (
          <>
            <Txt v="label">Keep some of it</Txt>
            <Txt v="small" style={{ marginTop: 2 }}>Move a quarter, half or all of this win into your Stash, where it can't be staked.</Txt>
            <Row style={{ gap: 8, marginTop: 8 }}>
              {[0.25, 0.5, 1].map((s) => <Btn key={s} title={busy === 'save' ? '…' : fmtUsd(winnings * s)} kind="ghost" h={34} style={{ flex: 1 }} disabled={!!busy} onPress={() => save(s)} />)}
            </Row>
          </>
        )}
      </Card>
      {st ? (
        <Card style={{ padding: 12, backgroundColor: '#0D0D10' }}>
          <Txt v="label">{st.climbed > 0 ? `Up ${st.climbed} spot${st.climbed === 1 ? '' : 's'} in ${st.name}` : `#${st.place} in ${st.name}`}</Txt>
          {st.rows.slice(0, 4).map((r, i) => (
            <Row key={r.owner} style={{ gap: 10, marginTop: 8, backgroundColor: me && same(r.owner, me) ? 'rgba(171,159,242,0.15)' : 'transparent', borderRadius: 10, padding: 4 }}>
              <Txt v="label" style={{ width: 26, ...FONT.bold }}>{i + 1}</Txt>
              <ProfileAvatar p={names.get(r.owner.toLowerCase())} size={26} />
              <Txt v="label" style={{ flex: 1 }} lines={1}>{names.get(r.owner.toLowerCase())?.name ?? 'member'}</Txt>
              <Txt v="small">{r.rp} pts</Txt>
            </Row>
          ))}
        </Card>
      ) : null}
      {err ? <ErrorLine msg={err} /> : null}
      <Btn title={shared ? 'Shared to the feed' : busy === 'share' ? 'Sharing…' : 'Share the win to the feed'} kind="ghost" disabled={shared || !!busy} onPress={share} />
    </View>
  );
}

