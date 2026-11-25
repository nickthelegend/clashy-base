// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {Context} from "@openzeppelin/contracts/utils/Context.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPythPro} from "./interfaces/IPythPro.sol";
import {IEntropy, EntropyConsumer} from "./interfaces/IEntropy.sol";
import {PythProPrice} from "./lib/PythProPrice.sol";
import {ClashyProfiles} from "./ClashyProfiles.sol";

/// @title ClashyArena
/// @notice PvP trading games on Base with escrowed USDC stakes:
///  - Knockout duel (Quick match): Pyth Entropy rolls one coin for both players, each seals long/short and leverage,
///    the first player knocked out (-100% at their leverage) loses the pot; if nobody is, the better P&L at the bell wins.
///  - Coin clash: same, but each player seals their own coin too.
/// Royale lives in ClashyRoyale and Squads in ClashyClans; both read their coins, rake and price window from here.
/// Every price is a signed Pyth Pro update checked on chain by the Pyth Pro contract, with a time window per step:
/// the entry at the start, any knockout between the start and the bell, the exit at the bell. Anyone may submit them
/// (Clashy's keeper does), so a stalled keeper delays a game but cannot change its result, and void paths refund
/// every stake if no price ever arrives. The pot minus the rake goes to the winner; draws refund both, with no rake.
contract ClashyArena is ERC2771Context, Ownable2Step, ReentrancyGuard, EntropyConsumer {
    using SafeERC20 for IERC20;
    using PythProPrice for IPythPro;

    // ------------------------------------------------------------------ constants
    uint256 public constant BPS = 10_000;
    uint16 public constant MAX_RAKE_BPS = 1_000;
    uint256 public constant MAX_COINS = 16;
    uint8 public constant NO_COIN = 255;
    uint64 public constant MIN_STAKE = 1e6; // 1 USDC
    uint32 public constant MIN_DUEL_SECS = 30;
    uint32 public constant MAX_DUEL_SECS = 1 days;
    /// Arcade leverage: a 1000x position is knocked out by a 0.1% move. The app offers up to 50x on chain today.
    uint16 public constant MAX_LEVERAGE = 1000;
    uint64 public constant MAX_CHALLENGE_SECS = 7 days;
    /// Seconds after the match for the coin roll and both sealed picks.
    uint64 public constant SETUP_SECS = 600;
    /// Seconds after that for both reveals (only once both picks are sealed).
    uint64 public constant REVEAL_SECS = 300;
    /// Seconds after the bell (or a knockout) in which an earlier knockout can still be proven.
    uint64 public constant CLAIM_SECS = 10;
    /// Seconds after the bell after which a duel or Royale nobody could price is voided and refunded.
    uint64 public constant VOID_SECS = 900;

    // ------------------------------------------------------------------ status
    uint8 public constant OPEN = 0;
    uint8 public constant MATCHED = 1;
    uint8 public constant ROLLED = 2; // coin known (Quick match) or no roll needed (Coin clash); picks happen here
    uint8 public constant LIVE = 3;
    uint8 public constant FINISHED = 4; // Royale only: last round resolved, waiting for settle
    uint8 public constant SETTLED = 5;
    uint8 public constant CANCELLED = 6;

    uint8 public constant MODE_KNOCKOUT = 0;
    uint8 public constant MODE_COIN_CLASH = 1;
    uint8 public constant LONG = 1;
    uint8 public constant SHORT = 2;

    // ------------------------------------------------------------------ config
    IERC20 public immutable usdc;
    IPythPro public immutable pyth;
    IEntropy public immutable entropy;
    ClashyProfiles public immutable profiles;
    address public treasury;
    uint16 public rakeBps;
    address public entropyProvider;
    uint32 public entropyGas = 150_000;
    /// How many seconds after a step's start time its price may be stamped (Pyth Pro prices come every 200 ms; a
    /// wider window covers keeper lag).
    uint32 public priceLag = 15;

    struct Coin {
        uint32 feedId; // Pyth Pro feed id
        bytes8 symbol;
    }

    Coin[] internal _coins;

    // ------------------------------------------------------------------ duels
    struct Duel {
        address creator;
        address joiner;
        uint64 stake;
        uint16 poolMask;
        uint8 mode;
        uint8 status;
        uint32 lenSecs;
        uint40 expiresAt;
        uint40 matchedAt;
        uint40 armedAt; // both picks revealed
        uint40 startTs; // entry price time
        uint40 endTs;
        uint8 picksCommitted;
        uint8 picksRevealed;
        bool vrfPending;
        uint8 winner; // 0 draw/none, 1 creator, 2 joiner
        uint8 ko; // 0 none, 1 creator knocked out, 2 joiner knocked out, 3 both at once
        uint16 duelLev; // the leverage both players must pick (shown on the board before anyone joins); 0 = free
        uint8[2] coin;
        uint8[2] side;
        uint16[2] lev;
        uint64[2] entryPrice;
        uint64[2] exitPrice;
        int64[2] pnlBps;
        uint64[2] koAt; // earliest proven knockout time (microseconds), 0 = none
        bytes32[2] pickHash;
        bytes32 randomness;
    }

    Duel[] internal _duels;

    /// Entropy sequence number -> duel id + 1 (0 = unknown).
    mapping(uint64 => uint256) public pendingRoll;

    /// USDC held for open duels, for the solvency check.
    uint256 public escrowed;

    // ------------------------------------------------------------------ events
    event DuelOpened(uint256 indexed id, address indexed creator, uint8 mode, uint64 stake, uint16 poolMask, uint32 lenSecs, uint40 expiresAt, uint16 duelLev);
    event DuelJoined(uint256 indexed id, address indexed joiner, uint64 entropySeq);
    event DuelCancelled(uint256 indexed id);
    event CoinRolled(uint256 indexed id, uint8 coin, bytes32 randomness);
    event PickSealed(uint256 indexed id, address indexed player);
    event PickRevealed(uint256 indexed id, address indexed player, uint8 coin, uint8 side, uint16 lev);
    event DuelStarted(uint256 indexed id, uint64 entryA, uint64 entryB, uint40 startTs, uint40 bell);
    event Knockout(uint256 indexed id, uint8 player, uint64 price, uint64 atMicros);
    event DuelSettled(uint256 indexed id, uint8 winner, uint8 ko, int64 pnlA, int64 pnlB, uint64 paid, uint64 rake);
    event ConfigSet(address treasury, uint16 rakeBps, address entropyProvider, uint32 entropyGas, uint32 priceLag);
    event CoinSet(uint8 indexed index, uint32 feedId, bytes8 symbol);

    // ------------------------------------------------------------------ errors
    error StakeTooLow();
    error BadLength();
    error BadExpiry();
    error EmptyPool();
    error WrongStatus();
    error Expired();
    error NotExpired();
    error SelfJoin();
    error NotPlayer();
    error AlreadyDone();
    error StepClosed();
    error CommitsPending();
    error RevealMismatch();
    error BadSide();
    error BadLeverage();
    error BadCoin();
    error BadMode();
    error FeeTooLow(uint256 need);
    error StalePrice(uint64 ts, uint64 from, uint64 to);
    error NotKnockedOut();
    error TooEarly();
    error BadRake();
    error UnknownRoll();

    constructor(
        address forwarder,
        address owner_,
        IERC20 usdc_,
        IPythPro pyth_,
        IEntropy entropy_,
        ClashyProfiles profiles_,
        address treasury_,
        uint16 rakeBps_,
        address entropyProvider_
    ) ERC2771Context(forwarder) Ownable(owner_) {
        if (rakeBps_ > MAX_RAKE_BPS) revert BadRake();
        usdc = usdc_;
        pyth = pyth_;
        entropy = entropy_;
        profiles = profiles_;
        treasury = treasury_;
        rakeBps = rakeBps_;
        entropyProvider = entropyProvider_;
    }

    /// The contract pays Pyth Pro's per-check fee (1 wei on Base) from its own ETH.
    receive() external payable {}

    // ------------------------------------------------------------------ admin

    function setConfig(address treasury_, uint16 rakeBps_, address provider, uint32 gas, uint32 lag) external onlyOwner {
        if (rakeBps_ > MAX_RAKE_BPS) revert BadRake();
        treasury = treasury_;
        rakeBps = rakeBps_;
        entropyProvider = provider;
        entropyGas = gas;
        priceLag = lag;
        emit ConfigSet(treasury_, rakeBps_, provider, gas, lag);
    }

    /// Adds (index == coinCount) or replaces a coin. Replacing never touches a game in flight: games store the index,
    /// and a replaced feed id applies to steps priced after the change, so only add coins while games are quiet.
    function setCoin(uint8 index, uint32 feedId, bytes8 symbol) external onlyOwner {
        if (index > _coins.length || index >= MAX_COINS || feedId == 0) revert BadCoin();
        if (index == _coins.length) _coins.push(Coin(feedId, symbol));
        else _coins[index] = Coin(feedId, symbol);
        emit CoinSet(index, feedId, symbol);
    }

    // ------------------------------------------------------------------ views

    function coinCount() external view returns (uint256) {
        return _coins.length;
    }

    function coin(uint256 i) external view returns (Coin memory) {
        return _coins[i];
    }

    function duelCount() external view returns (uint256) {
        return _duels.length;
    }

    function duel(uint256 id) external view returns (Duel memory) {
        return _duels[id];
    }

    /// ETH the relay must send with `joinDuel` (and ClashyRoyale.requestTourCoin) for the Entropy roll.
    function rollFee() public view returns (uint256) {
        return entropy.getFeeV2(entropyProvider, entropyGas);
    }

    /// The hash a player seals: keccak(arena, duel id, player, coin, side, leverage, salt).
    function pickHash(uint256 id, address player, uint8 coinIdx, uint8 side, uint16 lev, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), block.chainid, id, player, coinIdx, side, lev, salt));
    }

    /// Live P&L in basis points with the knockout floor at -100% (same rule as the Solana program).
    function pnlBps(uint64 entry, uint64 price, uint8 side, uint16 lev) public pure returns (int64) {
        if (entry == 0) return 0;
        int256 move = (int256(uint256(price)) - int256(uint256(entry))) * int256(BPS) / int256(uint256(entry));
        int256 p = (side == SHORT ? -move : move) * int256(uint256(lev));
        if (p < -int256(BPS)) p = -int256(BPS);
        return int64(p);
    }

    /// The return that decides a duel at the bell, at 1e-12 precision (the -100% knockout floor applied).
    function score(uint64 entry, uint64 price, uint8 side, uint16 lev) public pure returns (int256) {
        if (entry == 0) return 0;
        int256 move = (int256(uint256(price)) - int256(uint256(entry))) * 1e12 / int256(uint256(entry));
        int256 r = (side == SHORT ? -move : move) * int256(uint256(lev));
        return r < -1e12 ? int256(-1e12) : r;
    }

    // ------------------------------------------------------------------ knockout duel / coin clash

    /// Opens a duel and escrows the creator's stake. A short expiry is a quick-match ticket; a long one is an open
    /// challenge on the board. `poolMask` is the coins it may roll (Knockout) or the coins players may pick (Coin clash).
    function openDuel(uint8 mode, uint64 stake, uint16 poolMask, uint32 lenSecs, uint64 expiresIn, uint16 duelLev)
        external
        nonReentrant
        returns (uint256 id)
    {
        if (duelLev > MAX_LEVERAGE) revert BadLeverage();
        if (mode > MODE_COIN_CLASH) revert BadMode();
        if (stake < MIN_STAKE) revert StakeTooLow();
        if (lenSecs < MIN_DUEL_SECS || lenSecs > MAX_DUEL_SECS) revert BadLength();
        if (expiresIn == 0 || expiresIn > MAX_CHALLENGE_SECS) revert BadExpiry();
        if (poolSize(poolMask) == 0) revert EmptyPool();
        address me = _msgSender();
        profiles.checkStake(me, stake);
        _pull(me, stake);
        id = _duels.length;
        Duel storage d = _duels.push();
        d.creator = me;
        d.stake = stake;
        d.poolMask = poolMask;
        d.mode = mode;
        d.status = OPEN;
        d.lenSecs = lenSecs;
        d.expiresAt = uint40(block.timestamp + expiresIn);
        d.coin = [NO_COIN, NO_COIN];
        d.duelLev = duelLev;
        emit DuelOpened(id, me, mode, stake, poolMask, lenSecs, d.expiresAt, duelLev);
    }

    /// Takes the other side and escrows the same stake. A Knockout duel asks Pyth Entropy to roll the coin here
    /// (send `rollFee()` ETH); a Coin clash goes straight to picks.
    function joinDuel(uint256 id) external payable nonReentrant {
        Duel storage d = _duels[id];
        if (d.status != OPEN) revert WrongStatus();
        if (block.timestamp > d.expiresAt) revert Expired();
        address me = _msgSender();
        if (me == d.creator) revert SelfJoin();
        profiles.checkStake(me, d.stake);
        _pull(me, d.stake);
        d.joiner = me;
        d.matchedAt = uint40(block.timestamp);
        uint64 seq;
        if (d.mode == MODE_KNOCKOUT) {
            d.status = MATCHED;
            d.vrfPending = true;
            seq = _requestRoll(id, keccak256(abi.encode(id, d.creator, me, block.prevrandao)));
        } else {
            if (msg.value != 0) revert FeeTooLow(0);
            d.status = ROLLED;
        }
        emit DuelJoined(id, me, seq);
    }

    /// Refunds an unmatched duel: the creator any time, anyone after expiry. No rake.
    function cancelDuel(uint256 id) external nonReentrant {
        Duel storage d = _duels[id];
        if (d.status != OPEN) revert WrongStatus();
        if (_msgSender() != d.creator && block.timestamp <= d.expiresAt) revert NotExpired();
        d.status = CANCELLED;
        d.endTs = uint40(block.timestamp);
        _pay(d.creator, d.stake);
        emit DuelCancelled(id);
    }

    /// Seals a pick before anyone can see it: hash = pickHash(id, player, coin, side, lev, salt).
    function commitPick(uint256 id, bytes32 hash) external {
        Duel storage d = _duels[id];
        if (d.status != ROLLED) revert WrongStatus();
        if (block.timestamp > d.matchedAt + SETUP_SECS) revert StepClosed();
        uint256 i = _index(d, _msgSender());
        if (d.picksCommitted & (1 << i) != 0) revert AlreadyDone();
        d.pickHash[i] = hash;
        d.picksCommitted |= uint8(1 << i);
        emit PickSealed(id, _msgSender());
    }

    /// Opens a sealed pick once both are sealed. In a Knockout duel the coin must be the rolled one.
    function revealPick(uint256 id, uint8 coinIdx, uint8 side, uint16 lev, bytes32 salt) external {
        Duel storage d = _duels[id];
        if (d.status != ROLLED) revert WrongStatus();
        if (d.picksCommitted != 3) revert CommitsPending();
        if (block.timestamp > d.matchedAt + SETUP_SECS + REVEAL_SECS) revert StepClosed();
        if (side != LONG && side != SHORT) revert BadSide();
        if (lev < 1 || lev > MAX_LEVERAGE || (d.duelLev != 0 && lev != d.duelLev)) revert BadLeverage();
        address me = _msgSender();
        uint256 i = _index(d, me);
        if (d.picksRevealed & (1 << i) != 0) revert AlreadyDone();
        if (pickHash(id, me, coinIdx, side, lev, salt) != d.pickHash[i]) revert RevealMismatch();
        if (d.mode == MODE_KNOCKOUT) {
            if (coinIdx != d.coin[0]) revert BadCoin();
        } else {
            if (coinIdx >= _coins.length || (uint256(d.poolMask) >> coinIdx) & 1 == 0) revert BadCoin();
            d.coin[i] = coinIdx;
        }
        d.side[i] = side;
        d.lev[i] = lev;
        d.picksRevealed |= uint8(1 << i);
        if (d.picksRevealed == 3) d.armedAt = uint40(block.timestamp);
        emit PickRevealed(id, me, coinIdx, side, lev);
    }

    /// Anyone (the keeper): sets each player's entry price from signed Pyth Pro updates stamped within `priceLag`
    /// seconds after both picks were revealed, and starts the clock. `updates[i]` must hold player i's coin; one
    /// update with both feeds can be passed twice.
    function startDuel(uint256 id, bytes[2] calldata updates) external nonReentrant {
        Duel storage d = _duels[id];
        if (d.status != ROLLED || d.picksRevealed != 3) revert WrongStatus();
        uint64 from = d.armedAt;
        for (uint256 i; i < 2; i++) {
            PythProPrice.Quote memory q = _price(updates[i], d.coin[i], from, from + priceLag);
            d.entryPrice[i] = q.price;
        }
        // the clock starts now (signed prices reach the chain a few seconds after they're stamped; both picks are sealed)
        d.startTs = uint40(block.timestamp);
        d.status = LIVE;
        emit DuelStarted(id, d.entryPrice[0], d.entryPrice[1], d.startTs, d.startTs + d.lenSecs);
    }

    /// Anyone: proves player `who` (0 creator, 1 joiner) was knocked out, with a signed price stamped between the start
    /// and the bell at which their P&L was -100% or worse. The earliest proven knockout counts.
    function claimKnockout(uint256 id, uint8 who, bytes calldata update) external nonReentrant {
        Duel storage d = _duels[id];
        if (d.status != LIVE || who > 1) revert WrongStatus();
        PythProPrice.Quote memory q = _price(update, d.coin[who], d.startTs, uint64(d.startTs) + d.lenSecs);
        if (pnlBps(d.entryPrice[who], q.price, d.side[who], d.lev[who]) > -int64(int256(BPS))) revert NotKnockedOut();
        if (d.koAt[who] != 0 && d.koAt[who] <= q.tsMicros) revert AlreadyDone();
        d.koAt[who] = q.tsMicros;
        d.exitPrice[who] = q.price;
        emit Knockout(id, who, q.price, q.tsMicros);
    }

    /// Anyone: ends a live duel and pays it out.
    ///  - After a knockout (once CLAIM_SECS have passed, so an earlier one can still be proven): the player knocked out
    ///    first loses; both at the same instant is a draw. `bellUpdates` is ignored.
    ///  - Otherwise after the bell + CLAIM_SECS: the exit price for each coin is a signed update stamped within `priceLag`
    ///    seconds after the bell, and the better P&L wins; equal P&L is a draw.
    function settleDuel(uint256 id, bytes[2] calldata bellUpdates) external nonReentrant {
        Duel storage d = _duels[id];
        if (d.status != LIVE) revert WrongStatus();
        uint64 bell = uint64(d.startTs) + d.lenSecs;
        uint64 ka = d.koAt[0];
        uint64 kb = d.koAt[1];
        if (ka != 0 || kb != 0) {
            uint64 first = ka == 0 ? kb : kb == 0 ? ka : (ka < kb ? ka : kb);
            if (block.timestamp < first / 1_000_000 + CLAIM_SECS) revert TooEarly();
            if (ka != 0 && (kb == 0 || ka < kb)) {
                d.ko = 1;
                d.winner = 2;
            } else if (kb != 0 && (ka == 0 || kb < ka)) {
                d.ko = 2;
                d.winner = 1;
            } else {
                d.ko = 3;
                d.winner = 0;
            }
            d.pnlBps[0] = d.ko & 1 != 0 ? -int64(int256(BPS)) : int64(0);
            d.pnlBps[1] = d.ko & 2 != 0 ? -int64(int256(BPS)) : int64(0);
            d.endTs = uint40(first / 1_000_000);
        } else {
            if (block.timestamp < bell + CLAIM_SECS) revert TooEarly();
            for (uint256 i; i < 2; i++) {
                PythProPrice.Quote memory q = _price(bellUpdates[i], d.coin[i], bell, bell + priceLag);
                d.exitPrice[i] = q.price;
                d.pnlBps[i] = pnlBps(d.entryPrice[i], q.price, d.side[i], d.lev[i]);
            }
            // decided at 1e-12 precision: a 60 s clash on BTC often moves less than one basis point
            int256 sa = score(d.entryPrice[0], d.exitPrice[0], d.side[0], d.lev[0]);
            int256 sb = score(d.entryPrice[1], d.exitPrice[1], d.side[1], d.lev[1]);
            d.winner = sa > sb ? 1 : sb > sa ? 2 : 0;
            d.endTs = uint40(bell);
        }
        (uint64 paid, uint64 rake) = _settle(d);
        emit DuelSettled(id, d.winner, d.ko, d.pnlBps[0], d.pnlBps[1], paid, rake);
    }

    /// Anyone: a matched duel that never went live in time (no roll, a pick never sealed or never revealed) ends.
    /// If both picks were sealed and only one player revealed, the other forfeits and the revealer takes the pot minus
    /// rake; otherwise both stakes are refunded. A live duel nobody could price by the bell + VOID_SECS is refunded.
    function abortDuel(uint256 id) external nonReentrant {
        Duel storage d = _duels[id];
        uint8 s = d.status;
        if (s == MATCHED || s == ROLLED) {
            bool both = d.picksCommitted == 3;
            if (s == ROLLED && d.picksRevealed == 3) {
                // armed but nobody started it: refund after the setup + reveal windows + VOID_SECS
                if (block.timestamp <= uint256(d.armedAt) + VOID_SECS) revert NotExpired();
            } else if (block.timestamp <= uint256(d.matchedAt) + SETUP_SECS + (both ? REVEAL_SECS : 0)) {
                revert NotExpired();
            }
            uint8 forfeitTo = both && d.picksRevealed == 1 ? 1 : both && d.picksRevealed == 2 ? 2 : 0;
            d.winner = forfeitTo;
            d.endTs = uint40(block.timestamp);
            if (forfeitTo == 0) {
                d.status = CANCELLED;
                d.vrfPending = false;
                _pay(d.creator, d.stake);
                _pay(d.joiner, d.stake);
                emit DuelCancelled(id);
            } else {
                (uint64 paid, uint64 rake) = _settle(d);
                emit DuelSettled(id, forfeitTo, 0, 0, 0, paid, rake);
            }
        } else if (s == LIVE) {
            if (d.koAt[0] != 0 || d.koAt[1] != 0) revert WrongStatus(); // settleDuel can end it
            if (block.timestamp <= uint256(d.startTs) + d.lenSecs + VOID_SECS) revert NotExpired();
            d.status = CANCELLED;
            d.endTs = uint40(block.timestamp);
            _pay(d.creator, d.stake);
            _pay(d.joiner, d.stake);
            emit DuelCancelled(id);
        } else {
            revert WrongStatus();
        }
    }

    // ------------------------------------------------------------------ randomness

    function _requestRoll(uint256 id, bytes32 userRandom) private returns (uint64 seq) {
        uint256 fee = rollFee();
        if (msg.value < fee) revert FeeTooLow(fee);
        seq = entropy.requestV2{value: msg.value}(entropyProvider, userRandom, entropyGas);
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
        Duel storage d = _duels[id];
        if (d.status != MATCHED || !d.vrfPending) return; // aborted meanwhile: ignore, never revert into Entropy
        d.vrfPending = false;
        d.randomness = random;
        uint8 c = pick(random, d.poolMask);
        d.coin = [c, c];
        d.status = ROLLED;
        emit CoinRolled(id, c, random);
    }

    /// The n-th coin of the pool, n = random mod pool size.
    function pick(bytes32 random, uint16 mask) public view returns (uint8) {
        uint256 size = poolSize(mask);
        uint256 n = uint256(random) % size;
        for (uint8 i; i < _coins.length; i++) {
            if ((uint256(mask) >> i) & 1 != 0) {
                if (n == 0) return i;
                n--;
            }
        }
        revert EmptyPool();
    }

    function poolSize(uint16 mask) public view returns (uint256 size) {
        for (uint256 i; i < _coins.length; i++) if ((uint256(mask) >> i) & 1 != 0) size++;
    }

    // ------------------------------------------------------------------ money

    function _price(bytes calldata update, uint8 coinIdx, uint64 from, uint64 to) private returns (PythProPrice.Quote memory q) {
        if (coinIdx >= _coins.length) revert BadCoin();
        q = pyth.read(update, _coins[coinIdx].feedId);
        if (q.ts < from || q.ts > to) revert StalePrice(q.ts, from, to);
    }

    function _pull(address from, uint64 amount) private {
        usdc.safeTransferFrom(from, address(this), amount);
        escrowed += amount;
    }

    function _pay(address to, uint64 amount) private {
        escrowed -= amount;
        usdc.safeTransfer(to, amount);
    }

    /// Pays a decided duel (winner 1/2: pot minus rake to the winner; 0: refund both) and records ratings once.
    function _settle(Duel storage d) private returns (uint64 paid, uint64 rake) {
        d.status = SETTLED;
        uint64 pot = d.stake * 2;
        if (d.winner == 0) {
            _pay(d.creator, d.stake);
            _pay(d.joiner, d.stake);
            paid = pot;
        } else {
            rake = uint64(uint256(pot) * rakeBps / BPS);
            paid = pot - rake;
            escrowed -= pot;
            if (rake > 0) usdc.safeTransfer(treasury, rake);
            usdc.safeTransfer(d.winner == 1 ? d.creator : d.joiner, paid);
        }
        profiles.recordDuel(d.creator, d.joiner, d.winner);
    }

    function _index(Duel storage d, address who) private view returns (uint256) {
        if (who == d.creator) return 0;
        if (who == d.joiner) return 1;
        revert NotPlayer();
    }

    // ------------------------------------------------------------------ ERC-2771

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
