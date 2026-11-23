// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Test.sol";
import {ForkBase} from "./Fork.t.sol";
import {ClashyRoyale} from "../src/ClashyRoyale.sol";
import {ClashyClans} from "../src/ClashyClans.sol";
import {ClashySocial} from "../src/ClashySocial.sol";
import {ClashyProfiles} from "../src/ClashyProfiles.sol";

contract RoyaleForkTest is ForkBase {
    uint64 constant ENTRY = 5e6;

    function _lobby() internal returns (uint256 id) {
        vm.prank(alice.addr);
        id = royale.createTour(ENTRY, 4, 0x02, 2, 3, 10); // ETH, 2 lives, 3 rounds of 10 s
        vm.prank(bob.addr);
        royale.joinTour(id);
        vm.prank(carol.addr);
        royale.joinTour(id);
        vm.recordLogs();
        uint256 fee_ = fee();
        vm.prank(alice.addr);
        royale.requestTourCoin{value: fee_}(id);
        (uint64 seq, bytes32 ur) = lastRequest(vm.getRecordedLogs());
        reveal(seq, ur);
        assertEq(royale.tour(id).coin, 1, "the only coin in the pool");
    }

    function test_royale_fullGameOnRealPrices() public {
        uint256 id = _lobby();
        uint256 s = at(t0() + 5);
        vm.warp(tsOf(s));
        royale.startTour(id, upd(s));
        ClashyRoyale.Tour memory t = royale.tour(id);
        assertEq(t.roundPrice, priceOf(s, ETH));
        uint64 start = t.roundPrice;
        // round 1: alice up, bob down, carol doesn't call
        vm.prank(alice.addr);
        royale.callRound(id, 1);
        vm.prank(bob.addr);
        royale.callRound(id, 2);
        uint64 bell = uint64(t.roundStartedAt) + 10;
        uint256 b = at(bell);
        vm.warp(tsOf(b));
        royale.resolveRound(id, upd(b));
        t = royale.tour(id);
        uint64 end = priceOf(b, ETH);
        assertEq(t.lives[2], 1, "no call loses a life");
        assertEq(t.lives[0], end >= start ? 2 : 1);
        assertEq(t.lives[1], end <= start ? 2 : 1);
        // play out the rest with nobody calling: everyone loses a life per round until one round wipes all
        while (t.status == royale.LIVE()) {
            bell = uint64(t.roundStartedAt) + 10;
            b = at(bell);
            vm.warp(tsOf(b));
            royale.resolveRound(id, upd(b));
            t = royale.tour(id);
        }
        assertEq(t.status, royale.FINISHED());
        uint256 pot = 3 * ENTRY;
        uint256 rake = pot * 300 / 10_000;
        uint256 tr0 = USDC.balanceOf(treasury);
        royale.settleTour(id);
        assertEq(USDC.balanceOf(address(royale)), 0, "pot fully paid");
        assertGe(USDC.balanceOf(treasury) - tr0, rake);
        vm.expectRevert(ClashyRoyale.WrongStatus.selector);
        royale.settleTour(id);
    }

    function test_royale_attack_callAfterBellRefused() public {
        uint256 id = _lobby();
        uint256 s = at(t0() + 5);
        vm.warp(tsOf(s));
        royale.startTour(id, upd(s));
        ClashyRoyale.Tour memory t = royale.tour(id);
        vm.warp(uint256(t.roundStartedAt) + 10);
        vm.prank(alice.addr);
        vm.expectRevert(ClashyRoyale.RoundOver.selector);
        royale.callRound(id, 1);
        // an end price stamped before the bell is refused
        vm.expectRevert();
        royale.resolveRound(id, upd(s));
        // a stranger can't call
        vm.warp(uint256(t.roundStartedAt) + 1);
        vm.prank(dave.addr);
        vm.expectRevert(ClashyRoyale.NotPlayer.selector);
        royale.callRound(id, 1);
    }

    function test_royale_attack_lobbyNeverStarts_refunds() public {
        vm.prank(alice.addr);
        uint256 id = royale.createTour(ENTRY, 4, 0x02, 2, 3, 10);
        vm.prank(bob.addr);
        royale.joinTour(id);
        vm.prank(bob.addr);
        vm.expectRevert(ClashyRoyale.NotExpired.selector);
        royale.cancelTour(id);
        uint256 fee_ = fee();
        vm.prank(bob.addr);
        vm.expectRevert(ClashyRoyale.Unauthorized.selector);
        royale.requestTourCoin{value: fee_}(id);
        vm.warp(block.timestamp + royale.TOUR_LOBBY_SECS() + 1);
        uint256 b0 = USDC.balanceOf(bob.addr);
        vm.prank(dave.addr);
        royale.cancelTour(id);
        assertEq(USDC.balanceOf(bob.addr) - b0, ENTRY);
        assertEq(USDC.balanceOf(address(royale)), 0);
    }

    function test_royale_attack_roundNobodyPrices_voids() public {
        uint256 id = _lobby();
        uint256 s = at(t0() + 5);
        vm.warp(tsOf(s));
        royale.startTour(id, upd(s));
        ClashyRoyale.Tour memory t = royale.tour(id);
        vm.expectRevert(ClashyRoyale.NotExpired.selector);
        royale.settleTour(id);
        vm.warp(uint256(t.roundStartedAt) + 10 + royale.VOID_SECS() + 1);
        royale.settleTour(id);
        assertEq(USDC.balanceOf(address(royale)), 0);
    }
}

