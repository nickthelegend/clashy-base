// Your share of each squad chest, read from chain: ClashyClans.members(squad, you) gives your chest shares and what you
// put in; the squad gives the chest's USDC and total shares. Shares redeem pro rata (withdrawChest), so your share is
// worth shares × chest / total shares, in USDC.
import { clanName, readMany, type Address } from './client';
import { memberships } from './events';
import { allClans } from './reads';

export type ChestStake = { clan: string; name: string; crest: number; value: number; deposit: number };

export async function readChestStakes(me: Address): Promise<ChestStake[]> {
  const [ms, clans] = await Promise.all([memberships(), allClans()]);
  const mine = clans.filter(({ id }) => ms.get(id)?.has(me.toLowerCase()));
  if (!mine.length) return [];
  const rows = await readMany(mine.map(({ id }) => ({ k: 'clans' as const, fn: 'members', args: [id, me] })));
  return mine.flatMap(({ id, c }, i) => {
    const [, deposit, shares] = rows[i] as [boolean, bigint, bigint, number];
    if (shares === 0n) return [];
    const units = c.shares === 0n ? 0n : (shares * c.chest) / c.shares;
    return [{ clan: String(id), name: clanName(c.name), crest: c.crest, value: Number(units) / 1e6, deposit: Number(deposit) / 1e6 }];
  });
}
