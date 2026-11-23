#!/usr/bin/env python3
"""Builds test/fixtures/pyth-pro-base.json from a tape made by pyth-pro-tape.py.

The tape is every signed Pyth Pro update that other apps posted in Base mainnet transactions over a block range. Each
entry keeps its transaction hash, so anyone can check it on basescan.org. The tests fork Base one block before the
tape and feed these updates to the real Pyth Pro verifier, which checks their signatures.

  python3 script/pyth-pro-tape.py 1800 <end block> tape.json   # read 1800 blocks (6 min at 200 ms blocks)
  python3 script/make-fixture.py tape.json
"""
import json, sys
tape = json.load(open(sys.argv[1]))
need = {1, 2, 3188}
keep, last = [], -1
for u in sorted(tape, key=lambda u: (u['ts'], u['block'])):
    ids = {f['id'] for f in u['feeds'] if f['price']}
    if u['ch'] != 3 or not need <= ids:
        continue
    if u['ts'] // 500_000 == last:  # at most one update per half second
        continue
    last = u['ts'] // 500_000
    px = {f['id']: f['price'] * 10 ** (6 + f['expo']) if 6 + f['expo'] >= 0 else f['price'] // 10 ** (-6 - f['expo']) for f in u['feeds'] if f['price']}
    keep.append({'ts': u['ts'], 'block': u['block'], 'tx': u['tx'], 'update': u['update'], 'px': px})
out = {
    'source': 'Signed Pyth Pro updates found in Base mainnet transactions (channel fixed_rate@200ms); verified on chain by 0xACeA761c27A909d4D3895128EBe6370FDE2dF481',
    'forkBlock': min(u['block'] for u in keep) - 1,
    'count': len(keep),
    'ts': [u['ts'] for u in keep],
    # 6-decimal prices of BTC (1), ETH (2) and NVDA (3188) per update, for the tests' own bookkeeping; the contracts
    # always parse the signed bytes themselves
    'btc': [u['px'][1] for u in keep],
    'eth': [u['px'][2] for u in keep],
    'nvda': [u['px'][3188] for u in keep],
    'updates': [{k: v for k, v in u.items() if k != 'px'} for u in keep],
}
json.dump(out, open('test/fixtures/pyth-pro-base.json', 'w'), indent=0)
print(out['forkBlock'], out['count'], (keep[-1]['ts'] - keep[0]['ts']) / 1e6, 's')
