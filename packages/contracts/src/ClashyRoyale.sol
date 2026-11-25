// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPythPro} from "./interfaces/IPythPro.sol";
import {IEntropy, EntropyConsumer} from "./interfaces/IEntropy.sol";
import {PythProPrice} from "./lib/PythProPrice.sol";
import {ClashyProfiles} from "./ClashyProfiles.sol";
import {ClashyArena} from "./ClashyArena.sol";

/// @title ClashyRoyale
/// @notice Royale on Base: 2–16 players pay the same entry in USDC, Pyth Entropy rolls one coin, and every round each
/// living player calls up or down. A wrong or missing call costs a life (flat is safe for a caller). Rounds start and
/// end on signed Pyth Pro prices, so the keeper can't pick them. The players left on the most lives split the pot minus
/// the rake. Coins, rake, treasury, Entropy provider and the price window come from ClashyArena.
contract ClashyRoyale is ERC2771Context, ReentrancyGuard, EntropyConsumer {
    using SafeERC20 for IERC20;
    using PythProPrice for IPythPro;

    uint256 public constant BPS = 10_000;
    uint8 public constant NO_COIN = 255;
    uint64 public constant MIN_STAKE = 1e6;
    uint64 public constant SETUP_SECS = 600;
    uint64 public constant VOID_SECS = 900;
    uint64 public constant TOUR_LOBBY_SECS = 3_600;
    uint256 public constant MAX_TOUR_PLAYERS = 16;
    uint8 public constant OPEN = 0;
    uint8 public constant LIVE = 3;
    uint8 public constant FINISHED = 4;
    uint8 public constant SETTLED = 5;
    uint8 public constant CANCELLED = 6;

    IERC20 public immutable usdc;
    IPythPro public immutable pyth;
    IEntropy public immutable entropy;
    ClashyProfiles public immutable profiles;
    ClashyArena public immutable arena;

    struct Tour {
        address creator;
        uint64 entry;
        uint16 poolMask;
        uint8 coin;
        uint8 maxPlayers;
        uint8 count;
        uint8 startLives;
        uint8 alive;
        uint8 status;
        bool vrfPending;
        uint16 round;
        uint16 maxRounds;
        uint32 roundSecs;
        uint40 createdAt;
        uint40 roundStartedAt;
        uint64 roundPrice;
        uint64 pot;
        address[] players;
        uint8[] lives;
        uint8[] calls;
    }

    Tour[] internal _tours;

    /// Entropy sequence number -> Royale id + 1 (0 = unknown).
    mapping(uint64 => uint256) public pendingRoll;
    uint256 public escrowed;

    event TourCreated(uint256 indexed id, address indexed creator, uint64 entry, uint8 maxPlayers, uint16 poolMask, uint8 startLives, uint16 maxRounds, uint32 roundSecs);
    event TourJoined(uint256 indexed id, address indexed player, uint8 count);
    event TourCoinRequested(uint256 indexed id, uint64 entropySeq);
    event TourCoinRolled(uint256 indexed id, uint8 coin, bytes32 randomness);
    event TourStarted(uint256 indexed id, uint64 price, uint40 at);
    event RoundCalled(uint256 indexed id, uint16 round, address indexed player, uint8 dir);
    event RoundResolved(uint256 indexed id, uint16 round, uint64 startPrice, uint64 endPrice, uint8 alive);
    event TourSettled(uint256 indexed id, uint8 winners, uint64 paidEach, uint64 rake);
    event TourCancelled(uint256 indexed id);

    error StakeTooLow();
    error EmptyPool();
    error WrongStatus();
    error NotExpired();
    error NotPlayer();
    error BadSide();
    error BadCoin();
    error FeeTooLow(uint256 need);
    error StalePrice(uint64 ts, uint64 from, uint64 to);
    error TooEarly();
    error BadTour();
    error TourFull();
    error AlreadyIn();
    error Eliminated();
    error RoundOver();
    error TooFewPlayers();
    error Unauthorized();
    error UnknownRoll();

    constructor(address forwarder, IERC20 usdc_, IPythPro pyth_, IEntropy entropy_, ClashyProfiles profiles_, ClashyArena arena_)
        ERC2771Context(forwarder)
    {
        usdc = usdc_;
        pyth = pyth_;
        entropy = entropy_;
        profiles = profiles_;
        arena = arena_;
    }

    /// Pays Pyth Pro's per-check fee (1 wei on Base) from its own ETH.
    receive() external payable {}

    function tourCount() external view returns (uint256) {
        return _tours.length;
    }

    function tour(uint256 id) external view returns (Tour memory) {
        return _tours[id];
    }

    /// Opens a Royale lobby and pays the creator's entry. The coin is rolled by Entropy from `poolMask`.
    function createTour(uint64 entry, uint8 maxPlayers, uint16 poolMask, uint8 startLives, uint16 maxRounds, uint32 roundSecs)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (entry < MIN_STAKE) revert StakeTooLow();
        if (maxPlayers < 2 || maxPlayers > MAX_TOUR_PLAYERS || startLives == 0 || startLives > 9) revert BadTour();
        if (maxRounds == 0 || maxRounds > 100 || roundSecs < 5 || roundSecs > 600) revert BadTour();
        if (arena.poolSize(poolMask) == 0) revert EmptyPool();
        address me = _msgSender();
        profiles.checkStake(me, entry);
        _pull(me, entry);
        id = _tours.length;
        Tour storage t = _tours.push();
        t.creator = me;
        t.entry = entry;
        t.poolMask = poolMask;
        t.coin = NO_COIN;
        t.maxPlayers = maxPlayers;
        t.startLives = startLives;
        t.maxRounds = maxRounds;
        t.roundSecs = roundSecs;
        t.createdAt = uint40(block.timestamp);
        t.status = OPEN;
        t.players.push(me);
        t.lives.push(startLives);
        t.calls.push(0);
        t.count = 1;
        t.pot = entry;
        emit TourCreated(id, me, entry, maxPlayers, poolMask, startLives, maxRounds, roundSecs);
        emit TourJoined(id, me, 1);
    }

    /// Joins an open lobby (before or after its coin is rolled: everyone sees the coin before the start).
    function joinTour(uint256 id) external nonReentrant {
        Tour storage t = _tours[id];
        if (t.status != OPEN) revert WrongStatus();
        if (t.count >= t.maxPlayers) revert TourFull();
        address me = _msgSender();
        for (uint256 i; i < t.count; i++) if (t.players[i] == me) revert AlreadyIn();
        profiles.checkStake(me, t.entry);
        _pull(me, t.entry);
        t.players.push(me);
        t.lives.push(t.startLives);
        t.calls.push(0);
        t.count++;
        t.pot += t.entry;
        emit TourJoined(id, me, t.count);
    }

    /// The creator (or anyone once the lobby time is up) asks Entropy for the coin, usually right after hosting, so
    /// players see the coin before they join.
    function requestTourCoin(uint256 id) external payable nonReentrant {
        Tour storage t = _tours[id];
        if (t.status != OPEN || t.vrfPending || t.coin != NO_COIN) revert WrongStatus();
        if (_msgSender() != t.creator && block.timestamp <= uint256(t.createdAt) + TOUR_LOBBY_SECS) revert Unauthorized();
        t.vrfPending = true;
        uint64 seq = _requestRoll(id, keccak256(abi.encode(id, t.players, block.prevrandao)));
        emit TourCoinRequested(id, seq);
    }

    /// Once the coin is rolled and 2+ players are in: the creator starts it, or anyone once the table is full or the
    /// lobby time is up (so entries can't be held hostage). Round 1 starts at a signed price stamped within `priceLag`.
    function startTour(uint256 id, bytes calldata update) external nonReentrant {
        Tour storage t = _tours[id];
        if (t.status != OPEN || t.coin == NO_COIN) revert WrongStatus();
        if (t.count < 2) revert TooFewPlayers();
        if (_msgSender() != t.creator && t.count < t.maxPlayers && block.timestamp <= uint256(t.createdAt) + TOUR_LOBBY_SECS) revert Unauthorized();
        uint64 nowTs = uint64(block.timestamp);
        PythProPrice.Quote memory q = _price(update, t.coin, nowTs > arena.priceLag() ? nowTs - arena.priceLag() : 0, nowTs);
        t.status = LIVE;
        t.alive = t.count;
        t.round = 1;
        t.roundPrice = q.price;
        // every round gets its full roundSecs to call from the moment it starts on chain
        t.roundStartedAt = uint40(block.timestamp);
        emit TourStarted(id, q.price, t.roundStartedAt);
    }

    /// A living player calls up (1) or down (2) for the current round; it can be changed until the bell.
    function callRound(uint256 id, uint8 dir) external {
        if (dir != 1 && dir != 2) revert BadSide();
        Tour storage t = _tours[id];
        if (t.status != LIVE) revert WrongStatus();
        if (block.timestamp >= uint256(t.roundStartedAt) + t.roundSecs) revert RoundOver();
        address me = _msgSender();
        uint256 i = _tourIndex(t, me);
        if (t.lives[i] == 0) revert Eliminated();
        t.calls[i] = dir;
        emit RoundCalled(id, t.round, me, dir);
    }

    /// Anyone, after the bell: the round's end price is a signed update stamped within `priceLag` after the bell. Wrong
    /// or missing calls lose a life (flat is safe for a caller). If everyone falls in the same round, that round's
    /// survivors share the win. The next round starts at this price.
    function resolveRound(uint256 id, bytes calldata update) external nonReentrant {
        Tour storage t = _tours[id];
        if (t.status != LIVE) revert WrongStatus();
        uint64 bell = uint64(t.roundStartedAt) + t.roundSecs;
        if (block.timestamp < bell) revert TooEarly();
        PythProPrice.Quote memory q = _price(update, t.coin, bell, bell + arena.priceLag());
        uint64 start = t.roundPrice;
        uint8 n = t.count;
        uint8[] memory before = t.lives;
        uint8 alive;
        for (uint256 i; i < n; i++) {
            if (t.lives[i] == 0) continue;
            uint8 c = t.calls[i];
            bool ok = (c == 1 && q.price >= start) || (c == 2 && q.price <= start);
            if (!ok) t.lives[i] -= 1;
            if (t.lives[i] > 0) alive++;
            t.calls[i] = 0;
        }
        if (alive == 0) {
            for (uint256 i; i < n; i++) {
                t.lives[i] = before[i] > 0 ? 1 : 0;
                if (before[i] > 0) alive++;
            }
        }
        t.alive = alive;
        emit RoundResolved(id, t.round, start, q.price, alive);
        if (alive <= 1 || t.round >= t.maxRounds) {
            t.status = FINISHED;
            t.roundPrice = q.price;
        } else {
            t.round++;
            t.roundPrice = q.price;
            t.roundStartedAt = uint40(block.timestamp);
        }
    }

    /// Anyone: pays a finished Royale. The players on the most lives split the pot minus rake. A Royale whose round
    /// nobody could price by its bell + VOID_SECS ends here too, with the same rule on the lives it had.
    function settleTour(uint256 id) external nonReentrant {
        Tour storage t = _tours[id];
        if (t.status == LIVE) {
            if (block.timestamp <= uint256(t.roundStartedAt) + t.roundSecs + VOID_SECS) revert NotExpired();
        } else if (t.status != FINISHED) {
            revert WrongStatus();
        }
        t.status = SETTLED;
        uint8 n = t.count;
        uint8 top;
        for (uint256 i; i < n; i++) if (t.lives[i] > top) top = t.lives[i];
        uint8 winners;
        for (uint256 i; i < n; i++) if (top > 0 && t.lives[i] == top) winners++;
        uint64 pot = t.pot;
        escrowed -= pot;
        uint64 rake = winners == 0 ? pot : uint64(uint256(pot) * arena.rakeBps() / BPS);
        uint64 share = winners == 0 ? 0 : (pot - rake) / winners;
        uint64 dust = winners == 0 ? 0 : (pot - rake) - share * winners;
        if (rake + dust > 0) usdc.safeTransfer(arena.treasury(), rake + dust);
        for (uint256 i; i < n; i++) {
            bool won = top > 0 && t.lives[i] == top;
            if (won) usdc.safeTransfer(t.players[i], share);
            profiles.recordSolo(t.players[i], won);
        }
        emit TourSettled(id, winners, share, rake + dust);
    }

    /// Refunds a Royale that never started: the creator any time before the start, anyone after the lobby time
    /// (+ SETUP_SECS, so a lost Entropy answer can't strand entries). A roll still in flight is ignored when it lands.
    function cancelTour(uint256 id) external nonReentrant {
        Tour storage t = _tours[id];
        if (t.status != OPEN) revert WrongStatus();
        bool late = block.timestamp > uint256(t.createdAt) + TOUR_LOBBY_SECS + SETUP_SECS;
        if (!(late || _msgSender() == t.creator)) revert NotExpired();
        t.status = CANCELLED;
        t.vrfPending = false;
        escrowed -= t.pot;
        for (uint256 i; i < t.count; i++) usdc.safeTransfer(t.players[i], t.entry);
        emit TourCancelled(id);
    }

    function _requestRoll(uint256 id, bytes32 userRandom) private returns (uint64 seq) {
        address provider = arena.entropyProvider();
        uint32 gas = arena.entropyGas();
        uint256 fee = entropy.getFeeV2(provider, gas);
        if (msg.value < fee) revert FeeTooLow(fee);
        seq = entropy.requestV2{value: msg.value}(provider, userRandom, gas);
        pendingRoll[seq] = id + 1;
    }

    function _entropy() internal view override returns (address) {
        return address(entropy);
    }

    function _onRandom(uint64 seq, address, bytes32 random) internal override {
        uint256 v = pendingRoll[seq];
        if (v == 0) revert UnknownRoll();
        delete pendingRoll[seq];
        uint256 id = v - 1;
        Tour storage t = _tours[id];
        if (t.status != OPEN || !t.vrfPending) return; // cancelled meanwhile: ignore, never revert into Entropy
        t.vrfPending = false;
        t.coin = arena.pick(random, t.poolMask);
        emit TourCoinRolled(id, t.coin, random);
    }

    function _price(bytes calldata update, uint8 coinIdx, uint64 from, uint64 to) private returns (PythProPrice.Quote memory q) {
        if (coinIdx >= arena.coinCount()) revert BadCoin();
        q = pyth.read(update, arena.coin(coinIdx).feedId);
        if (q.ts < from || q.ts > to) revert StalePrice(q.ts, from, to);
    }

    function _pull(address from, uint64 amount) private {
        usdc.safeTransferFrom(from, address(this), amount);
        escrowed += amount;
    }

    function _tourIndex(Tour storage t, address who) private view returns (uint256) {
        for (uint256 i; i < t.count; i++) if (t.players[i] == who) return i;
        revert NotPlayer();
    }
}