contract ClansForkTest is ForkBase {
    function _squads() internal returns (uint32 a, uint32 b) {
        vm.prank(alice.addr);
        a = clans.createClan("degen_dojo", 3);
        vm.prank(bob.addr);
        clans.joinClan(a);
        vm.prank(carol.addr);
        b = clans.createClan("laser_eyes", 7);
        vm.prank(alice.addr);
        clans.depositChest(a, 100e6);
        vm.prank(bob.addr);
        clans.depositChest(a, 50e6);
        vm.prank(carol.addr);
        clans.depositChest(b, 100e6);
    }

    function test_squad_chestVoteTradeAndWar() public {
        (uint32 a, uint32 b) = _squads();
        assertEq(profiles.clanOf(bob.addr), a);
        // war: alice (most of A's shares) stakes 40 USDC of A's chest, carol accepts for B
        vm.prank(alice.addr);
        uint256 w = clans.declareWar(a, b, 40e6, 60);
        vm.prank(carol.addr);
        clans.acceptWar(w);
        // A votes a 50% chest ETH long at 5x; it passes on a majority of shares
        vm.prank(bob.addr);
        uint32 pid = clans.propose(a, 1, 1, 5, 5_000, 30);
        vm.prank(alice.addr);
        clans.vote(a, pid, true);
        vm.prank(bob.addr);
        vm.expectRevert(ClashyClans.WarLocked.selector); // chests are locked while a war is on
        clans.withdrawChest(a, 1);
        uint256 s = at(t0() + 5);
        vm.warp(tsOf(s));
        clans.executeProposal(a, pid, upd(s));
        ClashyClans.Position memory p = clans.position(a, 0);
        assertEq(p.entryPrice, priceOf(s, ETH));
        assertEq(p.notional, uint64((150e6 - 40e6) * 5_000 / 10_000));
        // nobody but the captain closes before the war ends
        uint256 c = at(t0() + 40);
        vm.warp(tsOf(c));
        vm.prank(bob.addr);
        vm.expectRevert(ClashyClans.NotCaptain.selector);
        clans.closePosition(a, 0, upd(c));
        vm.prank(alice.addr);
        clans.closePosition(a, 0, upd(c));
        p = clans.position(a, 0);
        int64 bps = arena.pnlBps(p.entryPrice, priceOf(c, ETH), 1, 5);
        assertEq(p.pnl, int64(int256(uint256(p.notional)) * bps / 10_000));
        vm.expectRevert(ClashyClans.WarNotOver.selector);
        clans.settleWar(w);
        vm.warp(block.timestamp + 61);
        clans.settleWar(w);
        ClashyClans.War memory war = clans.war(w);
        ClashyClans.Clan memory ca = clans.clan(a);
        ClashyClans.Clan memory cb = clans.clan(b);
        if (p.pnl > 0) {
            assertEq(war.winner, 1);
            assertEq(ca.chest, 150e6 - 40e6 + 80e6 - 80e6 * 300 / 10_000);
            assertEq(cb.chest, 60e6);
        } else if (p.pnl < 0) {
            assertEq(war.winner, 2);
            assertEq(cb.chest, 60e6 + 80e6 - 80e6 * 300 / 10_000);
        } else {
            assertEq(war.winner, 3);
        }
        assertEq(USDC.balanceOf(address(clans)), clans.escrowed(), "solvent");
        assertEq(uint256(ca.chest) + cb.chest, clans.escrowed(), "every chest USDC accounted for");
        // after the war, members can withdraw their share of the chest
        vm.prank(bob.addr);
        clans.withdrawChest(a, 50e6);
    }

    function test_squad_attack_staleTradePriceRefused() public {
        (uint32 a,) = _squads();
        vm.prank(alice.addr);
        uint32 pid = clans.propose(a, 1, 1, 5, 5_000, 30);
        vm.prank(alice.addr);
        clans.vote(a, pid, true);
        vm.prank(alice.addr);
        vm.expectRevert(ClashyClans.AlreadyVoted.selector); // one vote per member
        clans.vote(a, pid, false);
        uint256 late = at(t0() + 60);
        vm.warp(tsOf(late));
        bytes memory old = upd(0);
        vm.expectRevert(abi.encodeWithSelector(ClashyClans.StalePrice.selector, tsOf(0), tsOf(late) - arena.priceLag(), tsOf(late)));
        clans.executeProposal(a, pid, old); // a minute-old price
        clans.executeProposal(a, pid, upd(late)); // a fresh one works
        vm.prank(bob.addr);
        vm.expectRevert(ClashyClans.WrongStatus.selector);
        clans.vote(a, pid, true);
    }

    function test_squad_attack_warNeedsCaptainMajority() public {
        (uint32 a, uint32 b) = _squads();
        vm.prank(bob.addr);
        vm.expectRevert(ClashyClans.NotCaptain.selector);
        clans.declareWar(a, b, 10e6, 60);
        vm.prank(alice.addr);
        vm.expectRevert(ClashyClans.ChestTooLow.selector);
        clans.declareWar(a, b, 100e6, 60); // more than half the chest
    }
}

