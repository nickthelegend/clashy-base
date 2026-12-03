// A submitted order is not a filled position; a closed run can consist entirely of refused legs.
type Leg = { setup?: string; venue?: string; openTx?: string; fillTx?: string; closeTx?: string; closeFillTx?: string; error?: string };
type Run = { legs: Leg[]; status?: Record<string, string> };
export function tradeProgress(run?: Run) {
  const confirmed = (hash?: string) => !!hash && (!run?.status || run.status[hash] === 'success');
  const opened = run?.legs.filter((l) => !l.setup && confirmed(l.openTx) && (l.venue === 'uniswap' || confirmed(l.fillTx))) ?? [];
  const closed = opened.filter((l) => confirmed(l.closeTx) && (l.venue === 'uniswap' || confirmed(l.closeFillTx)));
  return { opened: opened.length, closed: closed.length, submitted: !!run?.legs.some((l) => l.openTx), settled: opened.length > 0 && closed.length === opened.length };
}
export function tradeHeading(k: string, run?: Run) {
  const p = tradeProgress(run);
  if (k === 'opening') return 'Placing the trade…';
  if (k === 'ready') return !run?.legs.length || run.legs.every((l) => !!l.setup) ? 'No trade on Base' : p.submitted ? 'Waiting for the Base fill' : 'Your trade to sign';
  if (k === 'none') return 'No trade on Base';
  if (!p.opened) return p.submitted ? 'No confirmed trade on Base' : 'No trade on Base';
  if (p.settled) return 'Trade settled on Base';
  if (k === 'closing') return 'Closing the trade…';
  if (k === 'closed') return 'Trade did not close';
  if (k === 'failed') return 'Trade still open on Base';
  return 'Trade open on Base';
}
