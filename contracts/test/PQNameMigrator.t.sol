// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

import {PQAccount, PQAccountFactory} from "../src/PQAccount.sol";
import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {IENSv2TokenRegistry, PQNameMigrator} from "../src/ens/PQNameMigrator.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {MockFalconVerifier} from "./mocks/MockFalconVerifier.sol";

interface IERC1155Receiver {
    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        returns (bytes4);
}

/// @notice The ERC-1155 transfer rules the migrator relies on: an operator may move a token,
///         and a contract recipient must accept it.
contract MockNameToken is IENSv2TokenRegistry {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function setApprovalForAll(address operator, bool approved) external {
        isApprovedForAll[msg.sender][operator] = approved;
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256, bytes calldata data)
        external
    {
        require(from == msg.sender || isApprovedForAll[from][msg.sender], "not approved");
        require(ownerOf[id] == from, "not owner");
        ownerOf[id] = to;
        if (to.code.length > 0) {
            require(
                IERC1155Receiver(to).onERC1155Received(msg.sender, from, id, 1, data)
                    == IERC1155Receiver.onERC1155Received.selector,
                "rejected"
            );
        }
    }
}

/// @notice A contract wallet that accepts one pre-approved hash (ERC-1271).
contract MockWallet {
    bytes32 public approvedHash;

    function approveHash(bytes32 h) external {
        approvedHash = h;
    }

    function setApproval(MockNameToken token, address operator) external {
        token.setApprovalForAll(operator, true);
    }

    function isValidSignature(bytes32 h, bytes calldata) external view returns (bytes4) {
        return h == approvedHash ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract PQNameMigratorTest is Test {
    MockFalconVerifier internal verifier;
    PQAuthorizer internal authorizer;
    PQAccountFactory internal factory;
    PQAccount internal account;
    PQNameMigrator internal migrator;
    MockNameToken internal registry;
    bytes internal keyPointer;

    uint256 internal holderKey = 0xA11CE;
    address internal holder;
    uint256 internal constant NAME = uint256(keccak256("fleet"));
    uint256 internal deadline;

    function setUp() public {
        verifier = new MockFalconVerifier();
        authorizer = new PQAuthorizer(
            IPQVerifier(address(verifier)), IPQVerifier(address(verifier)), 2 days
        );
        bytes memory falconKey = hex"0123456789";
        keyPointer = verifier.setKey(falconKey);
        bytes32 backup = keccak256("backup");
        bytes32 id = keccak256(abi.encode(keccak256(falconKey), backup));
        bytes32 action =
            keccak256(abi.encode(authorizer.REGISTER_TAG(), keccak256(falconKey), backup));
        bytes32 subject = authorizer.register(
            falconKey,
            backup,
            verifier.sign(
                keyPointer, authorizer.authorizationDigest(address(authorizer), id, action, 0)
            )
        );
        factory = new PQAccountFactory(authorizer);
        account = factory.create(subject, bytes32(0));
        migrator = new PQNameMigrator(factory);
        registry = new MockNameToken();
        holder = vm.addr(holderKey);
        registry.mint(holder, NAME);
        vm.prank(holder);
        registry.setApprovalForAll(address(migrator), true);
        deadline = block.timestamp + 1 hours;
    }

    function digest(address from, address to) internal view returns (bytes32) {
        return migrator.migrationDigest(address(registry), NAME, from, to, deadline);
    }

    function holderSig(bytes32 d) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(holderKey, d);
        return abi.encodePacked(r, s, v);
    }

    function pqSig(PQAccount acct, bytes32 d) internal view returns (bytes memory) {
        return verifier.sign(keyPointer, acct.erc1271Digest(d));
    }

    function migrate(address from, PQAccount to, bytes memory hs, bytes memory ps) internal {
        migrator.migrate(registry, NAME, from, to, deadline, hs, ps);
    }

    function test_movesTheNameWithBothSignaturesRelayedByAnyone() public {
        bytes32 d = digest(holder, address(account));
        vm.expectEmit(address(migrator));
        emit PQNameMigrator.Migrated(address(registry), NAME, holder, address(account));
        vm.prank(address(0xBEEF));
        migrate(holder, account, holderSig(d), pqSig(account, d));
        assertEq(registry.ownerOf(NAME), address(account));
        assertTrue(migrator.used(d));
    }

    function test_refusesWithoutTheHoldersSignature() public {
        bytes32 d = digest(holder, address(account));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xB0B, d);
        bytes memory ps = pqSig(account, d);
        vm.expectRevert(PQNameMigrator.BadHolderSignature.selector);
        migrate(holder, account, abi.encodePacked(r, s, v), ps);
    }

    function test_refusesAHighSSignature() public {
        bytes32 d = digest(holder, address(account));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(holderKey, d);
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory flipped = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? 28 : 27);
        bytes memory ps = pqSig(account, d);
        vm.expectRevert(PQNameMigrator.BadHolderSignature.selector);
        migrate(holder, account, flipped, ps);
    }

    function test_refusesWithoutThePQSignature() public {
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        // A signature over the raw digest, not the account-bound one.
        bytes memory wrong = verifier.sign(keyPointer, d);
        vm.expectRevert(PQNameMigrator.BadPQSignature.selector);
        migrate(holder, account, hs, wrong);
    }

    function test_refusesAnAccountFromElsewhere() public {
        PQAccount stray = new PQAccount(authorizer, account.SUBJECT());
        bytes32 d = digest(holder, address(stray));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(stray, d);
        vm.expectRevert(abi.encodeWithSelector(PQNameMigrator.NotAPQAccount.selector, stray));
        migrate(holder, stray, hs, ps);
    }

    function test_statementIsBoundToTheAccount() public {
        PQAccount other = factory.create(account.SUBJECT(), bytes32(uint256(1)));
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(other, d);
        // The holder agreed to `account`, not `other`.
        vm.expectRevert(PQNameMigrator.BadHolderSignature.selector);
        migrate(holder, other, hs, ps);
    }

    function test_refusesAfterTheDeadline() public {
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(account, d);
        vm.warp(deadline + 1);
        vm.expectRevert(PQNameMigrator.Expired.selector);
        migrate(holder, account, hs, ps);
    }

    function test_refusesWhenTheHolderNoLongerHoldsTheName() public {
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(account, d);
        vm.prank(holder);
        registry.safeTransferFrom(holder, address(0xCAFE), NAME, 1, "");
        vm.expectRevert(abi.encodeWithSelector(PQNameMigrator.NotHolder.selector, holder));
        migrate(holder, account, hs, ps);
    }

    function test_aStatementCannotBeReplayed() public {
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(account, d);
        migrate(holder, account, hs, ps);
        // Give the name back to the holder: the old statement must not move it again.
        vm.prank(address(account));
        registry.safeTransferFrom(address(account), holder, NAME, 1, "");
        vm.expectRevert(PQNameMigrator.AlreadyUsed.selector);
        migrate(holder, account, hs, ps);
    }

    function test_refusesWhileARecoveryIsPending() public {
        bytes32 d = digest(holder, address(account));
        bytes memory hs = holderSig(d);
        bytes memory ps = pqSig(account, d);
        PQAuthorizer.PendingRecovery memory pending;
        pending.executableAt = uint64(block.timestamp + 1 days);
        vm.mockCall(
            address(authorizer),
            abi.encodeCall(PQAuthorizer.getPendingRecovery, (account.SUBJECT())),
            abi.encode(pending)
        );
        vm.expectRevert(PQNameMigrator.BadPQSignature.selector);
        migrate(holder, account, hs, ps);
    }

    function test_acceptsAContractHolderThroughERC1271() public {
        MockWallet wallet = new MockWallet();
        uint256 id = uint256(keccak256("wallet-name"));
        registry.mint(address(wallet), id);
        wallet.setApproval(registry, address(migrator));
        bytes32 d = migrator.migrationDigest(
            address(registry), id, address(wallet), address(account), deadline
        );
        bytes memory ps = pqSig(account, d);
        vm.expectRevert(PQNameMigrator.BadHolderSignature.selector);
        migrator.migrate(registry, id, address(wallet), account, deadline, "", ps);
        wallet.approveHash(d);
        migrator.migrate(registry, id, address(wallet), account, deadline, "", ps);
        assertEq(registry.ownerOf(id), address(account));
    }

    function test_digestIsBoundToChainAndMigrator() public {
        bytes32 d = digest(holder, address(account));
        PQNameMigrator twin = new PQNameMigrator(factory);
        assertTrue(
            twin.migrationDigest(address(registry), NAME, holder, address(account), deadline) != d
        );
        vm.chainId(block.chainid + 1);
        assertTrue(digest(holder, address(account)) != d);
    }
}
