import assert from 'node:assert/strict';
import { encodeAbiParameters, keccak256, parseEventLogs, toHex, type Address } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { arenaAbi, clansAbi, profilesAbi, royaleAbi } from '../src/abi.gen.ts';
import { act } from './chain-actions.ts';

/** Prepare a real on-chain game; only the genuine signed-price clock is controlled by this test. */
export async function prepareMirror(o: { engine: string; pub: any; relay: string; info: any; json: <T>(path: string, body?: unknown) => Promise<T>; until: (label: string, f: () => Promise<unknown>, ms?: number) => Promise<void>; warp: (time: number) => Promise<void>; openTime: number; closeTime: number; update: `0x${string}` }) {
  const { pub, relay, info, json, until } = o;
  assert.equal(await pub.getChainId(), 31337, 'mirror wallets sign only on chain 31337');
  const players = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
  const tag = Date.now().toString(36);
  for (const [i, p] of players.entries()) {
    await json('/faucet', { owner: p.address });
    await act(pub, relay, info, p, info.profiles, profilesAbi, 'createProfile', [`m${tag}${i}`, i]);
  }
  const send = (i: number, to: Address, abi: any, fn: string, args: unknown[], opts = {}) => act(pub, relay, info, players[i]!, to, abi, fn, args, opts);
  const event = async (hash: `0x${string}`, abi: any, name: string) => (parseEventLogs({ abi, logs: (await pub.getTransactionReceipt({ hash })).logs, eventName: name }) as any[])[0]!.args;
  const length = o.closeTime - o.openTime - 1;
  if (o.engine === 'mirror-duel') {
    assert.ok(length >= 30 && length <= 600);
    // A coin clash lets both players explicitly choose ETH; no altered coin roll is needed.
    const made = await send(0, info.arena, arenaAbi, 'openDuel', [1, 5_000_000n, 2, length, 900n, 1], { usdc: 5_000_000n });
    const { id } = await event(made.hash, arenaAbi, 'DuelOpened');
    await send(1, info.arena, arenaAbi, 'joinDuel', [id], { usdc: 5_000_000n });
    const salts = [keccak256(toHex(`${tag}a`)), keccak256(toHex(`${tag}b`))];
    for (const [i, player] of players.entries()) {
      const commitment = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint8' }, { type: 'uint16' }, { type: 'bytes32' }], [info.arena, 31337n, id, player.address, 1, i + 1, 1, salts[i]!]));
      await send(i, info.arena, arenaAbi, 'commitPick', [id, commitment]);
    }
    for (const [i] of players.entries()) await send(i, info.arena, arenaAbi, 'revealPick', [id, 1, i + 1, 1, salts[i]]);
    await o.warp(o.openTime);
    await until('on-chain duel start from the signed ETH update', async () => (await pub.readContract({ address: info.arena, abi: arenaAbi, functionName: 'duel', args: [id] })).status === 3);
    return `duel-31337-${id}`;
  }
  if (o.engine === 'mirror-royale') {
    assert.ok(length >= 5 && length <= 600);
    const made = await send(0, info.royale, royaleAbi, 'createTour', [2_000_000n, 2, 2, 1, 1, length], { usdc: 2_000_000n });
    const { id } = await event(made.hash, royaleAbi, 'TourCreated');
    await send(0, info.royale, royaleAbi, 'requestTourCoin', [id], { value: BigInt(info.rollFee) });
    await send(1, info.royale, royaleAbi, 'joinTour', [id], { usdc: 2_000_000n });
    await until('on-chain Royale start', async () => (await pub.readContract({ address: info.royale, abi: royaleAbi, functionName: 'tour', args: [id] })).status === 3);
    for (const [i] of players.entries()) await send(i, info.royale, royaleAbi, 'callRound', [id, i + 1]);
    return `royale-31337-${id}`;
  }
  assert.equal(o.engine, 'mirror-squad'); assert.ok(length >= 60);
  const squads: number[] = [];
  for (const [i] of players.entries()) {
    const made = await send(i, info.clans, clansAbi, 'createClan', [`w${tag}${i}`, i]);
    const { clan } = await event(made.hash, clansAbi, 'ClanCreated'); squads.push(clan);
    await send(i, info.clans, clansAbi, 'depositChest', [clan, 20_000_000n], { usdc: 20_000_000n });
  }
  const declared = await send(0, info.clans, clansAbi, 'declareWar', [squads[0], squads[1], 5_000_000n, BigInt(length)]);
  const { war } = await event(declared.hash, clansAbi, 'WarDeclared');
  await send(1, info.clans, clansAbi, 'acceptWar', [war]);
  await send(0, info.clans, clansAbi, 'propose', [squads[0], 1, 1, 5, 5000, 30n]);
  await send(0, info.clans, clansAbi, 'vote', [squads[0], 0, true]);
  await send(0, info.clans, clansAbi, 'executeProposal', [squads[0], 0, o.update]);
  return `squad-31337-${squads[0]}-0`;
}