contract SocialForkTest is ForkBase {
    function test_social_postsLikesAndSquadChat() public {
        vm.recordLogs();
        vm.prank(alice.addr);
        uint64 seq = social.post(1, "NVDA long into the close", 2, 3, type(uint64).max);
        vm.prank(bob.addr);
        social.post(1, "fade", 0, 0, seq);
        vm.prank(bob.addr);
        social.like(1, seq);
        vm.prank(bob.addr);
        vm.expectRevert(ClashySocial.AlreadyLiked.selector);
        social.like(1, seq);
        assertEq(social.likes(1, seq), 1);
        vm.prank(alice.addr);
        uint32 a = clans.createClan("degen_dojo", 3);
        vm.prank(alice.addr);
        social.message(a, 0, "war at 9", 0, 0);
        vm.prank(bob.addr);
        vm.expectRevert(ClashySocial.NotMember.selector);
        social.message(a, 0, "let me in", 0, 0);
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(ClashySocial.NoProfile.selector);
        social.post(1, "gm", 0, 0, type(uint64).max);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertGt(logs.length, 3);
    }

    function test_profile_handlesUnique() public {
        address x = makeAddr("x");
        vm.prank(x);
        vm.expectRevert(ClashyProfiles.HandleTaken.selector);
        profiles.createProfile("p_0", 1);
        vm.prank(x);
        vm.expectRevert(ClashyProfiles.BadHandle.selector);
        profiles.createProfile("Bad Name", 1);
    }
}
