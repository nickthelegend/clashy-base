// The squad pot (ClashySquadPot, Nov 28): the squad's daily clash goal. Each member adds 1 USDC to today's pot for each
// clash they played in the last 24 hours. Hit the goal and the pot splits by entries; miss it and a fifth burns and the
// rest rolls into the next pot. Every number here is read from Base.
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { allDuels, readMany, same, type Address } from '@/chain/client';
import { BigGo, SectionHead } from '@/ui/chest';
import { Btn, Row, Txt } from '@/ui/kit';
import { C, FONT, fmtUsd } from '@/ui/tokens';
import { CARD, GOLD, HAIR } from './parts';

type Day = { pot: number; rolledIn: number; goal: number; entries: number; status: number };
type View_ = { today: number; goal: number; carry: number; t: Day; y: Day; myToday: number; myShare: number; claimed: boolean; open: bigint[] };
const usd = (n: bigint | number) => Number(n) / 1e6;
const toDay = (r: { pot: bigint; rolledIn: bigint; goal: number; entries: number; status: number }): Day => ({ pot: usd(r.pot), rolledIn: usd(r.rolledIn), goal: Number(r.goal), entries: Number(r.entries), status: Number(r.status) });

export function SquadPot({ clan, captain, me, busy, run }: {
  clan: number; captain: boolean; me: Address | null; busy: string | null;
  /** runs a squad-pot call through the screen's send (label, function, args, USDC pulled) */
  run: (key: string, label: string, fn: string, args: readonly unknown[], usdc?: bigint) => void;
}) {
  const [v, setV] = useState<View_ | null>(null);
  const [err, setErr] = useState<string>();
  const [goal, setGoal] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [todayRaw, goalRaw, carryRaw] = await readMany([{ k: 'squadPot', fn: 'today' }, { k: 'squadPot', fn: 'goal', args: [clan] }, { k: 'squadPot', fn: 'carry', args: [clan] }]);
      const today = BigInt(todayRaw);
      const [t, y, myToday, myShare, claimed] = await readMany([
        { k: 'squadPot', fn: 'day', args: [clan, today] },
        { k: 'squadPot', fn: 'day', args: [clan, today - 1n] },
        { k: 'squadPot', fn: 'entriesOf', args: [clan, today, me ?? '0x0000000000000000000000000000000000000000'] },
        { k: 'squadPot', fn: 'shareOf', args: [clan, today - 1n, me ?? '0x0000000000000000000000000000000000000000'] },
        { k: 'squadPot', fn: 'claimed', args: [clan, today - 1n, me ?? '0x0000000000000000000000000000000000000000'] },
      ]);
      // my settled clashes from the last 24 h that haven't been added yet
      let open: bigint[] = [];
      if (me) {
        const now = Date.now() / 1000;
        const mine = (await allDuels(120)).filter((d) => d.status === 5 && (same(d.creator, me) || same(d.joiner, me)) && now - Number(d.endTs) < 86_400);
        const used = await readMany(mine.map((d) => ({ k: 'squadPot' as const, fn: 'used', args: [d.id, me] })));
        open = mine.filter((_, i) => !used[i]).map((d) => d.id);
      }
      setV({ today: Number(today), goal: Number(goalRaw), carry: usd(carryRaw), t: toDay(t), y: toDay(y), myToday: Number(myToday), myShare: usd(myShare), claimed: !!claimed, open });
      setErr(undefined);
    } catch (e) { setErr((e as Error).message.split('\n')[0]); }
  }, [clan, me]);
  useEffect(() => { void load(); const h = setInterval(load, 8000); return () => clearInterval(h); }, [load, busy]);

  if (err && !v) return (<><SectionHead title="Squad pot" sub="Hit the daily clash goal, split the pot" /><Txt v="small" color={C.down}>Couldn't read the squad pot: {err}</Txt></>);
  if (!v) return null;
  const g = v.t.entries ? v.t.goal : v.goal;
  const potNow = v.t.entries ? v.t.pot : v.carry;
  const pct = Math.min(1, v.t.entries / g);
  const yDone = v.y.entries > 0;
  const burned = v.y.status === 2 ? Math.round(v.y.pot * 0.2 * 1e6) / 1e6 : 0;

  return (
    <View>
      <SectionHead title="Squad pot" sub={`Hit ${g} clashes today and the pot splits`} />
      <View style={{ borderRadius: 28, backgroundColor: CARD, borderWidth: 1, borderColor: HAIR, padding: 16, gap: 12 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <View>
            <Txt v="small">Today's pot</Txt>
            <Txt v="title" color={C.ink} style={{ ...FONT.bold, fontVariant: ['tabular-nums'] }}>{fmtUsd(potNow)}</Txt>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Txt v="small">Clashes</Txt>
            <Txt v="title" color={pct >= 1 ? C.up : C.ink} style={{ ...FONT.bold, fontVariant: ['tabular-nums'] }}>{v.t.entries} / {g}</Txt>
          </View>
        </Row>
        <View style={{ height: 10, borderRadius: 5, backgroundColor: '#1C1A25', overflow: 'hidden' }}>
          <View style={{ width: `${pct * 100}%`, height: 10, borderRadius: 5, backgroundColor: pct >= 1 ? C.up : GOLD }} />
        </View>
        <Txt v="small">
          {v.t.rolledIn || (!v.t.entries && v.carry) ? `${fmtUsd(v.t.rolledIn || v.carry)} rolled over from a missed day. ` : ''}
          {v.myToday ? `You added ${v.myToday} today. ` : ''}1 USDC per clash you played in the last 24 h. Miss the goal and a fifth burns; the rest rolls over.
        </Txt>
        {v.open.length ? (
          <BigGo title={busy === 'pot-enter' ? 'Adding…' : `Add a clash · 1 USDC${v.open.length > 1 ? ` (${v.open.length} to add)` : ''}`} color={GOLD} fg="#000" disabled={!!busy}
            onPress={() => run('pot-enter', 'Add a clash to the squad pot', 'enter', [clan, v.open[0]], 1_000_000n)} />
        ) : <Txt v="small" color={C.muted}>Play a clash to add to the pot.</Txt>}

        {yDone ? (
          <View style={{ borderTopWidth: 1, borderTopColor: HAIR, paddingTop: 12, gap: 8 }}>
            <Txt v="small" color={C.ink} style={{ ...FONT.semi }}>
              {v.y.status === 0 ? `Yesterday: ${v.y.entries} of ${v.y.goal} · ${fmtUsd(v.y.pot)} waiting to settle`
                : v.y.status === 1 ? `Yesterday: goal hit, ${v.y.entries} of ${v.y.goal} · ${fmtUsd(v.y.pot)} split`
                  : `Yesterday: missed, ${v.y.entries} of ${v.y.goal} · ${fmtUsd(burned)} burned, the rest rolled over`}
            </Txt>
            {v.y.status === 0 ? <Btn title={busy === 'pot-settle' ? 'Settling…' : 'Settle yesterday'} kind="ghost" h={46} style={{ borderRadius: 23 }} disabled={!!busy}
              onPress={() => run('pot-settle', "Settle yesterday's squad pot", 'settle', [clan, BigInt(v.today - 1)])} /> : null}
            {v.y.status === 1 && v.myShare > 0 && !v.claimed ? <BigGo title={busy === 'pot-claim' ? 'Claiming…' : `Claim ${fmtUsd(v.myShare)}`} color={C.up} fg="#000" disabled={!!busy}
              onPress={() => run('pot-claim', 'Claim your share of the squad pot', 'claim', [clan, BigInt(v.today - 1)])} /> : null}
            {v.y.status === 1 && v.claimed ? <Txt v="small" color={C.up}>You claimed {fmtUsd(v.myShare)}.</Txt> : null}
          </View>
        ) : null}

        {captain ? (
          <Row style={{ gap: 8, borderTopWidth: 1, borderTopColor: HAIR, paddingTop: 12 }}>
            <Txt v="small" style={{ flex: 1 }}>Daily goal (from the next pot)</Txt>
            <Btn title="−" kind="ghost" h={40} style={{ width: 44, borderRadius: 20 }} disabled={!!busy} onPress={() => setGoal(Math.max(2, (goal ?? v.goal) - 1))} />
            <Txt v="body" color={C.ink} style={{ ...FONT.bold, minWidth: 28, textAlign: 'center' }}>{goal ?? v.goal}</Txt>
            <Btn title="+" kind="ghost" h={40} style={{ width: 44, borderRadius: 20 }} disabled={!!busy} onPress={() => setGoal(Math.min(200, (goal ?? v.goal) + 1))} />
            {goal !== null && goal !== v.goal ? <Btn title={busy === 'pot-goal' ? 'Saving…' : 'Save'} kind="brand" h={40} style={{ borderRadius: 20, paddingHorizontal: 14 }} disabled={!!busy}
              onPress={() => run('pot-goal', `Set the squad's daily goal to ${goal}`, 'setGoal', [clan, goal])} /> : null}
          </Row>
        ) : null}
        {err ? <Txt v="small" color={C.down}>{err}</Txt> : null}
      </View>
    </View>
  );
}
