// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IPythPro} from "../interfaces/IPythPro.sol";

/// @notice Reads one feed's price out of a signed Pyth Pro update, after the Pyth Pro contract has checked its signature.
/// Payload layout (https://github.com/pyth-network/pyth-crosschain, lazer/contracts/evm/src/PythLazerLib.sol):
/// magic u32 | timestamp u64 (microseconds) | channel u8 | feed count u8 | per feed: id u32 | property count u8 | properties.
/// Prices are returned with 6 decimals (PRICE_SCALE), like the Solana program.
library PythProPrice {
    uint32 internal constant PAYLOAD_MAGIC = 2479346549;

    error BadPayload();
    error FeedMissing(uint32 feedId);
    error NoPrice(uint32 feedId);

    struct Quote {
        uint64 price; // 6 decimals
        uint64 ts; // seconds
        uint64 tsMicros;
    }

    function read(IPythPro pyth, bytes calldata update, uint32 feedId) internal returns (Quote memory q) {
        (bytes memory p,) = pyth.verifyUpdate{value: pyth.verification_fee()}(update);
        return parse(p, feedId);
    }

    function parse(bytes memory p, uint32 feedId) internal pure returns (Quote memory q) {
        if (p.length < 14 || _u(p, 0, 4) != PAYLOAD_MAGIC) revert BadPayload();
        q.tsMicros = uint64(_u(p, 4, 8));
        q.ts = q.tsMicros / 1_000_000;
        if (p[12] == 0) revert BadPayload(); // channel Invalid
        uint256 feeds = uint8(p[13]);
        uint256 pos = 14;
        for (uint256 f; f < feeds; f++) {
            uint32 id = uint32(_u(p, pos, 4));
            uint256 props = uint8(p[pos + 4]);
            pos += 5;
            int64 price;
            int16 expo;
            bool hasExpo;
            for (uint256 k; k < props; k++) {
                uint8 prop = uint8(p[pos]);
                pos += 1;
                if (prop == 0) {
                    price = int64(uint64(_u(p, pos, 8)));
                    pos += 8;
                } else if (prop == 4) {
                    expo = int16(uint16(_u(p, pos, 2)));
                    hasExpo = true;
                    pos += 2;
                } else if (prop == 1 || prop == 2 || prop == 5 || prop == 10 || prop == 11) {
                    pos += 8;
                } else if (prop == 3 || prop == 9) {
                    pos += 2;
                } else if (prop == 6 || prop == 7 || prop == 8 || prop == 12) {
                    pos += p[pos] != 0 ? 9 : 1;
                } else {
                    revert BadPayload();
                }
                if (pos > p.length) revert BadPayload();
            }
            if (id == feedId) {
                if (price <= 0 || !hasExpo) revert NoPrice(feedId);
                q.price = _scale(uint64(price), expo);
                if (q.price == 0) revert NoPrice(feedId);
                return q;
            }
        }
        revert FeedMissing(feedId);
    }

    function _scale(uint64 price, int16 expo) private pure returns (uint64) {
        int256 shift = int256(expo) + 6;
        if (shift >= 0) return uint64(uint256(price) * 10 ** uint256(shift));
        return uint64(uint256(price) / 10 ** uint256(-shift));
    }

    /// big-endian unsigned read of `n` bytes at `at`
    function _u(bytes memory p, uint256 at, uint256 n) private pure returns (uint256 v) {
        if (at + n > p.length) revert BadPayload();
        assembly {
            v := shr(sub(256, mul(n, 8)), mload(add(add(p, 32), at)))
        }
    }
}
