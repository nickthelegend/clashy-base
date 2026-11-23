// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPythPro} from "./interfaces/IPythPro.sol";
import {PythProPrice} from "./lib/PythProPrice.sol";
import {ClashyProfiles} from "./ClashyProfiles.sol";
import {ClashyArena} from "./ClashyArena.sol";

/// @title ClashyClans
/// @notice Squads on Base. Each squad has a USDC chest that members pay into for shares. Members propose chest trades
/// (coin, long/short, leverage, share of the chest), vote with their shares, and a passed proposal opens a paper
/// position priced by a signed Pyth Pro update; closing it books its P&L to the squad's score (the chest's USDC never
/// leaves the contract for a trade). A squad war (the clan skirmish) stakes part of two chests: when it ends, the squad
/// whose score grew more, as a share of its chest at the start, takes both stakes minus the rake.
contract ClashyClans is ERC2771Context, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using PythProPrice for IPythPro;

    uint256 public constant BPS = 10_000;
    uint256 public constant NAME_LEN = 24;
    uint16 public constant MAX_CLAN_LEV = 20;
    uint64 public constant MIN_VOTE_SECS = 30;
    uint64 public constant MAX_VOTE_SECS = 7 days;
    uint64 public constant EXECUTE_GRACE = 1 hours;
    uint64 public constant MIN_WAR_SECS = 60;
    uint64 public constant MAX_WAR_SECS = 14 days;
    uint64 public constant MIN_STAKE = 1e6;

    uint8 public constant P_OPEN = 0;
    uint8 public constant P_EXECUTED = 1;
    uint8 public constant P_REJECTED = 2;
    uint8 public constant W_PROPOSED = 0;
    uint8 public constant W_LIVE = 1;
    uint8 public constant W_SETTLED = 2;
    uint8 public constant W_CANCELLED = 3;

    IERC20 public immutable usdc;
    IPythPro public immutable pyth;
    ClashyProfiles public immutable profiles;
    /// Coins, rake, treasury and the price window come from the Arena so both games share one config.
    ClashyArena public immutable arena;

    struct Clan {
        bytes24 name;
        address captain;
        uint8 crest;
        uint32 members;
        uint64 chest; // USDC
        uint64 shares;
        int64 scorePnl; // USDC, summed P&L of closed positions
        uint32 proposals;
        uint32 positionsOpen;
        uint32 openVotes;
        uint32 wins;
        uint32 losses;
        uint32 war; // war id + 1, 0 = none
    }

    struct Member {
        bool active;
        uint64 deposit;
        uint64 shares;
        uint40 joinedAt;
    }

    struct Proposal {
        address proposer;
        uint8 coin;
        uint8 side;
        uint16 lev;
        uint16 sizeBps;
        uint8 status;
        uint40 deadline;
        uint64 yes;
        uint64 no;
    }

    struct Position {
        uint32 proposal;
        uint8 coin;
        uint8 side;
        uint16 lev;
        bool open;
        uint64 notional;
        uint64 entryPrice;
        uint64 exitPrice;
        uint40 openedAt;
        uint40 closedAt;
        int64 pnl;
    }

    struct War {
        uint32 clanA;
        uint32 clanB;
        uint64 stake;
        uint8 status;
        uint8 winner; // 1 A, 2 B, 3 draw
        uint40 createdAt;
        uint40 endTs;
        uint64 duration;
        int64 baseA;
        int64 baseB;
        uint64 chestA;
        uint64 chestB;
        int64[2] returnBps;
    }

    Clan[] internal _clans; // index 0 unused so clan ids start at 1
    mapping(bytes24 => uint32) public clanByName;
    mapping(uint32 => mapping(address => Member)) public members;
    mapping(uint32 => Proposal[]) internal _proposals;
    mapping(uint32 => mapping(uint32 => mapping(address => uint8))) public voted; // 0 none, 1 yes, 2 no
    mapping(uint32 => Position[]) internal _positions;
    War[] internal _wars;
    uint256 public escrowed;

    event ClanCreated(uint32 indexed clan, bytes24 name, address indexed captain, uint8 crest);
    event ClanJoined(uint32 indexed clan, address indexed wallet);
    event ClanLeft(uint32 indexed clan, address indexed wallet);
    event ChestDeposit(uint32 indexed clan, address indexed wallet, uint64 amount, uint64 shares);
    event ChestWithdraw(uint32 indexed clan, address indexed wallet, uint64 shares, uint64 amount);
    event Proposed(uint32 indexed clan, uint32 indexed id, address indexed proposer, uint8 coin, uint8 side, uint16 lev, uint16 sizeBps, uint40 deadline);
    event Voted(uint32 indexed clan, uint32 indexed id, address indexed voter, bool yes, uint64 weight);
    event ProposalExecuted(uint32 indexed clan, uint32 indexed id, uint32 position, uint64 notional, uint64 price);
    event ProposalRejected(uint32 indexed clan, uint32 indexed id);
    event PositionClosed(uint32 indexed clan, uint32 indexed position, uint64 price, int64 pnl);
    event WarDeclared(uint256 indexed war, uint32 indexed clanA, uint32 indexed clanB, uint64 stake, uint64 duration);
    event WarAccepted(uint256 indexed war, uint40 endTs);
    event WarCancelled(uint256 indexed war);
    event WarSettled(uint256 indexed war, uint8 winner, int64 returnA, int64 returnB, uint64 paid, uint64 rake);

    error BadName();
    error NameTaken();
    error NoClan();
    error AlreadyMember();
    error NotMember();
    error NotCaptain();
    error NeedsMajority();
    error ChestTooLow();
    error NoShares();
    error WarLocked();
    error VoteOpen();
    error BadSide();
    error BadLeverage();
    error BadSize();
    error BadVoteWindow();
    error WrongStatus();
    error VotingClosed();
    error VotingOpen();
    error NotPassed();
    error AlreadyVoted();
    error PositionsOpen();
    error BadWar();
    error WarNotOver();
    error NotExpired();
    error StalePrice(uint64 ts, uint64 from, uint64 to);
    error BadCoin();

    constructor(address forwarder, IERC20 usdc_, IPythPro pyth_, ClashyProfiles profiles_, ClashyArena arena_) ERC2771Context(forwarder) {
        usdc = usdc_;
        pyth = pyth_;
        profiles = profiles_;
        arena = arena_;
        _clans.push(); // id 0 = no clan
    }

    receive() external payable {}

    // ------------------------------------------------------------------ views
    function clanCount() external view returns (uint256) {
        return _clans.length - 1;
    }

    function clan(uint32 id) external view returns (Clan memory) {
        return _clans[id];
    }

    function proposalCount(uint32 c) external view returns (uint256) {
        return _proposals[c].length;
    }

    function proposal(uint32 c, uint32 id) external view returns (Proposal memory) {
        return _proposals[c][id];
    }

    function positionCount(uint32 c) external view returns (uint256) {
        return _positions[c].length;
    }

    function position(uint32 c, uint32 id) external view returns (Position memory) {
        return _positions[c][id];
    }

    function warCount() external view returns (uint256) {
        return _wars.length;
    }

    function war(uint256 id) external view returns (War memory) {
        return _wars[id];
    }

    // ------------------------------------------------------------------ squads

    function createClan(string calldata name, uint8 crest) external returns (uint32 id) {
        bytes calldata b = bytes(name);
        if (b.length == 0 || b.length > NAME_LEN) revert BadName();
        bytes24 n = bytes24(bytes(name));
        if (clanByName[n] != 0) revert NameTaken();
        address me = _msgSender();
        id = uint32(_clans.length);
        Clan storage c = _clans.push();
        c.name = n;
        c.captain = me;
        c.crest = crest;
        c.members = 1;
        clanByName[n] = id;
        members[id][me] = Member(true, 0, 0, uint40(block.timestamp));
        if (profiles.clanOf(me) == 0) profiles.setClan(me, id);
        emit ClanCreated(id, n, me, crest);
    }

    function joinClan(uint32 id) external {
        Clan storage c = _clan(id);
        address me = _msgSender();
        if (members[id][me].active) revert AlreadyMember();
        members[id][me] = Member(true, 0, 0, uint40(block.timestamp));
        c.members++;
        if (profiles.clanOf(me) == 0) profiles.setClan(me, id);
        emit ClanJoined(id, me);
    }

    function leaveClan(uint32 id) external {
        Clan storage c = _clan(id);
        address me = _msgSender();
        Member storage m = members[id][me];
        if (!m.active) revert NotMember();
        if (m.shares != 0) revert ChestTooLow();
        if (me == c.captain && c.members != 1) revert NotCaptain();
        m.active = false;
        c.members--;
        if (profiles.clanOf(me) == id) profiles.setClan(me, 0);
        emit ClanLeft(id, me);
    }

    // ------------------------------------------------------------------ chest

    function depositChest(uint32 id, uint64 amount) external nonReentrant {
        Clan storage c = _clan(id);
        if (amount == 0) revert ChestTooLow();
        if (c.war != 0) revert WarLocked();
        address me = _msgSender();
        Member storage m = _member(id, me);
        uint64 minted;
        if (c.shares == 0) minted = amount;
        else if (c.chest == 0) revert ChestTooLow();
        else minted = uint64(uint256(amount) * c.shares / c.chest);
        if (minted == 0) revert ChestTooLow();
        usdc.safeTransferFrom(me, address(this), amount);
        escrowed += amount;
        m.deposit += amount;
        m.shares += minted;
        c.chest += amount;
        c.shares += minted;
        emit ChestDeposit(id, me, amount, minted);
    }

    function withdrawChest(uint32 id, uint64 shares) external nonReentrant {
        Clan storage c = _clan(id);
        if (c.war != 0) revert WarLocked();
        if (c.openVotes != 0) revert VoteOpen();
        address me = _msgSender();
        Member storage m = _member(id, me);
        if (shares == 0 || shares > m.shares) revert NoShares();
        uint64 payout = shares == c.shares ? c.chest : uint64(uint256(shares) * c.chest / c.shares);
        if (payout == 0) revert ChestTooLow();
        m.deposit -= uint64(uint256(m.deposit) * shares / m.shares);
        m.shares -= shares;
        c.chest -= payout;
        c.shares -= shares;
        if (c.shares == 0) c.chest = 0;
        escrowed -= payout;
        usdc.safeTransfer(me, payout);
        emit ChestWithdraw(id, me, shares, payout);
    }

    // ------------------------------------------------------------------ votes and trades

    function propose(uint32 id, uint8 coinIdx, uint8 side, uint16 lev, uint16 sizeBps, uint64 voteSecs) external returns (uint32 pid) {
        Clan storage c = _clan(id);
        if (coinIdx >= arena.coinCount()) revert BadCoin();
        address me = _msgSender();
        if (_member(id, me).shares == 0) revert NoShares();
        if (side != 1 && side != 2) revert BadSide();
        if (lev < 1 || lev > MAX_CLAN_LEV) revert BadLeverage();
        if (sizeBps < 100 || sizeBps > BPS) revert BadSize();
        if (voteSecs < MIN_VOTE_SECS || voteSecs > MAX_VOTE_SECS) revert BadVoteWindow();
        pid = uint32(_proposals[id].length);
        _proposals[id].push(Proposal(me, coinIdx, side, lev, sizeBps, P_OPEN, uint40(block.timestamp + voteSecs), 0, 0));
        c.proposals++;
        c.openVotes++;
        emit Proposed(id, pid, me, coinIdx, side, lev, sizeBps, uint40(block.timestamp + voteSecs));
    }

    /// One vote per member, weighted by shares at the time of voting. Shares can't move while a vote is open
    /// (withdrawals wait for open votes), so weight can't be counted twice.
    function vote(uint32 id, uint32 pid, bool yes) external {
        address me = _msgSender();
        uint64 w = _member(id, me).shares;
        if (w == 0) revert NoShares();
        Proposal storage p = _proposals[id][pid];
        if (p.status != P_OPEN) revert WrongStatus();
        if (block.timestamp > p.deadline) revert VotingClosed();
        if (voted[id][pid][me] != 0) revert AlreadyVoted();
        voted[id][pid][me] = yes ? 1 : 2;
        if (yes) p.yes += w;
        else p.no += w;
        emit Voted(id, pid, me, yes, w);
    }

    /// Anyone: opens the position of a passed proposal (more yes than no, after the deadline or once yes holds a
    /// majority of all shares) at a signed price stamped within the Arena's price window of now.
    function executeProposal(uint32 id, uint32 pid, bytes calldata update) external nonReentrant {
        Clan storage c = _clan(id);
        Proposal storage p = _proposals[id][pid];
        if (p.status != P_OPEN) revert WrongStatus();
        if (p.yes <= p.no) revert NotPassed();
        if (block.timestamp <= p.deadline && uint256(p.yes) * 2 <= c.shares) revert VotingOpen();
        if (block.timestamp > uint256(p.deadline) + EXECUTE_GRACE) revert VotingClosed();
        if (c.war != 0) {
            War storage w = _wars[c.war - 1];
            if (w.status == W_LIVE && block.timestamp >= w.endTs) revert WarLocked();
        }
        uint64 notional = uint64(uint256(c.chest) * p.sizeBps / BPS);
        if (notional == 0) revert ChestTooLow();
        PythProPrice.Quote memory q = _freshPrice(update, p.coin);
        uint32 posId = uint32(_positions[id].length);
        _positions[id].push(Position(pid, p.coin, p.side, p.lev, true, notional, q.price, 0, uint40(block.timestamp), 0, 0));
        p.status = P_EXECUTED;
        c.positionsOpen++;
        c.openVotes--;
        emit ProposalExecuted(id, pid, posId, notional, q.price);
    }

    function rejectProposal(uint32 id, uint32 pid) external {
        Clan storage c = _clan(id);
        Proposal storage p = _proposals[id][pid];
        if (p.status != P_OPEN) revert WrongStatus();
        bool lost = block.timestamp > p.deadline && p.yes <= p.no;
        bool stale = block.timestamp > uint256(p.deadline) + EXECUTE_GRACE;
        if (!lost && !stale) revert VotingOpen();
        p.status = P_REJECTED;
        c.openVotes--;
        emit ProposalRejected(id, pid);
    }

    /// The captain closes a position any time; once the squad's war is over, anyone may (so a war can always settle).
    function closePosition(uint32 id, uint32 posId, bytes calldata update) external nonReentrant {
        Clan storage c = _clan(id);
        Position storage pos = _positions[id][posId];
        if (!pos.open) revert WrongStatus();
        if (_msgSender() != c.captain) {
            if (c.war == 0) revert NotCaptain();
            War storage w = _wars[c.war - 1];
            if (!(w.status == W_LIVE && block.timestamp >= w.endTs)) revert NotCaptain();
        }
        PythProPrice.Quote memory q = _freshPrice(update, pos.coin);
        int64 bps = arena.pnlBps(pos.entryPrice, q.price, pos.side, pos.lev);
        int64 pnl = int64(int256(uint256(pos.notional)) * bps / int256(BPS));
        pos.exitPrice = q.price;
        pos.closedAt = uint40(block.timestamp);
        pos.pnl = pnl;
        pos.open = false;
        c.scorePnl += pnl;
        c.positionsOpen--;
        emit PositionClosed(id, posId, q.price, pnl);
    }

    // ------------------------------------------------------------------ wars (clan skirmish)

    /// Squad A's captain, holding most of A's shares, stakes up to half the chest against squad B.
    function declareWar(uint32 a, uint32 b, uint64 stake, uint64 duration) external nonReentrant returns (uint256 wid) {
        if (duration < MIN_WAR_SECS || duration > MAX_WAR_SECS) revert BadWar();
        if (stake < MIN_STAKE) revert ChestTooLow();
        if (a == b) revert BadWar();
        Clan storage ca = _clan(a);
        _clan(b);
        _captainMajority(a, ca);
        if (ca.war != 0) revert WarLocked();
        if (stake > ca.chest / 2) revert ChestTooLow();
        ca.chest -= stake;
        wid = _wars.length;
        War storage w = _wars.push();
        w.clanA = a;
        w.clanB = b;
        w.stake = stake;
        w.status = W_PROPOSED;
        w.createdAt = uint40(block.timestamp);
        w.duration = duration;
        ca.war = uint32(wid + 1);
        emit WarDeclared(wid, a, b, stake, duration);
    }

    /// Squad B's captain (with most of B's shares) matches the stake; the war clock starts.
    function acceptWar(uint256 wid) external nonReentrant {
        War storage w = _wars[wid];
        if (w.status != W_PROPOSED) revert WrongStatus();
        Clan storage ca = _clans[w.clanA];
        Clan storage cb = _clans[w.clanB];
        _captainMajority(w.clanB, cb);
        if (cb.war != 0) revert WarLocked();
        if (w.stake > cb.chest / 2) revert ChestTooLow();
        cb.chest -= w.stake;
        cb.war = uint32(wid + 1);
        w.status = W_LIVE;
        w.endTs = uint40(block.timestamp + w.duration);
        w.baseA = ca.scorePnl;
        w.baseB = cb.scorePnl;
        w.chestA = ca.chest + w.stake;
        w.chestB = cb.chest + w.stake;
        emit WarAccepted(wid, w.endTs);
    }

    /// A's captain withdraws an unaccepted war any time; anyone may after a day. The stake goes back to A's chest.
    function cancelWar(uint256 wid) external {
        War storage w = _wars[wid];
        if (w.status != W_PROPOSED) revert WrongStatus();
        Clan storage ca = _clans[w.clanA];
        if (_msgSender() != ca.captain && block.timestamp <= uint256(w.createdAt) + 1 days) revert NotExpired();
        w.status = W_CANCELLED;
        ca.chest += w.stake;
        ca.war = 0;
        emit WarCancelled(wid);
    }

    /// Anyone, after the war ends and both squads closed every position: the bigger return on the starting chest
    /// takes both stakes minus rake (into its chest); a tie returns each stake.
    function settleWar(uint256 wid) external nonReentrant {
        War storage w = _wars[wid];
        if (w.status != W_LIVE) revert WrongStatus();
        if (block.timestamp < w.endTs) revert WarNotOver();
        Clan storage ca = _clans[w.clanA];
        Clan storage cb = _clans[w.clanB];
        if (ca.positionsOpen != 0 || cb.positionsOpen != 0) revert PositionsOpen();
        int64 ra = w.chestA == 0 ? int64(0) : int64((int256(ca.scorePnl) - w.baseA) * int256(BPS) / int256(uint256(w.chestA)));
        int64 rb = w.chestB == 0 ? int64(0) : int64((int256(cb.scorePnl) - w.baseB) * int256(BPS) / int256(uint256(w.chestB)));
        w.returnBps = [ra, rb];
        uint64 pot = w.stake * 2;
        uint64 rake;
        uint64 paid;
        if (ra != rb) {
            w.winner = ra > rb ? 1 : 2;
            rake = uint64(uint256(pot) * arena.rakeBps() / BPS);
            paid = pot - rake;
            if (ra > rb) {
                ca.chest += paid;
                ca.wins++;
                cb.losses++;
            } else {
                cb.chest += paid;
                cb.wins++;
                ca.losses++;
            }
            if (rake > 0) {
                escrowed -= rake;
                usdc.safeTransfer(arena.treasury(), rake);
            }
        } else {
            w.winner = 3;
            ca.chest += w.stake;
            cb.chest += w.stake;
            paid = pot;
        }
        ca.war = 0;
        cb.war = 0;
        w.status = W_SETTLED;
        emit WarSettled(wid, w.winner, ra, rb, paid, rake);
    }

    // ------------------------------------------------------------------ internals

    function _freshPrice(bytes calldata update, uint8 coinIdx) private returns (PythProPrice.Quote memory q) {
        if (coinIdx >= arena.coinCount()) revert BadCoin();
        q = pyth.read(update, arena.coin(coinIdx).feedId);
        uint64 lag = arena.priceLag();
        uint64 nowTs = uint64(block.timestamp);
        if (q.ts > nowTs || q.ts + lag < nowTs) revert StalePrice(q.ts, nowTs > lag ? nowTs - lag : 0, nowTs);
    }

    function _captainMajority(uint32 id, Clan storage c) private view {
        address me = _msgSender();
        if (me != c.captain) revert NotCaptain();
        if (uint256(members[id][me].shares) * 2 <= c.shares) revert NeedsMajority();
    }

    function _clan(uint32 id) private view returns (Clan storage c) {
        if (id == 0 || id >= _clans.length) revert NoClan();
        c = _clans[id];
    }

    function _member(uint32 id, address who) private view returns (Member storage m) {
        m = members[id][who];
        if (!m.active) revert NotMember();
    }

    function isMember(uint32 id, address who) external view returns (bool) {
        return members[id][who].active;
    }
}
