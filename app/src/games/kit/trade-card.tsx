// The round's real trade (Nov 27): under the game while it runs, and on the result card at the bell. Every line comes
// from the relay's desk: the venue, the side, the size, and each transaction on Base. A leg that couldn't trade says why.
import { Linking, View } from 'react-native';
import { Btn, Row, Txt } from '@/ui/kit';
import { C, FONT } from '@/ui/tokens';
import type { DeskLeg, DeskRun } from '@/chain/desk';
import { tradeHeading, tradeProgress } from './trade-status';
import { GS, GT } from './tokens';

export type TradeState =
  | { k: 'none'; why: string }
  | { k: 'opening' }
  | { k: 'ready'; run: DeskRun }
  | { k: 'open'; run: DeskRun }
  | { k: 'closing'; run: DeskRun }
  | { k: 'closed'; run: DeskRun }
  | { k: 'failed'; why: string; run?: DeskRun };

const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-4)}`;
const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(Math.abs(n) < 1 ? 3 : 2)}`;
const px = (n: number) => (n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(4));

function Tx({ label, hash, mainnet }: { label: string; hash?: string; mainnet: boolean }) {
  if (!hash) return null;
  return (
    <Row style={{ justifyContent: 'space-between', gap: 10 }}>
      <Txt v="small">{label}</Txt>
      <Txt v="small" color={mainnet ? C.brandSoft : C.ink} style={{ ...FONT.semi, fontVariant: ['tabular-nums'] }}
        {...(mainnet ? { onPress: () => Linking.openURL(`https://basescan.org/tx/${hash}`) } : {})}>{short(hash)}</Txt>
    </Row>
  );
}

function LegView({ l, mainnet }: { l: DeskLeg; mainnet: boolean }) {
  const side = l.side === 'long' ? 'LONG' : l.side === 'short' ? 'SHORT' : 'FOLLOW';
  const color = l.side === 'long' ? C.up : l.side === 'short' ? C.down : C.ink;
  if (l.setup) {
    return (
      <View style={{ gap: 4 }}>
        <Row style={{ gap: 8 }}>
          <Txt v="small" color={color} style={{ ...FONT.bold }}>{side} {l.sym}</Txt>
          <Txt v="small" color={GT.warn} style={{ ...FONT.semi }}>Setup required</Txt>
        </Row>
        <Txt v="small">{l.setup}</Txt>
      </View>
    );
  }
  const what = l.venue === 'uniswap' ? `Bought ${l.market}` : `${l.market} perp on Veranta · ${l.lev}×`;
  return (
    <View style={{ gap: 4 }}>
      <Row style={{ justifyContent: 'space-between', gap: 8 }}>
        <Txt v="small" color={color} style={{ ...FONT.bold }}>{side} {l.sym}</Txt>
        {l.pnl !== undefined ? <Txt v="small" color={l.pnl >= 0 ? C.up : C.down} style={{ ...FONT.bold, fontVariant: ['tabular-nums'] }}>{l.pnl >= 0 ? '+' : ''}{money(l.pnl)}</Txt> : null}
      </Row>
      <Txt v="small">{what} · {money(l.usd ?? 0)} collateral · entry {px(l.entry ?? 0)}{l.exit !== undefined ? ` · exit ${px(l.exit)}` : ''}</Txt>
      {l.note ? <Txt v="small">{l.note}</Txt> : null}
      <Tx label={l.venue === 'uniswap' ? 'Buy' : 'Order'} hash={l.openTx} mainnet={mainnet} />
      <Tx label="Fill" hash={l.fillTx} mainnet={mainnet} />
      <Tx label={l.venue === 'uniswap' ? 'Sell' : 'Close'} hash={l.closeTx} mainnet={mainnet} />
      <Tx label="Close fill" hash={l.closeFillTx} mainnet={mainnet} />
      {l.error ? <Txt v="small" color={C.down}>{l.error}</Txt> : null}
    </View>
  );
}

/** The trade behind this round. `mainnet` makes each transaction a Basescan link; on the fork they're local. */
export function TradeCard({ s, mainnet, action }: { s: TradeState; mainnet: boolean; action?: { label: string; onPress: () => void; disabled?: boolean; details?: string } }) {
  const run = 'run' in s ? s.run : undefined;
  const head = tradeHeading(s.k, run);
  const progress = tradeProgress(run);
  return (
    <View style={{ marginTop: 14, backgroundColor: GT.panel, borderRadius: GS.radius.card, padding: 16, gap: 12 }} accessibilityLabel={head}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Txt v="small" color={C.ink} style={{ ...FONT.bold, letterSpacing: 0.6 }}>{head.toUpperCase()}</Txt>
        <Txt v="small">{mainnet ? 'Base' : 'Base fork (local)'}</Txt>
      </Row>
      {s.k === 'none' || s.k === 'failed' ? <Txt v="small" color={s.k === 'failed' ? C.down : C.muted}>{s.why}</Txt> : null}
      {run && !progress.opened && progress.submitted ? <Txt v="small">An order was submitted, but no position has been confirmed yet.</Txt> : null}
      {action ? <View style={{ gap: 8 }}>{action.details ? <Txt v="small">{action.details}</Txt> : null}<Btn title={action.label} onPress={action.onPress} disabled={action.disabled} /></View> : null}
      {run ? <Txt v="small">Total collateral {money(run.legs.reduce((n, l) => n + (l.setup ? 0 : l.usd ?? 0), 0))}. Returned at close with P&L and fees applied.</Txt> : null}
      {run?.legs.map((l, i) => <LegView key={`${l.sym}-${i}`} l={l} mainnet={mainnet} />)}
    </View>
  );
}
