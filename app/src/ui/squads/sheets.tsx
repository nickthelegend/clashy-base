// Squad drawers: start a squad (name + crest, createClan) and a squad's card from Discover (banner, level, members,
// chest, P&L, Join). Both write through Clashy's relay with the player's own wallet signing (ClashyClans on Base);
// errors are shown as the contract reports them.
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Pressable, TextInput, useWindowDimensions, View } from 'react-native';
import { eventFrom, read } from '@/chain/client';
import { saveSelected, fmtPnl, pnlColor, type SquadRank } from '@/chain/squads';
import type { Profile } from '@/chain/social';
import { errText, short, type useChain } from '@/chain/useChain';
import { Btn, CRESTS, ErrorLine, Row, Txt } from '@/ui/kit';
import { Sheet } from '@/ui/sheet';
import { C, F, FONT } from '@/ui/tokens';
import { CARD, GOLD, HAIR, LevelBar, MemberStack, SquadBanner } from './parts';

type Chain = ReturnType<typeof useChain>;

/** Runs a write with its own busy flag and readable error. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setErr(undefined);
    try { await fn(); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return { busy, err, setErr, run };
}

/** Every squad write goes through Clashy's relay: say so when it is offline. (On Base there is no player account to make first.) */
function ready(chain: Chain) {
  const { me, sponsor } = chain;
  if (!me || !sponsor) throw new Error("Clashy's payment relay is offline, so nothing can be sent right now. Try again in a minute.");
  return { me };
}
/** A squad name as ClashyClans keys it: bytes24, zero-padded UTF-8. */
const name24 = (n: string) => `0x${[...new TextEncoder().encode(n)].map((b) => b.toString(16).padStart(2, '0')).join('').padEnd(48, '0')}` as const;

