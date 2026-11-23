// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {Context} from "@openzeppelin/contracts/utils/Context.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ClashyProfiles
/// @notice A player's record on Base: unique handle and avatar, Elo, rank points, wins, losses, streaks, squad, and the
/// player's own play-safe controls (daily stake limit, breaks). Every stake in every Clashy game passes `checkStake`, so
/// no app, ours included, can stake past a limit or a break the player set.
/// Players sign directly or through the ERC-2771 forwarder (the relay pays gas; players hold only USDC).
contract ClashyProfiles is ERC2771Context, Ownable2Step {
    uint256 public constant AVATARS = 20;
    uint64 public constant DEFAULT_DAILY_LIMIT = 50e6; // 50 USDC
    uint64 public constant LIMIT_RAISE_DELAY = 1 days;
    uint64 public constant MAX_BREAK = 30 days;
    int32 public constant ELO_START = 1000;
    int32 public constant ELO_K = 32;
    uint32 public constant RP_WIN = 25;
    uint32 public constant RP_LOSS = 15;

    struct Player {
        bool exists;
        int32 rating;
        uint32 rp;
        uint32 wins;
        uint32 losses;
        uint32 streak;
        uint32 bestStreak;
        uint32 clan; // 0 = none
    }

    struct Profile {
        bytes16 name;
        uint8 avatar;
        uint32 number;
        uint40 createdAt;
        uint64 dailyLimit;
        uint64 pendingLimit;
        uint40 pendingAt;
        uint32 day;
        uint64 stakedToday;
        uint40 breakUntil;
        uint32 lastActiveDay;
        uint16 dayStreak;
        uint16 bestDayStreak;
        uint16 saveBps; // share of each win the app moves to the Stash (the player's own setting)
        uint64 roundupStep; // round payments up to this step and save the change (USDC units; 0 = off)
    }

    mapping(address => Player) public players;
    mapping(address => Profile) public profiles;
    mapping(bytes16 => address) public handleOwner;
    uint32 public profileCount;
    /// Clashy game contracts allowed to record results and stakes (Arena, Clans).
    mapping(address => bool) public isGame;

    event ProfileCreated(address indexed owner, bytes16 name, uint8 avatar, uint32 number);
    event AvatarSet(address indexed owner, uint8 avatar);
    event LimitsSet(address indexed owner, uint64 dailyLimit, uint64 pendingLimit, uint40 pendingAt);
    event BreakTaken(address indexed owner, uint40 until);
    event SavingSet(address indexed owner, uint16 saveBps, uint64 roundupStep);
    event Result(address indexed a, address indexed b, uint8 winner, int32 ratingA, int32 ratingB);
    event GameSet(address indexed game, bool allowed);

    error BadHandle();
    error HandleTaken();
    error HasProfile();
    error NoProfile();
    error BadAvatar();
    error BadBreak();
    error BadSaveShare();
    error NotGame();
    error OnBreak(uint40 until);
    error DailyLimit(uint64 limit, uint64 after_);

    constructor(address forwarder, address owner_) ERC2771Context(forwarder) Ownable(owner_) {}

    modifier onlyGame() {
        if (!isGame[msg.sender]) revert NotGame();
        _;
    }

    function setGame(address game, bool allowed) external onlyOwner {
        isGame[game] = allowed;
        emit GameSet(game, allowed);
    }

    // ------------------------------------------------------------------ player's own

    /// Picks a handle (3–16 of a-z, 0-9, _) and avatar. Creates the player record (Elo 1000) too.
    function createProfile(string calldata name, uint8 avatar) external {
        address me = _msgSender();
        if (profiles[me].createdAt != 0) revert HasProfile();
        if (avatar >= AVATARS) revert BadAvatar();
        bytes16 h = _handle(name);
        if (handleOwner[h] != address(0)) revert HandleTaken();
        handleOwner[h] = me;
        uint32 today = _day(block.timestamp);
        profiles[me] = Profile({
            name: h, avatar: avatar, number: profileCount, createdAt: uint40(block.timestamp), dailyLimit: DEFAULT_DAILY_LIMIT,
            pendingLimit: 0, pendingAt: 0, day: today, stakedToday: 0, breakUntil: 0, lastActiveDay: 0, dayStreak: 0, bestDayStreak: 0,
            saveBps: 0, roundupStep: 0
        });
        profileCount++;
        _ensurePlayer(me);
        emit ProfileCreated(me, h, avatar, profiles[me].number);
    }

    function setAvatar(uint8 avatar) external {
        address me = _msgSender();
        if (profiles[me].createdAt == 0) revert NoProfile();
        if (avatar >= AVATARS) revert BadAvatar();
        profiles[me].avatar = avatar;
        emit AvatarSet(me, avatar);
    }

    /// A lower daily limit applies at once; a higher one waits a day.
    function setDailyLimit(uint64 limit) external {
        Profile storage p = _profile(_msgSender());
        if (limit <= p.dailyLimit) {
            p.dailyLimit = limit;
            p.pendingLimit = 0;
            p.pendingAt = 0;
        } else {
            p.pendingLimit = limit;
            p.pendingAt = uint40(block.timestamp + LIMIT_RAISE_DELAY);
        }
        emit LimitsSet(_msgSender(), p.dailyLimit, p.pendingLimit, p.pendingAt);
    }

    /// How the app saves for this player: a share of each win, and round-ups on payments.
    function setSaving(uint16 saveBps, uint64 roundupStep) external {
        if (saveBps > 10_000) revert BadSaveShare();
        Profile storage p = _profile(_msgSender());
        p.saveBps = saveBps;
        p.roundupStep = roundupStep;
        emit SavingSet(_msgSender(), saveBps, roundupStep);
    }

    /// Marks a day active (a save counts toward the day streak, like a stake). Games and the Stash call it.
    function markActive(address who) external onlyGame {
        Profile storage p = profiles[who];
        if (p.createdAt == 0) return;
        uint32 today = _day(block.timestamp);
        if (p.lastActiveDay != today) {
            p.dayStreak = p.lastActiveDay + 1 == today ? p.dayStreak + 1 : 1;
            if (p.dayStreak > p.bestDayStreak) p.bestDayStreak = p.dayStreak;
            p.lastActiveDay = today;
        }
    }

    /// A break from staking. It can be extended, never shortened.
    function takeBreak(uint64 secs) external {
        if (secs == 0 || secs > MAX_BREAK) revert BadBreak();
        Profile storage p = _profile(_msgSender());
        uint40 until = uint40(block.timestamp + secs);
        if (until > p.breakUntil) p.breakUntil = until;
        emit BreakTaken(_msgSender(), p.breakUntil);
    }

    // ------------------------------------------------------------------ games

    /// Every stake goes through here. Players without a profile can't stake.
    function checkStake(address who, uint64 amount) external onlyGame {
        Profile storage p = _profile(who);
        if (block.timestamp < p.breakUntil) revert OnBreak(p.breakUntil);
        if (p.pendingAt != 0 && block.timestamp >= p.pendingAt) {
            p.dailyLimit = p.pendingLimit;
            p.pendingLimit = 0;
            p.pendingAt = 0;
        }
        uint32 today = _day(block.timestamp);
        if (p.day != today) {
            p.day = today;
            p.stakedToday = 0;
        }
        uint64 after_ = p.stakedToday + amount;
        if (after_ > p.dailyLimit) revert DailyLimit(p.dailyLimit, after_);
        p.stakedToday = after_;
        if (p.lastActiveDay != today) {
            p.dayStreak = p.lastActiveDay + 1 == today ? p.dayStreak + 1 : 1;
            if (p.dayStreak > p.bestDayStreak) p.bestDayStreak = p.dayStreak;
            p.lastActiveDay = today;
        }
    }

    /// Records a 1v1 result: winner 1 = a, 2 = b, 0 = draw. Elo, rank points and streaks move like the Solana program.
    function recordDuel(address a, address b, uint8 winner) external onlyGame {
        Player storage pa = _ensurePlayer(a);
        Player storage pb = _ensurePlayer(b);
        (pa.rating, pb.rating) = elo(pa.rating, pb.rating, winner == 1 ? int32(10_000) : winner == 2 ? int32(0) : int32(5_000));
        if (winner == 1) {
            _won(pa);
            _lost(pb);
        } else if (winner == 2) {
            _won(pb);
            _lost(pa);
        }
        emit Result(a, b, winner, pa.rating, pb.rating);
    }

    /// A win or loss outside a 1v1 (a Royale): rank points and streaks only, no Elo.
    function recordSolo(address who, bool won) external onlyGame {
        Player storage p = _ensurePlayer(who);
        if (won) _won(p);
        else _lost(p);
    }

    function setClan(address who, uint32 clan) external onlyGame {
        _ensurePlayer(who).clan = clan;
    }

    function hasProfile(address who) external view returns (bool) {
        return profiles[who].createdAt != 0;
    }

    function clanOf(address who) external view returns (uint32) {
        return players[who].clan;
    }

    // ------------------------------------------------------------------ math

    /// Elo with K = 32 from a 50-point-step table (no floats), same numbers as the Solana program.
    function elo(int32 a, int32 b, int32 scoreA) public pure returns (int32, int32) {
        int32 expectedA = _expected(b - a);
        int32 num = ELO_K * (scoreA - expectedA);
        int32 delta = num >= 0 ? (num + 5_000) / 10_000 : (num - 5_000) / 10_000;
        return (a + delta, b - delta);
    }

    function _expected(int32 diff) private pure returns (int32) {
        int32[17] memory T = [int32(5000), 4285, 3599, 2974, 2403, 1924, 1510, 1172, 909, 697, 532, 404, 307, 232, 174, 131, 99];
        int32 d = diff < -800 ? int32(-800) : diff > 800 ? int32(800) : diff;
        if (d < 0) return 10_000 - _expected(-d);
        uint256 i = uint256(uint32(d / 50));
        if (i >= 16) return T[16];
        int32 f = d % 50;
        return T[i] + (T[i + 1] - T[i]) * f / 50;
    }

    function _won(Player storage p) private {
        p.wins++;
        p.rp += RP_WIN;
        p.streak++;
        if (p.streak > p.bestStreak) p.bestStreak = p.streak;
    }

    function _lost(Player storage p) private {
        p.losses++;
        p.rp = p.rp > RP_LOSS ? p.rp - RP_LOSS : 0;
        p.streak = 0;
    }

    function _ensurePlayer(address who) private returns (Player storage p) {
        p = players[who];
        if (!p.exists) {
            p.exists = true;
            p.rating = ELO_START;
        }
    }

    function _profile(address who) private view returns (Profile storage p) {
        p = profiles[who];
        if (p.createdAt == 0) revert NoProfile();
    }

    function _handle(string calldata name) private pure returns (bytes16 h) {
        bytes calldata b = bytes(name);
        if (b.length < 3 || b.length > 16) revert BadHandle();
        for (uint256 i; i < b.length; i++) {
            bytes1 c = b[i];
            if (!((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "_")) revert BadHandle();
        }
        h = bytes16(bytes(name));
    }

    function _day(uint256 t) private pure returns (uint32) {
        return uint32(t / 1 days);
    }

    function _msgSender() internal view override(Context, ERC2771Context) returns (address) {
        return ERC2771Context._msgSender();
    }

    function _msgData() internal view override(Context, ERC2771Context) returns (bytes calldata) {
        return ERC2771Context._msgData();
    }

    function _contextSuffixLength() internal view override(Context, ERC2771Context) returns (uint256) {
        return ERC2771Context._contextSuffixLength();
    }
}
