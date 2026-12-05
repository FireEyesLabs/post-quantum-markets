// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "./PQAuthorizer.sol";
import {IHRC719} from "./interfaces/IHRC719.sol";

/// @title PQTreasury
/// @notice Vault that holds most of the agent's capital. It releases funds only to the agent's
///         operating account, and only with the operator's Falcon-512 signature verified by
///         `PQAuthorizer`.
/// @dev Built for Hedera's EVM, but chain-agnostic apart from `associateToken`.
///
///      - Native-coin amounts are in the chain's EVM unit; on Hedera that is tinybars.
///      - Tokens are ERC-20 compatible; on Hedera, HTS tokens through their ERC-20 facade.
///      - There is no owner and no admin bypass. Changing the operating account is itself an
///        authorized action.
contract PQTreasury {
    /// @notice Action type tag for a release.
    bytes32 public constant RELEASE_TAG = keccak256("pqm.treasury.release");
    /// @notice Action type tag for changing the operating account.
    bytes32 public constant SET_OPERATING_ACCOUNT_TAG =
        keccak256("pqm.treasury.setOperatingAccount");
    /// @notice Action type tag for associating a Hedera token.
    bytes32 public constant ASSOCIATE_TAG = keccak256("pqm.treasury.associate");
    /// @notice Hedera response code for success.
    uint256 public constant HEDERA_SUCCESS = 22;

    /// @notice Authorizer that verifies the operator's signatures.
    PQAuthorizer public immutable AUTHORIZER;
    /// @notice `PQAuthorizer` subject ID of the operator.
    bytes32 public immutable OPERATOR;

    /// @notice The only account that funds can be released to.
    address public operatingAccount;

    /// @notice Native coin was deposited.
    event Deposited(address indexed from, uint256 amount);
    /// @notice Funds were released to the operating account.
    /// @param token Token address, or the zero address for the native coin.
    event Released(address indexed token, address indexed to, uint256 amount, uint256 nonce);
    /// @notice The operating account was changed.
    event OperatingAccountChanged(address indexed previous, address indexed current, uint256 nonce);
    /// @notice The treasury was associated with a Hedera token.
    event TokenAssociated(address indexed token, uint256 nonce);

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

    /// @param authorizer Shared `PQAuthorizer`.
    /// @param operator Operator's subject ID in `authorizer`.
    /// @param initialOperatingAccount The agent's operating account.
    constructor(PQAuthorizer authorizer, bytes32 operator, address initialOperatingAccount) {
        if (address(authorizer) == address(0) || initialOperatingAccount == address(0)) {
            revert ZeroAddress();
        }
        if (authorizer.getSubject(operator).falconKey == address(0)) {
            revert OperatorNotRegistered(operator);
        }
        AUTHORIZER = authorizer;
        OPERATOR = operator;
        operatingAccount = initialOperatingAccount;
        emit OperatingAccountChanged(address(0), initialOperatingAccount, 0);
    }

    /// @notice Accepts native-coin deposits from anyone.
    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    /// @notice Releases funds to the operating account.
    /// @dev The operator signs `keccak256(abi.encode(RELEASE_TAG, token, amount, recipient))` with
    ///      this treasury as consumer. The recipient in the signed action must be the current
    ///      operating account, so a signature cannot redirect funds.
    /// @param token Token address, or the zero address for the native coin.
    /// @param amount Amount in the token's smallest unit (tinybars for HBAR on Hedera).
    /// @param nonce Operator's current `PQAuthorizer` nonce.
    /// @param signature Operator's Falcon signature (ZKNOX ERC-7913 encoding).
    function release(address token, uint256 amount, uint256 nonce, bytes calldata signature)
        external
    {
        address recipient = operatingAccount;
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

    /// @dev Transfers `amount` of `token`, accepting tokens that return nothing or `true`.
    function _safeTransfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) =
            token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool))) || token.code.length == 0) {
            revert TokenTransferFailed(token);
        }
    }
}
