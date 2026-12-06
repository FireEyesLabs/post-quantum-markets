// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "./PQAuthorizer.sol";
import {IPQVerifier} from "./interfaces/IPQVerifier.sol";

/// @title PQAccount
/// @notice A smart account controlled by a post-quantum key. It executes calls only with a
///         Falcon-512 authorization from its `PQAuthorizer` subject, which anyone may relay.
/// @dev Built to own ENSv2 names (brief §7.1): it accepts ERC-1155 and ERC-721 tokens and answers
///      ERC-1271 with Falcon signatures. It has no ECDSA owner and no admin. Its key can be rotated
///      or recovered only through the subject in `PQAuthorizer`.
///
///      - `execute` takes a batch of calls, so one signature (one Falcon verification, about
///        3.7M gas) covers a whole sequence such as "create a resolver, set its records".
///      - The signed action is `keccak256(abi.encode(EXECUTE_TAG, calls))`, and the authorizer
///        binds it to the chain, this account, the subject and the subject's nonce.
///      - While a recovery of the subject is pending, ERC-1271 signatures are refused: a recovery
///        means the primary key may be compromised. `execute` still works, because the primary
///        key must be able to cancel a malicious recovery through the authorizer.
contract PQAccount {
    /// @notice Action type tag for a batch of calls.
    bytes32 public constant EXECUTE_TAG = keccak256("pqm.account.execute");
    /// @notice Tag bound into the digest an ERC-1271 signature covers.
    bytes32 public constant ERC1271_TAG = keccak256("pqm.account.erc1271");

    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    bytes4 internal constant ERC1271_INVALID = 0xffffffff;

    /// @notice Authorizer holding the subject's keys.
    PQAuthorizer public immutable AUTHORIZER;
    /// @notice Subject whose Falcon key controls this account.
    bytes32 public immutable SUBJECT;

    /// @notice One call in a batch.
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    event Executed(uint256 indexed nonce, uint256 calls);

    error ZeroAddress();
    error UnknownSubject(bytes32 subjectId);
    error EmptyBatch();
    /// @param index Position of the failing call in the batch.
    /// @param reason The callee's revert data.
    error CallFailed(uint256 index, bytes reason);

    /// @param authorizer The `PQAuthorizer` on this chain.
    /// @param subjectId A registered subject.
    constructor(PQAuthorizer authorizer, bytes32 subjectId) {
        if (address(authorizer) == address(0)) revert ZeroAddress();
        if (authorizer.getSubject(subjectId).falconKey == address(0)) {
            revert UnknownSubject(subjectId);
        }
        AUTHORIZER = authorizer;
        SUBJECT = subjectId;
    }

    /// @notice Executes `calls` in order, after the subject's Falcon key authorizes the batch.
    /// @dev Reverts as a whole if any call fails. Anyone can relay a signed batch.
    /// @param calls The batch.
    /// @param nonce The subject's current nonce in `AUTHORIZER`.
    /// @param signature Falcon signature over the authorization digest for this batch.
    /// @return results Each call's return data.
    function execute(Call[] calldata calls, uint256 nonce, bytes calldata signature)
        external
        payable
        returns (bytes[] memory results)
    {
        if (calls.length == 0) revert EmptyBatch();
        AUTHORIZER.authorize(SUBJECT, executeActionHash(calls), nonce, signature);
        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; ++i) {
            Call calldata c = calls[i];
            // The whole point of the account: the subject's key chose these targets and values.
            // forge-lint: disable-next-line(arbitrary-send-eth, calls-loop)
            (bool ok, bytes memory ret) = c.target.call{value: c.value}(c.data);
            // A batch is all or nothing.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (!ok) revert CallFailed(i, ret);
            results[i] = ret;
        }
        // forge-lint: disable-next-line(reentrancy-events)
        emit Executed(nonce, calls.length); // the batch itself is authorized; nonce already consumed
    }

    /// @notice The action hash the subject signs for a batch.
    /// @param calls The batch.
    /// @return `keccak256(abi.encode(EXECUTE_TAG, calls))`.
    function executeActionHash(Call[] calldata calls) public pure returns (bytes32) {
        return keccak256(abi.encode(EXECUTE_TAG, calls));
    }

    /// @notice ERC-1271: whether `signature` is the subject's Falcon signature over `hash` for
    ///         this account.
    /// @dev The key signs `keccak256(abi.encode(ERC1271_TAG, chainid, this account, hash))`, so a
    ///      signature is valid for one account on one chain only. Signatures are refused while a
    ///      recovery of the subject is pending.
    /// @param hash The message hash, as computed by the caller (usually an EIP-712 digest).
    /// @param signature Falcon signature (ZKNOX ERC-7913 encoding).
    /// @return `0x1626ba7e` if valid, `0xffffffff` otherwise.
    function isValidSignature(bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4)
    {
        if (AUTHORIZER.getPendingRecovery(SUBJECT).executableAt != 0) {
            return ERC1271_INVALID;
        }
        if (signature.length != AUTHORIZER.FALCON_SIGNATURE_LENGTH()) return ERC1271_INVALID;
        address key = AUTHORIZER.getSubject(SUBJECT).falconKey;
        IPQVerifier verifier = AUTHORIZER.FALCON_VERIFIER();
        try verifier.verify(abi.encodePacked(key), erc1271Digest(hash), signature) returns (
            bytes4 magic
        ) {
            return magic == IPQVerifier.verify.selector ? ERC1271_MAGIC : ERC1271_INVALID;
        } catch {
            return ERC1271_INVALID;
        }
    }

    /// @notice The digest the subject signs for an ERC-1271 signature over `hash`.
    /// @param hash The message hash.
    /// @return The digest.
    function erc1271Digest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode(ERC1271_TAG, block.chainid, address(this), hash));
    }

    // ---------------------------------------------------------------------------------------
    // Token receivers (ENSv2 names are ERC-1155 tokens)
    // ---------------------------------------------------------------------------------------

    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(
        address,
        address,
        uint256[] calldata,
        uint256[] calldata,
        bytes calldata
    ) external pure returns (bytes4) {
        return this.onERC1155BatchReceived.selector;
    }

    function onERC721Received(address, address, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return this.onERC721Received.selector;
    }

    /// @notice ERC-165: ERC-165 itself and the ERC-1155 and ERC-721 receivers.
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 // ERC-165
            || interfaceId == 0x4e2312e0 // ERC-1155 receiver
            || interfaceId == 0x150b7a02; // ERC-721 receiver
    }

    /// @notice Accepts the native coin, for gas refunds and payments made by `execute`.
    receive() external payable {}
}

