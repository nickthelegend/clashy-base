// Check the deployment's chain, so a build aimed at a fork cannot enable spending on Base.
const fundedMoves = new Set([
  'arena.openDuel', 'arena.joinDuel', 'royale.createTour', 'royale.joinTour', 'royale.requestTourCoin',
  'clans.depositChest', 'clans.executeProposal', 'clans.declareWar', 'clans.acceptWar',
  'squadPot.enter', 'stash.save', 'stash.invest', 'usdc.transfer',
]);

export function checkPlayAccess(chainId: number, enabled: boolean, contract: string, move: string) {
  if (chainId === 8453 && !enabled && fundedMoves.has(`${contract}.${move}`)) {
    throw new Error('Real-money play is closed on Base. Practice games are available.');
  }
}

export type Region = { country: string | null; blocked: boolean; mode: string };

// A Base Account submits directly. Require a fresh, affirmative decision from the strict relay
// before opening the wallet prompt, including for direct USDC transfers.
export function checkBaseAccountRegion(region: Region) {
  if (region?.mode !== 'strict' || !region.country || !/^[A-Z]{2}$/.test(region.country) || region.country === 'XX') {
    throw new Error("Clashy can't confirm your region, so this Base Account move is unavailable.");
  }
  if (region.blocked !== false) throw new Error("Clashy's USDC games aren't available in your region.");
}
