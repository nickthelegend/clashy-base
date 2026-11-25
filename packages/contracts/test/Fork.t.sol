// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC2771Forwarder} from "@openzeppelin/contracts/metatx/ERC2771Forwarder.sol";
import {IPythPro} from "../src/interfaces/IPythPro.sol";
import {IEntropy} from "../src/interfaces/IEntropy.sol";
import {PythProPrice} from "../src/lib/PythProPrice.sol";
import {ClashyProfiles} from "../src/ClashyProfiles.sol";
import {ClashyArena} from "../src/ClashyArena.sol";
import {ClashyRoyale} from "../src/ClashyRoyale.sol";
import {ClashyClans} from "../src/ClashyClans.sol";
import {ClashySocial} from "../src/ClashySocial.sol";
import {ClashyStash, ISwapRouter02} from "../src/ClashyStash.sol";

/// The parts of the deployed Entropy contract the tests drive as a provider.
interface IEntropyProvider {
    function register(uint128 feeInWei, bytes32 commitment, bytes calldata commitmentMetadata, uint64 chainLength, bytes calldata uri) external;
    function revealWithCallback(address provider, uint64 sequenceNumber, bytes32 userRandomNumber, bytes32 providerRevelation) external;
}

/// Base mainnet fork with nothing mocked:
///  - USDC is Circle's FiatToken at 0x8335…2913, funded from a real holder (Aave's aBasUSDC reserve);
///  - prices are real signed Pyth Pro updates that other apps posted on Base mainnet (test/fixtures/pyth-pro-base.json,
///    each with its transaction hash), checked by the real Pyth Pro verifier 0xACeA…F481;
///  - randomness goes through the real Pyth Entropy contract 0x6E7D…81bb. Pyth's own keeper (Fortuna) does not watch a
///    fork, so the test registers its own provider with a hash chain, the way any Entropy provider registers, and reveals.
abstract contract ForkBase is Test {
    IERC20 constant USDC = IERC20(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    IPythPro constant PYTH = IPythPro(0xACeA761c27A909d4D3895128EBe6370FDE2dF481);
    IEntropy constant ENTROPY = IEntropy(0x6E7D74FA7d5c90FEF9F0512987605a6d546181Bb);
    address constant USDC_HOLDER = 0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB;

    uint32 constant BTC = 1;
    uint32 constant ETH = 2;
    uint32 constant NVDA = 3188;

    ERC2771Forwarder forwarder;
    ClashyProfiles profiles;
    ClashyArena arena;
    ClashyRoyale royale;
    ClashyClans clans;
    ClashySocial social;
    ClashyStash stash;
    ISwapRouter02 constant ROUTER = ISwapRouter02(0x2626664c2603336E57B271c5C0b26F421741e481);
    address constant NVDAC = 0xb20000000000000000000078ee7ce2fE4908108C;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address keeper = makeAddr("keeper");
    address provider = makeAddr("entropy-provider");
    Vm.Wallet alice;
    Vm.Wallet bob;
    Vm.Wallet carol;
    Vm.Wallet dave;

    bytes32[] chain; // provider hash chain, chain[i + 1] = keccak(chain[i])
    uint64 chainBase; // provider sequence number of the commitment

    string tape;
    uint256 tapeLen;
    uint256[] tss; // tape timestamps, microseconds
    mapping(uint32 => uint256[]) tapePx; // 6-decimal prices per feed, from the fixture

    function setUp() public virtual {
        tape = vm.readFile("test/fixtures/pyth-pro-base.json");
        tapeLen = vm.parseJsonUint(tape, ".count");
        tss = vm.parseJsonUintArray(tape, ".ts");
        tapePx[BTC] = vm.parseJsonUintArray(tape, ".btc");
        tapePx[ETH] = vm.parseJsonUintArray(tape, ".eth");
        tapePx[NVDA] = vm.parseJsonUintArray(tape, ".nvda");
        vm.createSelectFork(vm.envOr("BASE_RPC_URL", string("https://mainnet.base.org")), vm.parseJsonUint(tape, ".forkBlock"));

        alice = vm.createWallet("alice");
        bob = vm.createWallet("bob");
        carol = vm.createWallet("carol");
        dave = vm.createWallet("dave");

        forwarder = new ERC2771Forwarder("ClashyForwarder");
        profiles = new ClashyProfiles(address(forwarder), owner);
        arena = new ClashyArena(address(forwarder), owner, USDC, PYTH, ENTROPY, profiles, treasury, 300, provider);
        royale = new ClashyRoyale(address(forwarder), USDC, PYTH, ENTROPY, profiles, arena);
        clans = new ClashyClans(address(forwarder), USDC, PYTH, profiles, arena);
        social = new ClashySocial(address(forwarder), profiles, clans);
        stash = new ClashyStash(address(forwarder), USDC, ROUTER, profiles, owner);
        vm.prank(owner);
        stash.list(NVDAC, 3000);
        vm.startPrank(owner);
        profiles.setGame(address(stash), true);
        profiles.setGame(address(arena), true);
        profiles.setGame(address(royale), true);
        profiles.setGame(address(clans), true);
        arena.setCoin(0, BTC, "BTC");
        arena.setCoin(1, ETH, "ETH");
        arena.setCoin(2, 271, "VVV");
        arena.setCoin(3, NVDA, "NVDA");
        arena.setCoin(4, 3191, "AAPL");
        arena.setCoin(5, 3192, "AMZN");
        arena.setCoin(6, 3194, "GOOGL");
        arena.setCoin(7, 3262, "META");
        vm.stopPrank();
        vm.deal(address(arena), 1 ether);
        vm.deal(address(royale), 1 ether);
        vm.deal(address(clans), 1 ether);
        vm.deal(keeper, 10 ether);

        // our own Entropy provider on the fork: a 256-long hash chain
        chain.push(keccak256("clashy fork provider seed"));
        for (uint256 i = 1; i < 256; i++) chain.push(keccak256(abi.encodePacked(chain[i - 1])));
        vm.prank(provider);
        IEntropyProvider(address(ENTROPY)).register(0, chain[255], "", 256, "");
        chainBase = _providerSeq() - 1;

        Vm.Wallet[4] memory ws = [alice, bob, carol, dave];
        for (uint256 i; i < 4; i++) {
            vm.prank(USDC_HOLDER);
            USDC.transfer(ws[i].addr, 500e6);
            vm.startPrank(ws[i].addr);
            USDC.approve(address(arena), type(uint256).max);
            USDC.approve(address(royale), type(uint256).max);
            USDC.approve(address(clans), type(uint256).max);
            USDC.approve(address(stash), type(uint256).max);
            profiles.createProfile(string.concat("p_", vm.toString(i)), uint8(i));
            vm.stopPrank();
            if (ws[i].addr != carol.addr) vm.deal(ws[i].addr, 1 ether); // carol stays gasless
        }
    }

    // ------------------------------------------------------------------ tape (real signed Pyth Pro updates)

    function upd(uint256 i) internal view returns (bytes memory) {
        return vm.parseJsonBytes(tape, string.concat(".updates[", vm.toString(i), "].update"));
    }

    function tsMicros(uint256 i) internal view returns (uint64) {
        return uint64(tss[i]);
    }

    function tsOf(uint256 i) internal view returns (uint64) {
        return tsMicros(i) / 1_000_000;
    }

    /// The first tape second (just after the fork block).
    function t0() internal view returns (uint64) {
        return tsOf(0);
    }

    /// First tape index stamped at or after `t` seconds.
    function at(uint64 t) internal view returns (uint256) {
        for (uint256 i; i < tapeLen; i++) if (tsOf(i) >= t) return i;
        revert("tape too short");
    }

    /// The fixture's price; `parsedPriceOf` parses the signed bytes instead, and the bell test checks they agree.
    function priceOf(uint256 i, uint32 feed) internal view returns (uint64) {
        if (tapePx[feed].length > 0) return uint64(tapePx[feed][i]);
        return parsedPriceOf(i, feed);
    }

    function parsedPriceOf(uint256 i, uint32 feed) internal view returns (uint64) {
        bytes memory u = upd(i);
        bytes memory p = new bytes(u.length - 71);
        for (uint256 k; k < p.length; k++) p[k] = u[k + 71];
        return PythProPrice.parse(p, feed).price;
    }

    // ------------------------------------------------------------------ entropy

    function _providerSeq() internal view returns (uint64) {
        (bool ok, bytes memory r) = address(ENTROPY).staticcall(abi.encodeWithSignature("getProviderInfoV2(address)", provider));
        require(ok, "provider info");
        // ProviderInfo: feeInWei, accruedFeesInWei, originalCommitment, originalCommitmentSequenceNumber, commitmentMetadata,
        // uri, endSequenceNumber, sequenceNumber, ...; read sequenceNumber (8th head word after the tuple offset)
        uint256 seq;
        assembly {
            seq := mload(add(r, add(32, mul(32, 8))))
        }
        return uint64(seq);
    }

    /// Reveals our provider's number for `seq`, with the user's contribution taken from the Entropy Requested log.
    function reveal(uint64 seq, bytes32 userRandom) internal {
        bytes32 rev = chain[255 - (seq - chainBase)];
        vm.prank(keeper);
        IEntropyProvider(address(ENTROPY)).revealWithCallback(provider, seq, userRandom, rev);
    }

    /// The (seq, userRandom) of the last Entropy request in the recorded logs.
    function lastRequest(Vm.Log[] memory logs) internal pure returns (uint64 seq, bytes32 userRandom) {
        bytes32 topic = keccak256("Requested(address,address,uint64,bytes32,uint32,bytes)");
        for (uint256 i = logs.length; i > 0; i--) {
            Vm.Log memory l = logs[i - 1];
            if (l.topics.length == 4 && l.topics[0] == topic) {
                seq = uint64(uint256(l.topics[3]));
                (userRandom,,) = abi.decode(l.data, (bytes32, uint32, bytes));
                return (seq, userRandom);
            }
        }
        revert("no Entropy request");
    }

    function fee() internal view returns (uint256) {
        return arena.rollFee();
    }
}

contract DuelForkTest is ForkBase {
    uint256 constant STAKE = 10e6;

    /// Opens and joins a Knockout duel, reveals the roll, seals and reveals both picks at `armTs`.
    function _liveKnockout(uint8 sideA, uint16 levA, uint8 sideB, uint16 levB, uint32 len, uint256 startIdx) internal returns (uint256 id, uint8 c) {
        vm.prank(alice.addr);
        id = arena.openDuel(0, uint64(STAKE), 0x8A, len, 600, 0); // ETH, NVDA, META pool
        vm.recordLogs();
        uint256 fee_ = fee();
        vm.prank(bob.addr);
        arena.joinDuel{value: fee_}(id);
        (uint64 seq, bytes32 ur) = lastRequest(vm.getRecordedLogs());
        reveal(seq, ur);
        ClashyArena.Duel memory d = arena.duel(id);
        assertEq(d.status, arena.ROLLED(), "rolled");
        c = d.coin[0];
        _pick(id, alice.addr, c, sideA, levA, "a");
        _pick(id, bob.addr, c, sideB, levB, "b");
        vm.warp(tsOf(startIdx) - 1);
        _reveal(id, alice.addr, c, sideA, levA, "a");
        _reveal(id, bob.addr, c, sideB, levB, "b");
        bytes memory u = upd(startIdx);
        arena.startDuel(id, [u, u]);
    }

    function _pick(uint256 id, address who, uint8 c, uint8 side, uint16 lev, bytes memory salt) internal {
        bytes32 h = arena.pickHash(id, who, c, side, lev, keccak256(salt));
        vm.prank(who);
        arena.commitPick(id, h);
    }

    function _reveal(uint256 id, address who, uint8 c, uint8 side, uint16 lev, bytes memory salt) internal {
        vm.prank(who);
        arena.revealPick(id, c, side, lev, keccak256(salt));
    }

    function test_knockoutDuel_bellSettlesOnRealPrices() public {
        uint256 s = at(t0() + 5);
        uint32 len = 40;
        (uint256 id, uint8 c) = _liveKnockout(1, 2, 2, 3, len, s);
        uint32 feed = arena.coin(c).feedId;
        ClashyArena.Duel memory d = arena.duel(id);
        assertEq(d.entryPrice[0], priceOf(s, feed), "entry from the signed update");
        assertEq(priceOf(s, feed), parsedPriceOf(s, feed), "fixture price = parsed signed bytes");
        uint64 bell = uint64(d.startTs) + len;
        uint256 b = at(bell);
        vm.warp(bell + arena.CLAIM_SECS());
        uint256 a0 = USDC.balanceOf(alice.addr);
        uint256 b0 = USDC.balanceOf(bob.addr);
        uint256 t0 = USDC.balanceOf(treasury);
        bytes memory u = upd(b);
        arena.settleDuel(id, [u, u]);
        d = arena.duel(id);
        assertEq(d.status, arena.SETTLED());
        uint64 exitP = priceOf(b, feed);
        assertEq(d.exitPrice[0], exitP);
        assertEq(d.pnlBps[0], arena.pnlBps(d.entryPrice[0], exitP, 1, 2));
        assertEq(d.pnlBps[1], arena.pnlBps(d.entryPrice[1], exitP, 2, 3));
        // the winner is decided at 1e-12 precision, not on rounded basis points
        int256 pa = arena.score(d.entryPrice[0], exitP, 1, 2);
        int256 pb = arena.score(d.entryPrice[1], exitP, 2, 3);
        uint256 pot = 2 * STAKE;
        uint256 rake = pot * 300 / 10_000;
        if (pa > pb) {
            assertEq(d.winner, 1);
            assertEq(USDC.balanceOf(alice.addr) - a0, pot - rake);
            assertEq(USDC.balanceOf(treasury) - t0, rake);
        } else if (pb > pa) {
            assertEq(d.winner, 2);
            assertEq(USDC.balanceOf(bob.addr) - b0, pot - rake);
            assertEq(USDC.balanceOf(treasury) - t0, rake);
        } else {
            assertEq(d.winner, 0);
            assertEq(USDC.balanceOf(alice.addr) - a0, STAKE);
            assertEq(USDC.balanceOf(bob.addr) - b0, STAKE);
        }
        assertEq(arena.escrowed(), 0);
        assertEq(USDC.balanceOf(address(arena)), 0);
        (, int32 ra,,,,,,) = profiles.players(alice.addr);
        assertTrue(d.winner == 0 ? ra == 1000 : ra != 1000, "Elo moved");
    }

    /// Finds a tape point where `side` at `lev` from entry index s is knocked out.
    function _koPoint(uint256 s, uint32 feed, uint8 side, uint16 lev, uint64 until) internal view returns (uint256) {
        uint64 entry = priceOf(s, feed);
        for (uint256 i = s; i < tapeLen && tsOf(i) <= until; i++) {
            if (arena.pnlBps(entry, priceOf(i, feed), side, lev) <= -10_000) return i;
        }
        return type(uint256).max;
    }

    function test_knockout_firstKnockedOutLoses() public {
        uint256 s = at(t0() + 5);
        uint32 len = 120;
        // both sides at 1000x: whichever way the coin moves 0.1% first, that side is out
        (uint256 id, uint8 c) = _liveKnockout(1, 1000, 2, 1000, len, s);
        uint32 feed = arena.coin(c).feedId;
        ClashyArena.Duel memory d = arena.duel(id);
        uint64 bell = uint64(d.startTs) + len;
        uint256 koA = _koPoint(s, feed, 1, 1000, bell);
        uint256 koB = _koPoint(s, feed, 2, 1000, bell);
        require(koA != type(uint256).max || koB != type(uint256).max, "no 0.1% move on the tape inside this duel");
        bool aFirst = koA <= koB;
        uint256 first = aFirst ? koA : koB;
        uint8 who = aFirst ? 0 : 1;
        // a claim for the player who wasn't knocked out at that point is refused
        vm.warp(tsOf(first) + 1);
        vm.expectRevert(ClashyArena.NotKnockedOut.selector);
        arena.claimKnockout(id, 1 - who, upd(first));
        arena.claimKnockout(id, who, upd(first));
        // settling inside the claim window is too early
        vm.expectRevert(ClashyArena.TooEarly.selector);
        bytes memory none;
        arena.settleDuel(id, [none, none]);
        vm.warp(tsOf(first) + arena.CLAIM_SECS() + 1);
        uint256 winnerBal = USDC.balanceOf(aFirst ? bob.addr : alice.addr);
        arena.settleDuel(id, [none, none]);
        d = arena.duel(id);
        assertEq(d.ko, who + 1);
        assertEq(d.winner, aFirst ? 2 : 1);
        assertEq(USDC.balanceOf(aFirst ? bob.addr : alice.addr) - winnerBal, 2 * STAKE - 2 * STAKE * 300 / 10_000);
    }

    // ------------------------------------------------------------------ attacks

    function test_attack_stalePriceRefused() public {
        uint256 s = at(t0() + 25);
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 40, 600, 0); // Coin clash: ETH or NVDA
        vm.prank(bob.addr);
        arena.joinDuel(id);
        _pick(id, alice.addr, 1, 1, 5, "a");
        _pick(id, bob.addr, 3, 2, 5, "b");
        vm.warp(tsOf(s));
        _reveal(id, alice.addr, 1, 1, 5, "a");
        _reveal(id, bob.addr, 3, 2, 5, "b");
        // an update stamped before both picks were revealed (the keeper already knew it) is refused
        bytes memory old = upd(0);
        vm.expectRevert(abi.encodeWithSelector(ClashyArena.StalePrice.selector, tsOf(0), tsOf(s), tsOf(s) + arena.priceLag()));
        arena.startDuel(id, [old, old]);
        // one stamped too late is refused too
        uint256 late = at(tsOf(s) + arena.priceLag() + 1);
        bytes memory lu = upd(late);
        vm.warp(tsOf(late));
        vm.expectRevert();
        arena.startDuel(id, [lu, lu]);
        // a forged update (one signature byte flipped) is refused by the Pyth Pro verifier
        bytes memory forged = upd(s);
        forged[10] = bytes1(uint8(forged[10]) ^ 0xff);
        vm.expectRevert();
        arena.startDuel(id, [forged, forged]);
    }

    function test_coinClash_eachPicksOwnCoin() public {
        uint256 s = at(t0() + 5);
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 0);
        vm.prank(bob.addr);
        arena.joinDuel(id);
        _pick(id, alice.addr, 1, 1, 10, "a"); // ETH long
        _pick(id, bob.addr, 3, 1, 10, "b"); // NVDA long
        vm.warp(tsOf(s) - 1);
        _reveal(id, alice.addr, 1, 1, 10, "a");
        _reveal(id, bob.addr, 3, 1, 10, "b");
        bytes memory u = upd(s);
        arena.startDuel(id, [u, u]);
        ClashyArena.Duel memory d = arena.duel(id);
        assertEq(d.entryPrice[0], priceOf(s, ETH));
        assertEq(d.entryPrice[1], priceOf(s, NVDA));
        uint64 bell = uint64(d.startTs) + 30;
        uint256 b = at(bell);
        vm.warp(bell + arena.CLAIM_SECS());
        bytes memory ub = upd(b);
        arena.settleDuel(id, [ub, ub]);
        d = arena.duel(id);
        assertEq(d.pnlBps[0], arena.pnlBps(priceOf(s, ETH), priceOf(b, ETH), 1, 10));
        assertEq(d.pnlBps[1], arena.pnlBps(priceOf(s, NVDA), priceOf(b, NVDA), 1, 10));
    }

    function test_attack_replayedMoveRefused() public {
        // a pick signed once through the forwarder can't be sent again
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 0);
        vm.prank(bob.addr);
        arena.joinDuel(id);
        bytes32 h = arena.pickHash(id, alice.addr, 1, 1, 5, keccak256("a"));
        ERC2771Forwarder.ForwardRequestData memory r = _signed(alice, address(arena), abi.encodeCall(ClashyArena.commitPick, (id, h)));
        vm.prank(keeper);
        forwarder.execute(r);
        assertEq(arena.duel(id).picksCommitted, 1);
        vm.prank(keeper);
        vm.expectRevert();
        forwarder.execute(r);
        // and a player can't seal twice directly either
        vm.prank(alice.addr);
        vm.expectRevert(ClashyArena.AlreadyDone.selector);
        arena.commitPick(id, h);
        // a reveal that doesn't match the sealed hash is refused
        _pick(id, bob.addr, 3, 2, 5, "b");
        vm.prank(alice.addr);
        vm.expectRevert(ClashyArena.RevealMismatch.selector);
        arena.revealPick(id, 1, 2, 5, keccak256("a")); // flipped side
    }

    function test_attack_settleTwiceRefused() public {
        uint256 s = at(t0() + 5);
        (uint256 id,) = _liveKnockout(1, 2, 2, 2, 30, s);
        ClashyArena.Duel memory d = arena.duel(id);
        uint64 bell = uint64(d.startTs) + 30;
        uint256 b = at(bell);
        vm.warp(bell + arena.CLAIM_SECS());
        bytes memory u = upd(b);
        arena.settleDuel(id, [u, u]);
        vm.expectRevert(ClashyArena.WrongStatus.selector);
        arena.settleDuel(id, [u, u]);
        vm.expectRevert(ClashyArena.WrongStatus.selector);
        arena.abortDuel(id);
        vm.expectRevert(ClashyArena.WrongStatus.selector);
        arena.cancelDuel(id);
    }

    function test_attack_griefNeverStarts_refunds() public {
        // bob joins and then never seals a pick: after the setup window anyone refunds both, no rake
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 0);
        vm.prank(bob.addr);
        arena.joinDuel(id);
        _pick(id, alice.addr, 1, 1, 5, "a");
        vm.expectRevert(ClashyArena.NotExpired.selector);
        arena.abortDuel(id);
        vm.warp(block.timestamp + arena.SETUP_SECS() + 1);
        uint256 a0 = USDC.balanceOf(alice.addr);
        uint256 b0 = USDC.balanceOf(bob.addr);
        vm.prank(dave.addr);
        arena.abortDuel(id);
        assertEq(USDC.balanceOf(alice.addr) - a0, STAKE);
        assertEq(USDC.balanceOf(bob.addr) - b0, STAKE);
        assertEq(arena.duel(id).status, arena.CANCELLED());
    }

    function test_attack_griefRevealWithheld_forfeits() public {
        // both seal, only alice reveals: after the reveal window alice takes the pot minus rake
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 0);
        vm.prank(bob.addr);
        arena.joinDuel(id);
        _pick(id, alice.addr, 1, 1, 5, "a");
        _pick(id, bob.addr, 3, 2, 5, "b");
        _reveal(id, alice.addr, 1, 1, 5, "a");
        vm.warp(block.timestamp + arena.SETUP_SECS() + 1);
        vm.expectRevert(ClashyArena.NotExpired.selector); // the reveal window is still open
        arena.abortDuel(id);
        vm.warp(block.timestamp + arena.REVEAL_SECS());
        uint256 a0 = USDC.balanceOf(alice.addr);
        arena.abortDuel(id);
        assertEq(USDC.balanceOf(alice.addr) - a0, 2 * STAKE - 2 * STAKE * 300 / 10_000);
        assertEq(arena.duel(id).winner, 1);
    }

    function test_attack_rollNeverAnswered_refunds() public {
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(0, uint64(STAKE), 0x0A, 30, 600, 0);
        uint256 fee_ = fee();
        vm.prank(bob.addr);
        arena.joinDuel{value: fee_}(id);
        vm.warp(block.timestamp + arena.SETUP_SECS() + 1);
        uint256 b0 = USDC.balanceOf(bob.addr);
        arena.abortDuel(id);
        assertEq(USDC.balanceOf(bob.addr) - b0, STAKE);
    }

    function test_attack_liveDuelNobodyPrices_voids() public {
        uint256 s = at(t0() + 5);
        (uint256 id,) = _liveKnockout(1, 2, 2, 2, 30, s);
        ClashyArena.Duel memory d = arena.duel(id);
        vm.warp(uint256(d.startTs) + 30 + arena.VOID_SECS());
        vm.expectRevert(ClashyArena.NotExpired.selector);
        arena.abortDuel(id);
        vm.warp(block.timestamp + 1);
        arena.abortDuel(id);
        assertEq(arena.duel(id).status, arena.CANCELLED());
        assertEq(USDC.balanceOf(address(arena)), 0);
    }

    function test_attack_openChallengeExpires_refundNoRake() public {
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(0, uint64(STAKE), 0x0A, 30, 60, 0);
        vm.prank(dave.addr);
        vm.expectRevert(ClashyArena.NotExpired.selector);
        arena.cancelDuel(id);
        vm.warp(block.timestamp + 61);
        uint256 fee_ = fee();
        vm.prank(bob.addr);
        vm.expectRevert(ClashyArena.Expired.selector);
        arena.joinDuel{value: fee_}(id);
        uint256 a0 = USDC.balanceOf(alice.addr);
        vm.prank(dave.addr);
        arena.cancelDuel(id);
        assertEq(USDC.balanceOf(alice.addr) - a0, STAKE);
    }

    function test_perpsDuel_fixedLeverageEnforced() public {
        // a perps clash opened at 25x: both must pick 25x, so the board shows the real risk before anyone joins
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 25);
        assertEq(arena.duel(id).duelLev, 25);
        vm.prank(bob.addr);
        arena.joinDuel(id);
        _pick(id, alice.addr, 1, 1, 25, "a");
        _pick(id, bob.addr, 1, 2, 50, "b"); // seals 50x
        _reveal(id, alice.addr, 1, 1, 25, "a");
        vm.prank(bob.addr);
        vm.expectRevert(ClashyArena.BadLeverage.selector);
        arena.revealPick(id, 1, 2, 50, keccak256("b"));
    }

    function test_tinyMoveStillHasAWinner() public {
        // a 1x long vs a 1x short on a move of well under one basis point: basis points round both to 0, the score doesn't
        uint64 e = 59_242_004_033;
        uint64 x = 59_237_934_204; // BTC -0.0069% (a real 60 s move from the fork run)
        assertEq(arena.pnlBps(e, x, 1, 1), 0);
        assertEq(arena.pnlBps(e, x, 2, 1), 0);
        assertLt(arena.score(e, x, 1, 1), 0);
        assertGt(arena.score(e, x, 2, 1), 0);
    }

    function test_attack_cannotJoinOwnDuel() public {
        vm.prank(alice.addr);
        uint256 id = arena.openDuel(1, uint64(STAKE), 0x0A, 30, 600, 0);
        vm.prank(alice.addr);
        vm.expectRevert(ClashyArena.SelfJoin.selector);
        arena.joinDuel(id);
    }

    function test_attack_fakeEntropyCallbackRefused() public {
        vm.prank(dave.addr);
        vm.expectRevert("only Entropy");
        arena._entropyCallback(1, provider, bytes32(uint256(1)));
    }

    function test_dailyLimitAndBreakEnforcedOnChain() public {
        vm.prank(alice.addr);
        profiles.setDailyLimit(15e6);
        vm.prank(alice.addr);
        arena.openDuel(1, 10e6, 0x0A, 30, 600, 0);
        vm.prank(alice.addr);
        vm.expectRevert(abi.encodeWithSelector(ClashyProfiles.DailyLimit.selector, uint64(15e6), uint64(20e6)));
        arena.openDuel(1, 10e6, 0x0A, 30, 600, 0);
        vm.prank(bob.addr);
        profiles.takeBreak(1 days);
        vm.prank(bob.addr);
        vm.expectRevert();
        arena.openDuel(1, 10e6, 0x0A, 30, 600, 0);
    }

    function test_gasless_openThroughForwarderWithPermit() public {
        // carol holds USDC and no ETH: she signs a USDC permit and the open; the keeper pays the gas
        address c = carol.addr;
        vm.prank(c);
        USDC.approve(address(arena), 0);
        assertEq(c.balance, 0);
        uint256 deadline = block.timestamp + 600;
        bytes32 permitHash = keccak256(abi.encode(
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
            c, address(arena), 20e6, _nonces(c), deadline
        ));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(carol.privateKey, keccak256(abi.encodePacked("\x19\x01", _usdcDomain(), permitHash)));
        vm.startPrank(keeper);
        (bool ok,) = address(USDC).call(abi.encodeWithSignature("permit(address,address,uint256,uint256,uint8,bytes32,bytes32)", c, address(arena), 20e6, deadline, v, r, s));
        assertTrue(ok, "permit");
        ERC2771Forwarder.ForwardRequestData memory req = _signed(carol, address(arena), abi.encodeCall(ClashyArena.openDuel, (1, 20e6, 0x0A, 30, 600, 0)));
        forwarder.execute(req);
        vm.stopPrank();
        assertEq(arena.duel(0).creator, c);
        assertEq(arena.escrowed(), 20e6);
    }

    function _nonces(address o) internal view returns (uint256) {
        (, bytes memory r) = address(USDC).staticcall(abi.encodeWithSignature("nonces(address)", o));
        return abi.decode(r, (uint256));
    }

    function _usdcDomain() internal view returns (bytes32) {
        (, bytes memory r) = address(USDC).staticcall(abi.encodeWithSignature("DOMAIN_SEPARATOR()"));
        return abi.decode(r, (bytes32));
    }

    function _signed(Vm.Wallet memory w, address to, bytes memory data) internal view returns (ERC2771Forwarder.ForwardRequestData memory r) {
        r.from = w.addr;
        r.to = to;
        r.value = 0;
        r.gas = 500_000;
        r.deadline = uint48(block.timestamp + 600);
        r.data = data;
        bytes32 structHash = keccak256(abi.encode(
            keccak256("ForwardRequest(address from,address to,uint256 value,uint256 gas,uint256 nonce,uint48 deadline,bytes data)"),
            r.from, r.to, r.value, r.gas, forwarder.nonces(w.addr), r.deadline, keccak256(r.data)
        ));
        (, string memory name, string memory version, uint256 chainId, address verifying,,) = forwarder.eip712Domain();
        bytes32 domain = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256(bytes(name)), keccak256(bytes(version)), chainId, verifying
        ));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(w.privateKey, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        r.signature = abi.encodePacked(rr, s, v);
    }
}
