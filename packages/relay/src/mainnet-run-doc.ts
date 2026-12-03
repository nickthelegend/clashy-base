// Read-only runbook generator. Costs come only from measured simulation calls and fresh public quotes.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rpcClient } from './tape.ts';
import { GAMES } from '../../../app/src/games/catalog.ts';
import { ENGINE_TRADE } from '../../../app/src/games/kit/trade.ts';
import type { SimGame, SimLeg } from './simulate-mainnet.ts';
const START: Record<string, string> = { updown: 'UP', race: 'Back <picked market>', range: 'STAY / BREAK or the displayed band choice', touch: 'Go for <selected target multiplier>', cashout: 'LONG or Open <fixed side> <leverage>×', survive: 'LONG or Start at <leverage>×', guess: 'Lock in my guess', streak: 'UP', podium: 'Lock the order', draft: 'Start the race', snipe: 'Open the window', compare: 'Tap the chosen market', capguess: 'HIGHER', ko: 'SHORT', royale: 'UP', flip: 'LONG', addonce: 'SHORT', bingo: 'Play this card', bracket: 'Lock in my bracket', elim: 'Back <picked market>', leader: 'CHASE', tapgrid: 'Tap the chosen cell', picks: 'Lock <count> picks', tower: 'Climb', mines: 'Tap a tile', roulette: 'Spin', rewind: 'LOWER or Lock it in', whochart: 'Tap the chosen market', candle: 'Tap the displayed candle choice', path: 'Lock path · <multiplier>', sync: 'SAME / SPLIT', timer: 'Start' };
const esc = (s: unknown) => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
const flat = (l: SimLeg) => l.fallback ?? l;
const writes = new Set(['approve', 'open', 'close', 'buy', 'sell', 'approve stock', 'fill', 'close fill']);
export async function main() {
  const proof = JSON.parse(readFileSync(resolve('docs/proof/mainnet-sim.json'), 'utf8')) as { generatedAt: string; totals: unknown; entries: SimGame[] };
  const rpc = process.env.CLASHY_SIM_RPC ?? 'https://mainnet.base.org';
  const gasPrice = BigInt(await rpcClient(rpc)('eth_gasPrice', []) as string);
  const url = 'https://api.coinbase.com/v2/prices/ETH-USD/spot';
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Setup required: Coinbase ETH-USD spot returned HTTP ${response.status}`);
  const ethUsd = Number((await response.json() as { data: { amount: string } }).data.amount);
  if (!Number.isFinite(ethUsd) || ethUsd <= 0) throw new Error('Setup required: Coinbase spot returned no positive ETH price');
  const pricedAt = new Date().toISOString();
  const costs = (e: SimGame) => {
    const legs = e.legs.map(flat), measured = legs.filter((l) => l.pass);
    const calls = measured.flatMap((l) => (l.gas ?? []).filter((c) => writes.has(c.call)));
    const playerCalls = calls.filter((c) => c.call !== 'fill' && c.call !== 'close fill');
    const gas = playerCalls.reduce((n, c) => n + BigInt(c.gasUsed), 0n);
    const fees = playerCalls.reduce((n, c) => n + BigInt(c.value), 0n);
    return { complete: e.pass && legs.length > 0, eth: Number(gas * gasPrice + fees) / 1e18, collateral: measured.reduce((n, l) => n + (l.usd ?? 0), 0), payout: measured.reduce((n, l) => n + (l.payout ?? 0), 0), calls };
  };
  const plan = Object.keys(ENGINE_TRADE).map((engine) => proof.entries.filter((e) => e.engine === engine).sort((a, b) => {
    const x = costs(a), y = costs(b);
    return Number(y.complete) - Number(x.complete) || (x.collateral - x.payout + x.eth * ethUsd) - (y.collateral - y.payout + y.eth * ethUsd);
  })[0]!).concat(proof.entries.filter((e) => e.kind === 'mirror'));
  const cs = plan.map(costs), complete = cs.every((c) => c.complete);
  const gasUsd = cs.reduce((n, c) => n + c.eth * ethUsd, 0), collateral = cs.reduce((n, c) => n + c.collateral, 0), loss = cs.reduce((n, c) => n + c.collateral - c.payout, 0);
  const lines = ['# Base mainnet: Nick’s player-signed run', '', `Generated ${pricedAt}; unsigned proof sampled ${proof.generatedAt}. No mainnet transaction was submitted.`, '',
    'Simulation clock: each perp uses the newest genuine signed Pyth Pro update found in Base archive history (up to 24 hours). Open/fill block times are overridden to publishTime +1/+2 s; the close uses a later genuine update when available. Follow sides compare the newest signed quote with the newest quote at least 45 seconds older and at most 15 minutes older; `follow.newest`, `follow.older` and `follow.gapSec` record both sources and the gap. `entries[].legs[].priceUpdate` records `txHash`, `block`, `publishTime` (Unix seconds) and `ageSecAtRun`; `timeOverride: true` and `stateBlock` label the override and parent. Base RPC rejects a timestamp before the latest parent (-38021), so historical overrides use archive state immediately before that price. **This is an archive-state lifecycle proof, not a latest-state proof.** Current mainnet balances, liquidity, pair settings and market hours must still be checked by the player quote.', '',
    'Nick needs his own wallet on Base (chain 8453), ETH for gas/execution fees and USDC for collateral. The eight deployed Clashy contracts and their configuration must be served by `/info`. Veranta, USDC and Uniswap already exist on Base. **Setup required: this checkout has no `deployments/mainnet.json`; the Clashy deployment is not proven here.**', '',
    'Keep `CLASHY_DESK_LIVE` unset. In the trade card use **Review the perp → Sign the perp**, then at the bell **Review the close → Sign the close**. The first signature proves wallet ownership for that specific relay request. Every on-chain transaction still needs Nick’s wallet confirmation. Base Account uses one atomic `wallet_sendCalls` approval + open batch; Privy and injected wallets confirm the approval before sending the open. The game never waits for a signature.', '',
    `Live gas **${gasPrice} wei**, ETH **$${ethUsd.toFixed(2)}**, from [Base RPC](${rpc}) and [Coinbase spot](${url}). Costs exclude the variable Base L1 data fee and wallet/paymaster overhead. Fill gas is shown separately and paid by Veranta’s operator.`, '',
    'Play in the order below, closing and recovering collateral before the next game. For each engine this selects the lowest measured roundtrip loss plus gas among complete simulations. Blocked engines have no proven cheapest route. Use Base Account for the first available crypto perp to cover one approval + open batch; Base Account cannot run on the local fork.', '',
    ...plan.map((e, i) => `${i + 1}. ${GAMES.find((g) => g.id === e.game)?.name ?? e.game} — ${e.pass ? 'simulated' : `BLOCKED: ${esc(e.reason)}`}`), '',
    `**Total coverage spend: ${complete ? `$${(gasUsd + loss).toFixed(6)} estimated` : 'BLOCKED — incomplete lifecycle/gas measurements'}.** Measured subset only: $${gasUsd.toFixed(6)} player execution gas/fees, $${loss.toFixed(6)} simulated collateral loss and $${collateral.toFixed(2)} cumulative collateral at risk. Collateral is returned at close with P&L and fees applied.`, '',
    'Sizing: each leg takes the larger of the even base share and its market minimum, within CLASHY_DESK_MAX_USD (default $25) per round. Legs exceeding that maximum are explicitly not traded. Select the $5 practice stake (the smallest displayed stake). Each row uses the engine’s sample call on markets from that game’s configured pool. Random rolls and other choices can change the route. The card simulates the actual selected legs again.', '',
    '| Game and route | Button Nick presses | Legs and collateral at risk | Gas, ETH and USD | BaseScan proof / setup reason |', '|---|---|---|---|---|'];
  for (const e of proof.entries) {
    const g = GAMES.find((x) => x.id === e.game);
    const route = g ? `/games/${g.id}` : e.game === 'mirror-duel' ? '/clash' : e.game === 'mirror-royale' ? '/onchain-royale' : '/onchain-clan';
    const start = g ? `Games → ${g.name} → ${START[g.engine]}` : e.game === 'mirror-duel' ? 'Clash → reveal your own LONG/SHORT call' : e.game === 'mirror-royale' ? 'Royale → join/start table (follow)' : 'Squad chest → execute the voted position';
    const legs = e.legs.map((original) => { const l = flat(original); return `${l.market ?? l.sym} ${l.side} ${l.lev ? `${l.lev}×` : l.venue ?? ''}; ${l.usd !== undefined ? `$${l.usd.toFixed(2)} in` : 'collateral unmeasured'}${l.collateral !== undefined ? `, $${l.collateral.toFixed(6)} net` : ''}${l.entry ? `, entry ${l.entry}` : ''}${l.follow ? `; follows the last signed move (${Math.round(l.follow.gapSec)} s)` : ''}${l.reason ? `; ${l.reason}` : ''}${original.schedule ? `; closed ${JSON.stringify(original.schedule)}` : ''}`; }).join('; ');
    const c = costs(e);
    const breakdown = c.calls.map((t) => { const eth = Number(BigInt(t.gasUsed) * gasPrice) / 1e18; return `${t.call}: ${t.gasUsed} gas / ${eth.toFixed(10)} ETH / $${(eth * ethUsd).toFixed(6)}${t.call.includes('fill') ? ' (operator)' : ''}`; }).join('<br>');
    const hashes = '`docs/proof/mainnet-run.json`: `runs[].legs[].openTx`, `fillTx`, `closeTx`, `closeFillTx`. App: `https://basescan.org/tx/<hash>`';
    lines.push(`| ${esc(g?.name ?? e.game)} [${route}](${route}) | ${esc(start)} → Review the perp → **Sign the perp**; bell → Review the close → **Sign the close** | ${esc(legs)} | ${breakdown || 'Setup required: no successful lifecycle gas measurement'}${c.calls.length ? `<br>Measured player total ${c.eth.toFixed(10)} ETH / $${(c.eth * ethUsd).toFixed(6)}` : ''}${!c.complete ? '<br>Complete total BLOCKED' : ''} | ${esc(hashes)}${e.reason ? `<br>**BLOCKED:** ${esc(e.reason)}` : ''} |`);
  }
  lines.push('', 'All four perp hashes are stored after receipt ownership, operator fill and chain position checks. Uniswap has buy/sell hashes and no operator fills. `mainnet-run.json` receives only actual player-signed chain-8453 transactions, never simulated hashes.', '', `Proof totals: \`${JSON.stringify(proof.totals)}\`.`, '');
  writeFileSync(resolve('docs/MAINNET-RUN.md'), lines.join('\n'));
  writeFileSync(resolve('docs/proof/mainnet-run-costs.json'), JSON.stringify({ pricedAt, gasPriceWei: gasPrice.toString(), ethUsd, complete, measuredCoverageGasAndFeesUsd: gasUsd, measuredCollateralLossUsdc: loss, measuredCumulativeCollateralUsdc: collateral, order: plan.map((e) => e.game), exclusions: ['Base L1 data fee', 'wallet/paymaster overhead'], sources: { rpc, spot: url } }, null, 2) + '\n');
  console.log(`Wrote docs/MAINNET-RUN.md (${proof.entries.length} rows; ${complete ? 'complete' : 'BLOCKED total'})`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
