// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAccount, PQAccountFactory} from "../PQAccount.sol";

/// @notice The parts of an ENSv2 registry the migrator uses.
interface IENSv2TokenRegistry {
    function ownerOf(uint256 tokenId) external view returns (address);
    function safeTransferFrom(
        address from,
        address to,
        uint256 id,
        uint256 value,
        bytes calldata data
    ) external;
}

/// @title PQNameMigrator
/// @notice Moves an ENSv2 name from its current holder into a `PQAccount` (brief §7.1).
/// @dev The move needs two signatures over the same EIP-712 statement, so it is bound to both
///      the old key and the new post-quantum key:
///
///      - the holder's (ECDSA, or ERC-1271 for a contract holder), which says which account the
///        name may go to and until when;
///      - the post-quantum key's, checked through the target account's ERC-1271, which proves
///        the account's key accepts the name.
///
///      The holder first approves this contract as an operator on the registry
///      (`setApprovalForAll`). Anyone can then submit the two signatures. The transfer uses
///      `safeTransferFrom`: ENSv2 allows it only when the holder is the sole holder of the
///      roles that control the name, so nobody else keeps control after the move. Each statement
///      can be used once.
///
///      ENSv2 gives a name a new token ID whenever its roles change. A statement names the token
///      ID, so a role change after signing invalidates it (`NotHolder`), and the holder signs
///      again. The `.eth` registry on Sepolia is emancipated, so safe transfers out of it work.
contract PQNameMigrator {
    bytes32 public constant MIGRATION_TYPEHASH = keccak256(
        "Migration(address registry,uint256 tokenId,address holder,address account,uint256 deadline)"
    );
    bytes32 internal constant DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    /// @dev Upper bound of a non-malleable ECDSA `s` (EIP-2).
    uint256 internal constant HALF_ORDER =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    /// @notice Only accounts from this factory can receive names.
    PQAccountFactory public immutable FACTORY;

    /// @notice Statements already used.
    mapping(bytes32 digest => bool) public used;

    event Migrated(
        address indexed registry, uint256 indexed tokenId, address indexed holder, address account
    );

    error Expired();
    error NotAPQAccount(address account);
    error NotHolder(address holder);
    error AlreadyUsed();
    error BadHolderSignature();
    error BadPQSignature();

    constructor(PQAccountFactory factory) {
        FACTORY = factory;
    }

    /// @notice The EIP-712 digest both keys sign.
    function migrationDigest(
        address registry,
        uint256 tokenId,
        address holder,
        address account,
        uint256 deadline
    ) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                DOMAIN_TYPEHASH,
                keccak256("PQNameMigrator"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
        bytes32 structHash =
            keccak256(abi.encode(MIGRATION_TYPEHASH, registry, tokenId, holder, account, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    /// @notice Moves `tokenId` from `holder` to `account`.
    /// @param holderSignature The holder's signature: 65-byte ECDSA, or anything its ERC-1271
    ///        accepts if the holder is a contract.
    /// @param pqSignature The account's post-quantum signature, checked by its ERC-1271.
    function migrate(
        IENSv2TokenRegistry registry,
        uint256 tokenId,
        address holder,
        PQAccount account,
        uint256 deadline,
        bytes calldata holderSignature,
        bytes calldata pqSignature
    ) external {
        // A deadline in hours; validator skew of seconds does not matter.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > deadline) revert Expired();
        if (!FACTORY.isAccount(address(account))) revert NotAPQAccount(address(account));
        if (registry.ownerOf(tokenId) != holder) revert NotHolder(holder);
        bytes32 digest =
            migrationDigest(address(registry), tokenId, holder, address(account), deadline);
        if (used[digest]) revert AlreadyUsed();
        if (!_validHolderSignature(holder, digest, holderSignature)) revert BadHolderSignature();
        if (account.isValidSignature(digest, pqSignature) != ERC1271_MAGIC) {
            revert BadPQSignature();
        }
        used[digest] = true;
        registry.safeTransferFrom(holder, address(account), tokenId, 1, "");
        // forge-lint: disable-next-line(reentrancy-events)
        emit Migrated(address(registry), tokenId, holder, address(account)); // statement already marked used
    }

    function _validHolderSignature(address holder, bytes32 digest, bytes calldata signature)
        private
        view
        returns (bool)
    {
        if (holder.code.length > 0) {
            (bool ok, bytes memory ret) =
                holder.staticcall(abi.encodeWithSelector(ERC1271_MAGIC, digest, signature));
            return ok && ret.length >= 32 && abi.decode(ret, (bytes4)) == ERC1271_MAGIC;
        }
        if (signature.length != 65) return false;
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_ORDER) return false;
        address signer = ecrecover(digest, v, r, s);
        return signer != address(0) && signer == holder;
    }
}
