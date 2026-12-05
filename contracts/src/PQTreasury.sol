// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "./PQAuthorizer.sol";
import {IHRC719} from "./interfaces/IHRC719.sol";

/// @title PQTreasury
/// @notice Vault that holds most of the agent's capital. It releases funds only to the agent's
///         operating account, only with the operator's Falcon-512 signature verified by
///         `PQAuthorizer`, and only up to a per-period payout cap for each asset.
/// @dev Built for Hedera's EVM, but chain-agnostic apart from `associateToken`.
///
///      - Native-coin amounts are in the chain's EVM unit; on Hedera that is tinybars.
///      - Tokens are ERC-20 compatible; on Hedera, HTS tokens through their ERC-20 facade.
///      - There is no owner and no admin bypass. Changing the operating account is itself an
///        authorized action.
///      - Payout caps use fixed periods of `PERIOD` seconds (period index
///        `block.timestamp / PERIOD`). Up to twice the cap can therefore leave around a period
///        boundary. An asset without a cap cannot be released at all.
///      - A cap can be lowered at once, but a higher cap takes effect only `CAP_INCREASE_DELAY`
///        seconds after it is signed. A stolen operator key cannot lift the cap and drain the
///        treasury in one step.
contract PQTreasury {
    /// @notice Action type tag for a release.
    bytes32 public constant RELEASE_TAG = keccak256("pqm.treasury.release");
    /// @notice Action type tag for changing the operating account.
    bytes32 public constant SET_OPERATING_ACCOUNT_TAG =
        keccak256("pqm.treasury.setOperatingAccount");
    /// @notice Action type tag for associating a Hedera token.
    bytes32 public constant ASSOCIATE_TAG = keccak256("pqm.treasury.associate");
    /// @notice Action type tag for changing an asset's payout cap.
    bytes32 public constant SET_PAYOUT_CAP_TAG = keccak256("pqm.treasury.setPayoutCap");
    /// @notice Upper bound for `PERIOD` and `CAP_INCREASE_DELAY`.
    uint256 public constant MAX_DURATION = 365 days;
    /// @notice Hedera response code for success.
    uint256 public constant HEDERA_SUCCESS = 22;

    /// @notice Authorizer that verifies the operator's signatures.
    PQAuthorizer public immutable AUTHORIZER;
    /// @notice `PQAuthorizer` subject ID of the operator.
    bytes32 public immutable OPERATOR;
    /// @notice Length of a payout period in seconds.
    uint256 public immutable PERIOD;
    /// @notice Seconds before a signed cap increase takes effect.
    uint256 public immutable CAP_INCREASE_DELAY;

    /// @notice Payout limit state of one asset.
    /// @param cap Most that can be released in one period, unless a pending increase is due.
    /// @param pendingCap Higher cap that takes effect at `pendingEffectiveAt`; 0 if none.
    /// @param spent Amount released in period `periodIndex`.
    /// @param periodIndex Period that `spent` belongs to.
    /// @param pendingEffectiveAt Time from which `pendingCap` applies.
    struct PayoutLimit {
        uint128 cap;
        uint128 pendingCap;
        uint128 spent;
        uint64 periodIndex;
        uint64 pendingEffectiveAt;
    }

    /// @notice The only account that funds can be released to.
    address public operatingAccount;

    /// @dev Payout limit per asset (zero address for the native coin).
    mapping(address token => PayoutLimit) private _limits;

    /// @notice Native coin was deposited.
    event Deposited(address indexed from, uint256 amount);
    /// @notice Funds were released to the operating account.
    /// @param token Token address, or the zero address for the native coin.
    event Released(address indexed token, address indexed to, uint256 amount, uint256 nonce);
    /// @notice The operating account was changed.
    event OperatingAccountChanged(address indexed previous, address indexed current, uint256 nonce);
    /// @notice The treasury was associated with a Hedera token.
    event TokenAssociated(address indexed token, uint256 nonce);
    /// @notice An asset's payout cap changed with immediate effect.
    event PayoutCapChanged(address indexed token, uint256 previous, uint256 current, uint256 nonce);
    /// @notice A payout cap increase was signed and takes effect at `effectiveAt`.
    event PayoutCapIncreaseScheduled(
        address indexed token, uint256 newCap, uint256 effectiveAt, uint256 nonce
    );

    /// @notice An address argument is zero.
    error ZeroAddress();
    /// @notice The operator subject is not registered in the authorizer.
    error OperatorNotRegistered(bytes32 operator);
    /// @notice A native-coin transfer failed.
    error NativeTransferFailed();
    /// @notice A token transfer failed or returned false.
    error TokenTransferFailed(address token);
    /// @notice Hedera token association failed.
    error AssociationFailed(address token, uint256 responseCode);
    /// @notice A release would exceed the asset's payout cap for the current period.
    error PayoutCapExceeded(address token, uint256 requested, uint256 available);
    /// @notice `PERIOD` or `CAP_INCREASE_DELAY` is out of range.
    error InvalidDuration();
    /// @notice The initial cap arrays have different lengths.
    error LengthMismatch();

    /// @param authorizer Shared `PQAuthorizer`.
    /// @param operator Operator's subject ID in `authorizer`.
    /// @param initialOperatingAccount The agent's operating account.
    /// @param period Length of a payout period in seconds (1 to `MAX_DURATION`).
    /// @param capIncreaseDelay Delay before a cap increase applies (0 to `MAX_DURATION`).
    /// @param tokens Assets with an initial cap (zero address for the native coin).
    /// @param caps Initial cap of each asset in `tokens`.
    constructor(
        PQAuthorizer authorizer,
        bytes32 operator,
        address initialOperatingAccount,
        uint256 period,
        uint256 capIncreaseDelay,
        address[] memory tokens,
        uint128[] memory caps
    ) {
        if (address(authorizer) == address(0) || initialOperatingAccount == address(0)) {
            revert ZeroAddress();
        }
        if (authorizer.getSubject(operator).falconKey == address(0)) {
            revert OperatorNotRegistered(operator);
        }
        if (period == 0 || period > MAX_DURATION || capIncreaseDelay > MAX_DURATION) {
            revert InvalidDuration();
        }
        if (tokens.length != caps.length) revert LengthMismatch();
        AUTHORIZER = authorizer;
        OPERATOR = operator;
        PERIOD = period;
        CAP_INCREASE_DELAY = capIncreaseDelay;
        operatingAccount = initialOperatingAccount;
        emit OperatingAccountChanged(address(0), initialOperatingAccount, 0);
        for (uint256 i = 0; i < tokens.length; i++) {
            _limits[tokens[i]].cap = caps[i];
            emit PayoutCapChanged(tokens[i], 0, caps[i], 0);
        }
    }

    /// @notice Accepts native-coin deposits from anyone.
    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    /// @notice Releases funds to the operating account.
    /// @dev The operator signs `keccak256(abi.encode(RELEASE_TAG, token, amount, recipient))` with
    ///      this treasury as consumer. The recipient in the signed action must be the current
    ///      operating account, so a signature cannot redirect funds. The amount must also fit the
    ///      asset's remaining payout cap for the current period, whatever the signature says.
    /// @param token Token address, or the zero address for the native coin.
    /// @param amount Amount in the token's smallest unit (tinybars for HBAR on Hedera).
    /// @param nonce Operator's current `PQAuthorizer` nonce.
    /// @param signature Operator's Falcon signature (ZKNOX ERC-7913 encoding).
    function release(address token, uint256 amount, uint256 nonce, bytes calldata signature)
        external
    {
        address recipient = operatingAccount;
        _consumeAllowance(token, amount);
        AUTHORIZER.authorize(
            OPERATOR, keccak256(abi.encode(RELEASE_TAG, token, amount, recipient)), nonce, signature
        );
        // forge-lint: disable-next-line(reentrancy-events)
        emit Released(token, recipient, amount, nonce); // only prior call: immutable AUTHORIZER

        if (token == address(0)) {
            // forge-lint: disable-next-line(arbitrary-send-eth)
            (bool ok,) = recipient.call{value: amount}(""); // recipient is the stored operating account
            if (!ok) revert NativeTransferFailed();
        } else {
            _safeTransfer(token, recipient, amount);
        }
    }

    /// @notice Changes the operating account.
    /// @param newAccount New operating account.
    /// @param nonce Operator's current `PQAuthorizer` nonce.
    /// @param signature Operator's Falcon signature over the action.
    function setOperatingAccount(address newAccount, uint256 nonce, bytes calldata signature)
        external
    {
        if (newAccount == address(0)) revert ZeroAddress();
        AUTHORIZER.authorize(
            OPERATOR, keccak256(abi.encode(SET_OPERATING_ACCOUNT_TAG, newAccount)), nonce, signature
        );
        address previous = operatingAccount;
        operatingAccount = newAccount;
        // forge-lint: disable-next-line(reentrancy-events)
        emit OperatingAccountChanged(previous, newAccount, nonce); // only prior call: immutable AUTHORIZER
    }

    /// @notice Associates the treasury with a Hedera token so it can hold it (HIP-719).
    /// @dev Authorized so that third parties cannot fill the treasury's association slots.
    /// @param token HTS token address.
    /// @param nonce Operator's current `PQAuthorizer` nonce.
    /// @param signature Operator's Falcon signature over the action.
    function associateToken(address token, uint256 nonce, bytes calldata signature) external {
        if (token == address(0)) revert ZeroAddress();
        AUTHORIZER.authorize(
            OPERATOR, keccak256(abi.encode(ASSOCIATE_TAG, token)), nonce, signature
        );
        // forge-lint: disable-next-line(reentrancy-events)
        emit TokenAssociated(token, nonce); // only prior call: immutable AUTHORIZER

        uint256 responseCode = IHRC719(token).associate();
        if (responseCode != HEDERA_SUCCESS) revert AssociationFailed(token, responseCode);
    }

    /// @notice Changes an asset's payout cap. A lower (or equal) cap applies at once and cancels
    ///         any pending increase. A higher cap applies `CAP_INCREASE_DELAY` seconds later.
    /// @param token Token address, or the zero address for the native coin.
    /// @param newCap New cap per period, in the asset's smallest unit.
    /// @param nonce Operator's current `PQAuthorizer` nonce.
    /// @param signature Operator's Falcon signature over the action.
    function setPayoutCap(address token, uint128 newCap, uint256 nonce, bytes calldata signature)
        external
    {
        AUTHORIZER.authorize(
            OPERATOR, keccak256(abi.encode(SET_PAYOUT_CAP_TAG, token, newCap)), nonce, signature
        );
        PayoutLimit storage limit = _limits[token];
        _applyDueIncrease(limit);
        uint128 previous = limit.cap;
        if (newCap <= previous) {
            limit.cap = newCap;
            limit.pendingCap = 0;
            limit.pendingEffectiveAt = 0;
            // forge-lint: disable-next-line(reentrancy-events)
            emit PayoutCapChanged(token, previous, newCap, nonce); // only prior call: immutable AUTHORIZER
        } else {
            // forge-lint: disable-next-line(unsafe-typecast)
            uint64 effectiveAt = uint64(block.timestamp + CAP_INCREASE_DELAY); // delay <= 365 days
            limit.pendingCap = newCap;
            limit.pendingEffectiveAt = effectiveAt;
            // forge-lint: disable-next-line(reentrancy-events)
            emit PayoutCapIncreaseScheduled(token, newCap, effectiveAt, nonce); // only prior call: immutable AUTHORIZER
        }
    }

    /// @notice Payout limit state of `token` as stored (a due increase may not be applied yet).
    function getPayoutLimit(address token) external view returns (PayoutLimit memory) {
        return _limits[token];
    }

    /// @notice The cap that applies to `token` now, including a pending increase that is due.
    function payoutCap(address token) public view returns (uint256) {
        PayoutLimit memory limit = _limits[token];
        // forge-lint: disable-next-line(block-timestamp)
        if (limit.pendingEffectiveAt != 0 && block.timestamp >= limit.pendingEffectiveAt) {
            // intended delay
            return limit.pendingCap;
        }
        return limit.cap;
    }

    /// @notice How much of `token` can still be released in the current period.
    function availableToRelease(address token) public view returns (uint256) {
        PayoutLimit memory limit = _limits[token];
        // forge-lint: disable-next-line(block-timestamp)
        uint256 spent = limit.periodIndex == _currentPeriod() ? limit.spent : 0; // intended period boundary
        uint256 cap = payoutCap(token);
        return cap > spent ? cap - spent : 0;
    }

    /// @dev Checks `amount` against the remaining cap and records it as spent.
    function _consumeAllowance(address token, uint256 amount) internal {
        uint256 available = availableToRelease(token);
        if (amount > available) revert PayoutCapExceeded(token, amount, available);
        PayoutLimit storage limit = _limits[token];
        _applyDueIncrease(limit);
        uint64 period = _currentPeriod();
        // forge-lint: disable-next-line(block-timestamp)
        if (limit.periodIndex != period) {
            // intended period boundary
            limit.periodIndex = period;
            limit.spent = 0;
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        limit.spent += uint128(amount); // amount <= cap - spent, so it fits in uint128
    }

    /// @dev Moves a pending increase into `cap` once it is due.
    function _applyDueIncrease(PayoutLimit storage limit) private {
        // forge-lint: disable-next-line(block-timestamp)
        if (limit.pendingEffectiveAt != 0 && block.timestamp >= limit.pendingEffectiveAt) {
            // intended delay
            limit.cap = limit.pendingCap;
            limit.pendingCap = 0;
            limit.pendingEffectiveAt = 0;
        }
    }

    function _currentPeriod() private view returns (uint64) {
        // forge-lint: disable-next-line(unsafe-typecast)
        return uint64(block.timestamp / PERIOD); // a timestamp divided by PERIOD >= 1 fits
    }

    /// @dev Transfers `amount` of `token`, accepting tokens that return nothing or `true`.
    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool))) || token.code.length == 0) {
            revert TokenTransferFailed(token);
        }
    }
}