export function CreateSquadSheet({ open, onClose, chain, onCreated }: { open: boolean; onClose: () => void; chain: Chain; onCreated: (clan: string) => void }) {
  const { width } = useWindowDimensions();
  const [name, setName] = useState('');
  const [crest, setCrest] = useState(0);
  const a = useAction();
  useEffect(() => { if (open) a.setErr(undefined); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // sheet: 18 px padding each side + 1 px border each side, three 10 px gaps
  const cell = Math.floor((Math.min(width, 560) - 38 - 3 * 10) / 4) - 1;
  const bytes = new TextEncoder().encode(name.trim()).length;
  const create = () => a.run(async () => {
    const n = name.trim();
    if (!n) throw new Error('Give your squad a name');
    if (bytes > 24) throw new Error('Squad names are at most 24 bytes');
    if (Number(await read('clans', 'clanByName', [name24(n)])) !== 0) throw new Error(`“${n}” is taken on chain`);
    ready(chain);
    const hash = await chain.send(`Create squad ${n}`, 'clans', 'createClan', [n, crest]);
    const clan = String((await eventFrom(hash, 'clans', 'ClanCreated')).clan);
    await saveSelected(clan);
    setName('');
    onCreated(clan);
  });
  return (
    <Sheet open={open} onClose={onClose} title="Start a squad">
      <View style={{ alignItems: 'center', marginTop: 2, marginBottom: 12 }}>
        <View style={{ width: 92, height: 92, borderRadius: 28, backgroundColor: CARD, alignItems: 'center', justifyContent: 'center' }}>
          <Image source={CRESTS[crest]} style={{ width: 80, height: 80 }} contentFit="contain" />
        </View>
        <Txt v="small" style={{ marginTop: 8, textAlign: 'center' }}>You're the captain. A shared USDC chest, two chat channels and squad wars.</Txt>
      </View>
      <Txt v="small" color={C.muted} style={{ ...FONT.bold, fontSize: 11, letterSpacing: 1, marginBottom: 6 }}>Name</Txt>
      <View style={{ height: 52, borderRadius: 16, backgroundColor: '#1C1C23', borderWidth: 1, borderColor: name ? C.brand : 'transparent', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14 }}>
        <TextInput value={name} onChangeText={setName} placeholder="e.g. diamond-hands" placeholderTextColor={C.dim} maxLength={24} autoCorrect={false} autoCapitalize="none"
          onSubmitEditing={create} style={{ flex: 1, color: C.ink, ...FONT.semi, fontSize: 16, height: 50 }} />
        <Txt v="small" color={bytes > 24 ? C.down : C.dim} style={{ fontVariant: ['tabular-nums'] }}>{bytes}/24</Txt>
      </View>
      <Txt v="small" color={C.muted} style={{ ...FONT.bold, fontSize: 11, letterSpacing: 1, marginTop: 16, marginBottom: 8 }}>Crest</Txt>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {CRESTS.map((src, i) => (
          <Pressable key={i} onPress={() => setCrest(i)} accessibilityLabel={`Crest ${i + 1}`}
            style={{ width: cell, height: cell, borderRadius: 18, backgroundColor: crest === i ? '#221F33' : '#1C1C23', borderWidth: 2, borderColor: crest === i ? C.brand : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
            <Image source={src} style={{ width: cell - 16, height: cell - 16 }} contentFit="contain" />
            {crest === i ? <View style={{ position: 'absolute', top: 6, right: 6, width: 18, height: 18, borderRadius: 9, backgroundColor: C.brand, alignItems: 'center', justifyContent: 'center' }}><Txt v="small" color={C.onBrand} style={{ fontSize: 11, ...FONT.bold }}>✓</Txt></View> : null}
          </Pressable>
        ))}
      </View>
      {a.err ? <ErrorLine msg={a.err} /> : null}
      <Btn title={a.busy ? 'Creating on chain…' : 'Create squad'} h={54} style={{ marginTop: 16 }} disabled={a.busy || !name.trim() || bytes > 24} onPress={create} />
      <Txt v="small" style={{ textAlign: 'center', marginTop: 8, fontSize: 11.5 }}>Free: Clashy's relay pays the fee.</Txt>
    </Sheet>
  );
}

const Stat = ({ k, v, color = C.ink }: { k: string; v: string; color?: string }) => (
  <View style={{ flex: 1, backgroundColor: '#1C1C23', borderRadius: 14, paddingVertical: 10, paddingHorizontal: 10 }}>
    <Txt v="small" lines={1} style={{ fontSize: 11 }}>{k}</Txt>
    <Txt v="label" lines={1} color={color} style={{ fontSize: 16, marginTop: 2, fontVariant: ['tabular-nums'] }}>{v}</Txt>
  </View>
);

export function SquadSheet({ squad, rank, mine, profiles, chain, onClose, onOpen }: {
  squad: SquadRank | null; rank: number; mine: boolean; profiles: Map<string, Profile>; chain: Chain; onClose: () => void; onOpen: (clan: string) => void;
}) {
  const a = useAction();
  useEffect(() => { a.setErr(undefined); }, [squad?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = squad;
  const join = () => a.run(async () => {
    if (!s) return;
    if (!chain.me) { chain.wallet.login?.(); return; }
    ready(chain);
    await chain.send(`Join ${s.name}`, 'clans', 'joinClan', [s.id]);
    await saveSelected(s.key);
    onOpen(s.key);
  });
  const capt = s ? profiles.get(s.captain.toLowerCase()) : undefined;
  const names = s ? s.wallets.map((w) => profiles.get(w.toLowerCase())?.name ?? short(w)) : [];
  return (
    <Sheet open={!!s} onClose={onClose}>
      {s ? (
        <View>
          <View style={{ borderRadius: 20, backgroundColor: CARD }}>
            <SquadBanner crest={s.crest} height={118} />
            {rank > 0 && rank <= 3 ? (
              <View style={{ position: 'absolute', top: 10, right: 10, backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: 10, paddingHorizontal: 9, height: 24, justifyContent: 'center' }}>
                <Txt v="small" color={GOLD} style={{ ...FONT.semi, fontSize: 12 }}>#{rank} SQUAD</Txt>
              </View>
            ) : null}
            <View style={{ paddingHorizontal: 14, paddingTop: 34, paddingBottom: 14 }}>
              <Txt v="title" lines={1} style={{ ...FONT.display, fontSize: 26, letterSpacing: -0.4 }}>{s.name}</Txt>
              <Txt v="small" lines={1} style={{ marginTop: 2 }}>{s.members} member{s.members === 1 ? '' : 's'} · captain {capt?.name ? `@${capt.name}` : short(s.captain)}{s.atWar ? ' · at war' : ''}</Txt>
              <View style={{ marginTop: 12 }}><LevelBar level={s.level} xp={s.xp} floor={s.levelFloor} next={s.levelNext} /></View>
            </View>
          </View>
          <Row style={{ gap: 8, marginTop: 12 }}>
            <Stat k="Squad P&L" v={fmtPnl(s.pnl)} color={pnlColor(s.pnl, C.up, C.down, C.ink)} />
            <Stat k="Chest" v={`$${s.chest.toFixed(2)}`} />
            <Stat k="Wars" v={`${s.wins}W ${s.losses}L`} />
          </Row>
          <Txt v="small" style={{ marginTop: 8, fontSize: 11.5, lineHeight: 16 }}>
            P&L = chest trades {fmtPnl(s.scorePnl)} + members' stocks {fmtPnl(s.stocksPnl)}{s.priced ? '' : ' (some prices still loading)'}, read from chain.
          </Txt>
          <Row style={{ gap: 12, marginTop: 14, backgroundColor: '#1C1C23', borderRadius: 16, padding: 12 }}>
            <MemberStack profiles={s.wallets.map((w) => profiles.get(w.toLowerCase()))} total={s.wallets.length} size={30} />
            <Txt v="small" lines={2} style={{ flex: 1, fontSize: 12.5 }} color="#C9C9D1">{names.slice(0, 3).join(', ')}{names.length > 3 ? ` and ${names.length - 3} more` : ''}</Txt>
          </Row>
          {a.err ? <ErrorLine msg={a.err} /> : null}
          {mine
            ? <Btn title="Open squad" h={56} style={{ marginTop: 14 }} onPress={() => onOpen(s.key)} />
            : <Btn title={a.busy ? 'Joining on chain…' : chain.me ? 'Join squad' : 'Sign in to join'} kind="white" h={56} style={{ marginTop: 14 }} disabled={a.busy} onPress={join} />}
          {!mine ? <Txt v="small" style={{ textAlign: 'center', marginTop: 8, fontSize: 11.5 }}>Free to join · you can be in as many squads as you like</Txt> : null}
          <View style={{ height: 4 }} />
        </View>
      ) : <View />}
    </Sheet>
  );
}
