// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ClashyClans} from "./ClashyClans.sol";
import {ClashyArena} from "./ClashyArena.sol";

/// @title ClashySquadPot
/// @notice The squad pot: hit the squad's clash goal today and the pot splits; miss it and a fifth of the pot burns.
///
/// Each squad (a ClashyClans clan) has a daily clash goal its captain sets. A member puts the entry fee into today's
/// (UTC) pot once for each Arena clash they played in the last 24 hours (a settled duel they were in). Each clash counts
/// once per player. When the day is over anyone can settle it:
///  - entries >= goal: the pot is split among the members who entered, by entries; each claims their share;
///  - entries <  goal: BURN_BPS of the pot goes to the dead address (out of circulation for good: USDC has no
///    public burn) and the rest rolls over into the squad's next pot.
/// Nothing is decided by Clashy: the goal is fixed for a day at its first entry, and settling is permissionless.
contract ClashySquadPot is ERC2771Context, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    /// The slice of a missed pot that burns.
    uint256 public constant BURN_BPS = 2_000;
    /// Where burned USDC goes.
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;
    uint64 public constant ENTRY = 1e6; // 1 USDC per clash
    uint16 public constant MAX_GOAL = 200;

    IERC20 public immutable usdc;
    ClashyClans public immutable clans;
    ClashyArena public immutable arena;

    struct Day {
        uint64 pot; // USDC: entries plus the rollover it took in
        uint64 rolledIn;
        uint16 goal; // fixed at the day's first entry
        uint16 entries;
        uint8 status; // 0 open, 1 hit, 2 missed
    }

    /// The goal each squad's captain set (default 10); a day keeps the goal it started with.
    mapping(uint32 => uint16) public goalOf;
    /// Rollover waiting for the squad's next pot.
    mapping(uint32 => uint64) public carry;
    mapping(uint32 => mapping(uint64 => Day)) internal _days;
    mapping(uint32 => mapping(uint64 => mapping(address => uint16))) public entriesOf;
    mapping(uint32 => mapping(uint64 => mapping(address => bool))) public claimed;
    /// A clash counts once per player.
    mapping(uint256 => mapping(address => bool)) public used;
    uint256 public totalBurned;

    event GoalSet(uint32 indexed clan, uint16 goal);
    event Entered(uint32 indexed clan, uint64 indexed day, address indexed player, uint256 duelId, uint16 entries, uint64 pot);
    event Settled(uint32 indexed clan, uint64 indexed day, bool hit, uint16 entries, uint16 goal, uint64 pot, uint64 burned, uint64 rolled);
    event Claimed(uint32 indexed clan, uint64 indexed day, address indexed player, uint64 amount);

    error NotMember();
    error NotCaptain();
    error BadGoal();
    error NotYourClash();
    error NotSettledClash();
    error TooOld();
    error AlreadyCounted();
    error DayNotOver();
    error AlreadySettled();
    error NothingToSettle();
    error NotHit();
    error NothingToClaim();

    constructor(address forwarder, IERC20 usdc_, ClashyClans clans_, ClashyArena arena_) ERC2771Context(forwarder) {
        usdc = usdc_;
        clans = clans_;
        arena = arena_;
    }

    function today() public view returns (uint64) {
        return uint64(block.timestamp / 1 days);
    }

    function day(uint32 clan, uint64 d) external view returns (Day memory) {
        return _days[clan][d];
    }

    function goal(uint32 clan) public view returns (uint16) {
        uint16 g = goalOf[clan];
        return g == 0 ? 10 : g;
    }

    /// @notice The captain sets the daily clash goal. It applies from the next day that gets its first entry.
    function setGoal(uint32 clan, uint16 g) external {
        if (clans.clan(clan).captain != _msgSender()) revert NotCaptain();
        if (g < 2 || g > MAX_GOAL) revert BadGoal();
        goalOf[clan] = g;
        emit GoalSet(clan, g);
    }

    /// @notice Put one entry into today's pot for a clash you played today.
    function enter(uint32 clan, uint256 duelId) external nonReentrant {
        address me = _msgSender();
        if (!clans.isMember(clan, me)) revert NotMember();
        ClashyArena.Duel memory d = arena.duel(duelId);
        if (d.creator != me && d.joiner != me) revert NotYourClash();
        if (d.status != arena.SETTLED()) revert NotSettledClash();
        if (block.timestamp > uint256(d.endTs) + 1 days) revert TooOld();
        uint64 t = today();
        if (used[duelId][me]) revert AlreadyCounted();
        used[duelId][me] = true;

        Day storage x = _days[clan][t];
        if (x.entries == 0) {
            x.goal = goal(clan);
            uint64 c = carry[clan];
            if (c > 0) {
                carry[clan] = 0;
                x.rolledIn = c;
                x.pot += c;
            }
        }
        x.entries += 1;
        x.pot += ENTRY;
        entriesOf[clan][t][me] += 1;
        usdc.safeTransferFrom(me, address(this), ENTRY);
        emit Entered(clan, t, me, duelId, x.entries, x.pot);
    }

    /// @notice Settles a finished day: a hit opens the claims, a miss burns BURN_BPS and rolls the rest over.
    function settle(uint32 clan, uint64 d) external nonReentrant {
        if (d >= today()) revert DayNotOver();
        Day storage x = _days[clan][d];
        if (x.status != 0) revert AlreadySettled();
        if (x.entries == 0) revert NothingToSettle();
        if (x.entries >= x.goal) {
            x.status = 1;
            emit Settled(clan, d, true, x.entries, x.goal, x.pot, 0, 0);
            return;
        }
        x.status = 2;
        uint64 burned = uint64(uint256(x.pot) * BURN_BPS / BPS);
        uint64 rolled = x.pot - burned;
        carry[clan] += rolled;
        totalBurned += burned;
        if (burned > 0) usdc.safeTransfer(DEAD, burned);
        emit Settled(clan, d, false, x.entries, x.goal, x.pot, burned, rolled);
    }

    /// @notice A member's share of a day that hit its goal: pot × their entries / all entries.
    function shareOf(uint32 clan, uint64 d, address who) public view returns (uint64) {
        Day storage x = _days[clan][d];
        if (x.status != 1 || x.entries == 0) return 0;
        return uint64(uint256(x.pot) * entriesOf[clan][d][who] / x.entries);
    }

    function claim(uint32 clan, uint64 d) external nonReentrant {
        address me = _msgSender();
        if (_days[clan][d].status != 1) revert NotHit();
        if (claimed[clan][d][me]) revert NothingToClaim();
        uint64 amt = shareOf(clan, d, me);
        if (amt == 0) revert NothingToClaim();
        claimed[clan][d][me] = true;
        usdc.safeTransfer(me, amt);
        emit Claimed(clan, d, me, amt);
    }
}