/// @title PQAccountFactory
/// @notice Deploys `PQAccount`s with CREATE2 and records them, so other contracts (such as
///         `QuantumSafeCheck`) can tell a real `PQAccount` from a contract that only claims to be
///         one.
contract PQAccountFactory {
    /// @notice Authorizer every account from this factory uses.
    PQAuthorizer public immutable AUTHORIZER;

    /// @notice Whether an address is a `PQAccount` deployed by this factory.
    mapping(address account => bool) public isAccount;

    event AccountCreated(address indexed account, bytes32 indexed subjectId, bytes32 salt);

    error ZeroAddress();

    constructor(PQAuthorizer authorizer) {
        if (address(authorizer) == address(0)) revert ZeroAddress();
        AUTHORIZER = authorizer;
    }

    /// @notice Deploys an account for `subjectId`. Anyone may call it; the account is controlled
    ///         only by the subject's key.
    /// @param subjectId A registered subject.
    /// @param salt CREATE2 salt, so one subject can control several accounts.
    /// @return account The new account.
    function create(bytes32 subjectId, bytes32 salt) external returns (PQAccount account) {
        account = new PQAccount{salt: _salt(subjectId, salt)}(AUTHORIZER, subjectId);
        isAccount[address(account)] = true;
        // forge-lint: disable-next-line(reentrancy-events)
        emit AccountCreated(address(account), subjectId, salt); // only call: the new account's constructor
    }

    /// @notice The address `create(subjectId, salt)` deploys to.
    function predict(bytes32 subjectId, bytes32 salt) external view returns (address) {
        // Standard CREATE2 init code: creation code followed by the ABI-encoded arguments.
        bytes memory initCode =
            bytes.concat(type(PQAccount).creationCode, abi.encode(AUTHORIZER, subjectId));
        bytes32 initCodeHash = keccak256(initCode);
        return address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(
                            bytes1(0xff), address(this), _salt(subjectId, salt), initCodeHash
                        )
                    )
                )
            )
        );
    }

    function _salt(bytes32 subjectId, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(subjectId, salt));
    }
}
