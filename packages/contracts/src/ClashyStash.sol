// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ClashyProfiles} from "./ClashyProfiles.sol";

/// Uniswap v3 SwapRouter02 (Base mainnet 0x2626664c2603336E57B271c5C0b26F421741e481).
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title ClashyStash
/// @notice The side feature: a USDC savings jar (manual saves, round-ups, a share of wins) that can buy Coinbase's
/// tokenized stocks on Base through Uniswap v3. The Stash holds each player's USDC and shares; only the player can move
/// them (through the forwarder, gasless), and can always take USDC or shares out to their own wallet. Cost basis and
/// realised profit are kept per stock, so a squad's stock P&L is read from chain.
contract ClashyStash is ERC2771Context, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant SAVE_MANUAL = 0;
    uint8 public constant SAVE_ROUNDUP = 1;
    uint8 public constant SAVE_WIN = 2;

    IERC20 public immutable usdc;
    ISwapRouter02 public immutable router;
    ClashyProfiles public immutable profiles;
    address public immutable owner;

    struct Jar {
        uint64 goal;
        bytes24 goalName;
        uint64 balance; // USDC in the jar
        uint64 savedManual;
        uint64 savedRoundup;
        uint64 savedWins;
        uint64 withdrawn;
        uint32 saves;
        uint40 openedAt;
    }

    struct Holding {
        uint128 shares; // 8 decimals
        uint128 cost; // USDC paid for the shares still held
        int128 realized; // USDC profit booked by sells
        uint128 soldUsdc;
    }

    /// stock token -> Uniswap v3 pool fee tier (0 = not listed)
    mapping(address => uint24) public feeOf;
    address[] public listed;
    mapping(address => Jar) public jars;
    mapping(address => mapping(address => Holding)) public holdings;

    event StockListed(address indexed token, uint24 fee);
    event Saved(address indexed who, uint8 kind, uint64 amount, uint64 balance);
    event Withdrawn(address indexed who, uint64 amount, uint64 balance);
    event GoalSet(address indexed who, uint64 goal, bytes24 name);
    event Bought(address indexed who, address indexed token, uint64 usdcIn, uint128 shares);
    event Sold(address indexed who, address indexed token, uint128 shares, uint64 usdcOut, int128 realized);
    event SharesOut(address indexed who, address indexed token, uint128 shares);

    error NotOwner();
    error ZeroAmount();
    error NotListed();
    error NotEnough();

    constructor(address forwarder, IERC20 usdc_, ISwapRouter02 router_, ClashyProfiles profiles_, address owner_) ERC2771Context(forwarder) {
        usdc = usdc_;
        router = router_;
        profiles = profiles_;
        owner = owner_;
        usdc_.forceApprove(address(router_), type(uint256).max);
    }

    function list(address token, uint24 fee) external {
        if (msg.sender != owner) revert NotOwner();
        if (feeOf[token] == 0) listed.push(token);
        feeOf[token] = fee;
        IERC20(token).forceApprove(address(router), type(uint256).max);
        emit StockListed(token, fee);
    }

    function listedCount() external view returns (uint256) {
        return listed.length;
    }

    function setGoal(uint64 goal, string calldata name) external {
        Jar storage j = _jar(_msgSender());
        j.goal = goal;
        j.goalName = bytes24(bytes(name));
        emit GoalSet(_msgSender(), goal, j.goalName);
    }

    /// Moves USDC from the player's wallet into the jar. `kind` says why (a manual save, a round-up, a share of a win).
    function save(uint64 amount, uint8 kind) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        address me = _msgSender();
        usdc.safeTransferFrom(me, address(this), amount);
        Jar storage j = _jar(me);
        j.balance += amount;
        if (kind == SAVE_ROUNDUP) j.savedRoundup += amount;
        else if (kind == SAVE_WIN) j.savedWins += amount;
        else j.savedManual += amount;
        j.saves++;
        profiles.markActive(me);
        emit Saved(me, kind, amount, j.balance);
    }

    /// The player can always take their savings out.
    function withdraw(uint64 amount) external nonReentrant {
        address me = _msgSender();
        Jar storage j = jars[me];
        if (amount == 0 || amount > j.balance) revert NotEnough();
        j.balance -= amount;
        j.withdrawn += amount;
        usdc.safeTransfer(me, amount);
        emit Withdrawn(me, amount, j.balance);
    }

    /// Buys a listed stock with USDC from the jar at the Uniswap v3 pool, refusing less than `minShares`.
    function invest(address token, uint64 usdcIn, uint128 minShares) external nonReentrant returns (uint128 shares) {
        uint24 fee = feeOf[token];
        if (fee == 0) revert NotListed();
        address me = _msgSender();
        Jar storage j = jars[me];
        if (usdcIn == 0 || usdcIn > j.balance) revert NotEnough();
        j.balance -= usdcIn;
        shares = uint128(router.exactInputSingle(ISwapRouter02.ExactInputSingleParams(address(usdc), token, fee, address(this), usdcIn, minShares, 0)));
        Holding storage h = holdings[me][token];
        h.shares += shares;
        h.cost += usdcIn;
        emit Bought(me, token, usdcIn, shares);
    }

    /// Sells shares back to USDC (into the jar), refusing less than `minUsdc`; books the profit against cost.
    function sell(address token, uint128 shares, uint64 minUsdc) external nonReentrant returns (uint64 out) {
        uint24 fee = feeOf[token];
        if (fee == 0) revert NotListed();
        address me = _msgSender();
        Holding storage h = holdings[me][token];
        if (shares == 0 || shares > h.shares) revert NotEnough();
        uint128 costOut = uint128(uint256(h.cost) * shares / h.shares);
        out = uint64(router.exactInputSingle(ISwapRouter02.ExactInputSingleParams(token, address(usdc), fee, address(this), shares, minUsdc, 0)));
        h.shares -= shares;
        h.cost -= costOut;
        h.realized += int128(uint128(out)) - int128(costOut);
        h.soldUsdc += out;
        jars[me].balance += out;
        emit Sold(me, token, shares, out, int128(uint128(out)) - int128(costOut));
    }

    /// Sends shares to the player's own wallet (their cost basis leaves with them).
    function withdrawShares(address token, uint128 shares) external nonReentrant {
        address me = _msgSender();
        Holding storage h = holdings[me][token];
        if (shares == 0 || shares > h.shares) revert NotEnough();
        h.cost -= uint128(uint256(h.cost) * shares / h.shares);
        h.shares -= shares;
        IERC20(token).safeTransfer(me, shares);
        emit SharesOut(me, token, shares);
    }

    function _jar(address who) private returns (Jar storage j) {
        j = jars[who];
        if (j.openedAt == 0) j.openedAt = uint40(block.timestamp);
    }
}
