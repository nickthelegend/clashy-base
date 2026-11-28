// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ForkBase} from "./Fork.t.sol";
import {ClashyArena} from "../src/ClashyArena.sol";
import {ClashySquadPot} from "../src/ClashySquadPot.sol";

/// The squad pot on the Base fork: real USDC, real clashes settled on real signed Pyth prices.
contract SquadPotForkTest is ForkBase {
    ClashySquadPot pot;
    uint32 squad;
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;

    function setUp() public override {
        super.setUp();
        pot = new ClashySquadPot(address(forwarder), USDC, clans, arena);
        address[3] memory ws = [alice.addr, bob.addr, carol.addr];
        for (uint256 i; i < 3; i++) {
            vm.prank(ws[i]);
            USDC.approve(address(pot), type(uint256).max);
        }
        vm.prank(alice.addr);
        squad = clans.createClan("pot_squad", 2);
        vm.prank(bob.addr);
        clans.joinClan(squad);
        vm.prank(alice.addr);
        pot.setGoal(squad, 3);
    }

    /// A real knockout clash between alice and bob, settled at the bell on signed prices.
    function _clash(uint64 offset) internal returns (uint256 id) {
        uint32 len = 40;
        (id,) = _liveKnockout(1, 2, 2, 3, len, at(t0() + offset));
        ClashyArena.Duel memory d = arena.duel(id);
        if (d.status != arena.SETTLED()) {
            uint64 bell = uint64(d.startTs) + len;
            vm.warp(bell + arena.CLAIM_SECS());
            bytes memory u = upd(at(bell));
            arena.settleDuel(id, [u, u]);
        }
        assertEq(arena.duel(id).status, arena.SETTLED(), "the clash settled");
    }

    function _enter(address who, uint256 id) internal {
        vm.prank(who);
        pot.enter(squad, id);
    }

    function _nextDay() internal {
        vm.warp((uint256(pot.today()) + 1) * 1 days + 60);
    }

    function test_hit_potSplitsByEntries() public {
        uint256 d1 = _clash(5);
        uint256 d2 = _clash(70);
        uint64 day = pot.today();
        _enter(alice.addr, d1);
        _enter(bob.addr, d1);
        _enter(alice.addr, d2);
        ClashySquadPot.Day memory x = pot.day(squad, day);
        assertEq(x.entries, 3);
        assertEq(x.goal, 3);
        assertEq(x.pot, 3e6);
        assertEq(USDC.balanceOf(address(pot)), 3e6, "the pot holds the entry fees");

        _nextDay();
        pot.settle(squad, day);
        assertEq(pot.day(squad, day).status, 1, "hit");
        assertEq(pot.shareOf(squad, day, alice.addr), 2e6);
        assertEq(pot.shareOf(squad, day, bob.addr), 1e6);
        uint256 a0 = USDC.balanceOf(alice.addr);
        uint256 b0 = USDC.balanceOf(bob.addr);
        vm.prank(alice.addr);
        pot.claim(squad, day);
        vm.prank(bob.addr);
        pot.claim(squad, day);
        assertEq(USDC.balanceOf(alice.addr) - a0, 2e6);
        assertEq(USDC.balanceOf(bob.addr) - b0, 1e6);
        assertEq(USDC.balanceOf(address(pot)), 0);
        assertEq(pot.totalBurned(), 0, "nothing burns on a hit");
    }

    function test_miss_burnsAFifth_restRollsIntoNextPotWhichPaysOut() public {
        uint256 d1 = _clash(5);
        uint256 d2 = _clash(70);
        uint256 d3 = _clash(140);
        uint64 day = pot.today();
        _enter(alice.addr, d1);
        _enter(bob.addr, d1);
        assertEq(pot.day(squad, day).pot, 2e6);

        // the next day: 2 of 3 entries is a miss
        _nextDay();
        uint256 dead0 = USDC.balanceOf(DEAD);
        pot.settle(squad, day);
        ClashySquadPot.Day memory x = pot.day(squad, day);
        assertEq(x.status, 2, "missed");
        uint64 burned = uint64(2e6 * pot.BURN_BPS() / pot.BPS());
        assertEq(burned, 400_000, "a fifth of 2 USDC");
        assertEq(USDC.balanceOf(DEAD) - dead0, burned, "burned to the dead address");
        assertEq(pot.totalBurned(), burned);
        assertEq(pot.carry(squad), 2e6 - burned, "the rest rolls over");
        assertEq(USDC.balanceOf(address(pot)), 2e6 - burned);
        vm.prank(alice.addr);
        vm.expectRevert(ClashySquadPot.NotHit.selector);
        pot.claim(squad, day);

        // clashes from the last 24 h still count today; the first entry takes in the rollover
        uint64 day2 = pot.today();
        _enter(alice.addr, d2);
        x = pot.day(squad, day2);
        assertEq(x.rolledIn, 1_600_000);
        assertEq(x.pot, 1_600_000 + 1e6);
        assertEq(pot.carry(squad), 0);
        _enter(bob.addr, d2);
        _enter(alice.addr, d3);
        assertEq(pot.day(squad, day2).pot, 4_600_000);

        _nextDay();
        pot.settle(squad, day2);
        assertEq(pot.day(squad, day2).status, 1, "hit on day two");
        uint256 a0 = USDC.balanceOf(alice.addr);
        uint256 b0 = USDC.balanceOf(bob.addr);
        vm.prank(alice.addr);
        pot.claim(squad, day2);
        vm.prank(bob.addr);
        pot.claim(squad, day2);
        assertEq(USDC.balanceOf(alice.addr) - a0, uint256(4_600_000) * 2 / 3);
        assertEq(USDC.balanceOf(bob.addr) - b0, uint256(4_600_000) / 3);
        assertLe(USDC.balanceOf(address(pot)), 1, "at most rounding dust is left");
    }

    function test_miss_twiceInARow_burnsEachTime() public {
        uint256 d1 = _clash(5);
        uint256 d2 = _clash(70);
        uint64 day = pot.today();
        _enter(alice.addr, d1); // 1 of 3
        _nextDay();
        pot.settle(squad, day);
        assertEq(pot.carry(squad), 800_000);
        uint64 day2 = pot.today();
        _enter(bob.addr, d2); // 1 of 3 again, with the 0.8 rolled in
        _nextDay();
        pot.settle(squad, day2);
        assertEq(pot.totalBurned(), 200_000 + 360_000, "a fifth of 1.0, then a fifth of 1.8");
        assertEq(pot.carry(squad), 1_440_000);
        assertEq(USDC.balanceOf(address(pot)), 1_440_000);
    }

    function test_attacks_refused() public {
        uint256 d1 = _clash(5);
        // carol isn't in the squad
        vm.prank(carol.addr);
        vm.expectRevert(ClashySquadPot.NotMember.selector);
        pot.enter(squad, d1);
        // carol joins, but she didn't play this clash
        vm.prank(carol.addr);
        clans.joinClan(squad);
        vm.prank(carol.addr);
        vm.expectRevert(ClashySquadPot.NotYourClash.selector);
        pot.enter(squad, d1);
        // a clash counts once per player
        _enter(alice.addr, d1);
        vm.prank(alice.addr);
        vm.expectRevert(ClashySquadPot.AlreadyCounted.selector);
        pot.enter(squad, d1);
        // a clash that hasn't settled doesn't count
        (uint256 live,) = _liveKnockout(1, 2, 2, 3, 40, at(t0() + 100));
        vm.prank(alice.addr);
        vm.expectRevert(ClashySquadPot.NotSettledClash.selector);
        pot.enter(squad, live);
        // today can't be settled yet, and only the captain sets the goal, within bounds
        uint64 day = pot.today();
        vm.expectRevert(ClashySquadPot.DayNotOver.selector);
        pot.settle(squad, day);
        vm.prank(bob.addr);
        vm.expectRevert(ClashySquadPot.NotCaptain.selector);
        pot.setGoal(squad, 2);
        vm.prank(alice.addr);
        vm.expectRevert(ClashySquadPot.BadGoal.selector);
        pot.setGoal(squad, 1);
        // a clash older than 24 h doesn't count
        vm.warp(uint256(arena.duel(d1).endTs) + 1 days + 1);
        vm.prank(bob.addr);
        vm.expectRevert(ClashySquadPot.TooOld.selector);
        pot.enter(squad, d1);
        // settle once; an empty day has nothing to settle; claims only on a hit, once
        pot.settle(squad, day);
        vm.expectRevert(ClashySquadPot.AlreadySettled.selector);
        pot.settle(squad, day);
        vm.expectRevert(ClashySquadPot.NothingToSettle.selector);
        pot.settle(squad, day - 5);
        vm.prank(alice.addr);
        vm.expectRevert(ClashySquadPot.NotHit.selector);
        pot.claim(squad, day);
    }

    function test_goalIsFixedForTheDayAtFirstEntry() public {
        uint256 d1 = _clash(5);
        uint64 day = pot.today();
        _enter(alice.addr, d1);
        vm.prank(alice.addr);
        pot.setGoal(squad, 2); // too late for today
        _enter(bob.addr, d1);
        assertEq(pot.day(squad, day).goal, 3);
        _nextDay();
        pot.settle(squad, day);
        assertEq(pot.day(squad, day).status, 2, "2 of the day's goal of 3 is a miss");
        assertEq(pot.goal(squad), 2, "the new goal applies from the next pot");
    }

    function test_hitClaimOnceOnly() public {
        uint256 d1 = _clash(5);
        uint256 d2 = _clash(70);
        uint64 day = pot.today();
        _enter(alice.addr, d1);
        _enter(bob.addr, d1);
        _enter(bob.addr, d2);
        _nextDay();
        pot.settle(squad, day);
        vm.prank(bob.addr);
        pot.claim(squad, day);
        vm.prank(bob.addr);
        vm.expectRevert(ClashySquadPot.NothingToClaim.selector);
        pot.claim(squad, day);
        vm.prank(carol.addr);
        vm.expectRevert(ClashySquadPot.NothingToClaim.selector);
        pot.claim(squad, day);
    }
}
