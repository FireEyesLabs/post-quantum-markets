// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

import {PQAccount, PQAccountFactory} from "../src/PQAccount.sol";
import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {MockFalconVerifier} from "./mocks/MockFalconVerifier.sol";

contract Target {
    uint256 public value;
    uint256 public received;

    function set(uint256 v) external payable {
        value = v;
        received += msg.value;
    }

    function fail() external pure {
        revert("nope");
    }
}

contract PQAccountTest is Test {
    MockFalconVerifier internal verifier;
    PQAuthorizer internal authorizer;
    PQAccountFactory internal factory;
    PQAccount internal account;
    Target internal target;
    bytes32 internal subject;
    bytes internal falconKey = hex"0123456789";
    bytes internal keyPointer;

    function setUp() public {
        verifier = new MockFalconVerifier();
        authorizer = new PQAuthorizer(
            IPQVerifier(address(verifier)), IPQVerifier(address(verifier)), 2 days
        );
        keyPointer = verifier.setKey(falconKey);
        bytes32 backup = keccak256("backup");
        bytes32 id = keccak256(abi.encode(keccak256(falconKey), backup));
        bytes32 action =
            keccak256(abi.encode(authorizer.REGISTER_TAG(), keccak256(falconKey), backup));
        subject = authorizer.register(
            falconKey,
            backup,
            verifier.sign(
                keyPointer, authorizer.authorizationDigest(address(authorizer), id, action, 0)
            )
        );
        factory = new PQAccountFactory(authorizer);
        account = factory.create(subject, bytes32(0));
        target = new Target();
        vm.deal(address(account), 1 ether);
    }

    function calls(uint256 v, uint256 wei_) internal view returns (PQAccount.Call[] memory c) {
        c = new PQAccount.Call[](2);
        c[0] = PQAccount.Call(address(target), wei_, abi.encodeCall(Target.set, (v)));
        c[1] = PQAccount.Call(address(target), 0, abi.encodeCall(Target.set, (v + 1)));
    }

    function sign(PQAccount acct, PQAccount.Call[] memory c, uint256 nonce)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = authorizer.authorizationDigest(
            address(acct), subject, keccak256(abi.encode(acct.EXECUTE_TAG(), c)), nonce
        );
        return verifier.sign(keyPointer, digest);
    }

    function test_executesASignedBatchRelayedByAnyone() public {
        PQAccount.Call[] memory c = calls(7, 0.25 ether);
        bytes memory sig = sign(account, c, 1);
        vm.prank(address(0xBEEF));
        bytes[] memory results = account.execute(c, 1, sig);
        assertEq(results.length, 2);
        assertEq(target.value(), 8);
        assertEq(target.received(), 0.25 ether);
        assertEq(authorizer.getSubject(subject).nonce, 2);
    }

    function test_actionHashMatchesTheContract() public view {
        PQAccount.Call[] memory c = calls(1, 0);
        assertEq(account.executeActionHash(c), keccak256(abi.encode(account.EXECUTE_TAG(), c)));
    }

    function test_refusesReplayWrongNonceAndTampering() public {
        PQAccount.Call[] memory c = calls(1, 0);
        bytes memory sig = sign(account, c, 1);
        account.execute(c, 1, sig);
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.InvalidNonce.selector, subject, 2, 1));
        account.execute(c, 1, sig);

        bytes memory wrongNonce = sign(account, c, 3);
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.InvalidNonce.selector, subject, 2, 3));
        account.execute(c, 3, wrongNonce);

        // A signature for one batch does not authorize another.
        bytes memory forOther = sign(account, calls(99, 0), 2);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        account.execute(c, 2, forOther);
    }

    function test_signatureIsBoundToOneAccount() public {
        PQAccount other = factory.create(subject, bytes32(uint256(1)));
        PQAccount.Call[] memory c = calls(1, 0);
        bytes memory sig = sign(account, c, 1);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        other.execute(c, 1, sig);
    }

    function test_aFailingCallRevertsTheWholeBatch() public {
        PQAccount.Call[] memory c = new PQAccount.Call[](2);
        c[0] = PQAccount.Call(address(target), 0, abi.encodeCall(Target.set, (5)));
        c[1] = PQAccount.Call(address(target), 0, abi.encodeCall(Target.fail, ()));
        bytes memory sig = sign(account, c, 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                PQAccount.CallFailed.selector, 1, abi.encodeWithSignature("Error(string)", "nope")
            )
        );
        account.execute(c, 1, sig);
        assertEq(target.value(), 0);
        assertEq(authorizer.getSubject(subject).nonce, 1);
    }

    function test_refusesAnEmptyBatch() public {
        PQAccount.Call[] memory c = new PQAccount.Call[](0);
        vm.expectRevert(PQAccount.EmptyBatch.selector);
        account.execute(c, 1, "");
    }

    function test_erc1271() public view {
        bytes32 hash = keccak256("message");
        bytes memory sig = verifier.sign(keyPointer, account.erc1271Digest(hash));
        assertEq(account.isValidSignature(hash, sig), bytes4(0x1626ba7e));
        assertEq(account.isValidSignature(keccak256("other"), sig), bytes4(0xffffffff));
        // The raw hash, without the account binding, is not accepted.
        assertEq(
            account.isValidSignature(hash, verifier.sign(keyPointer, hash)), bytes4(0xffffffff)
        );
        assertEq(account.isValidSignature(hash, hex"00"), bytes4(0xffffffff));
    }

    function test_erc1271SignatureIsBoundToOneAccountAndChain() public {
        PQAccount other = factory.create(subject, bytes32(uint256(1)));
        bytes32 hash = keccak256("message");
        bytes memory sig = verifier.sign(keyPointer, account.erc1271Digest(hash));
        assertEq(other.isValidSignature(hash, sig), bytes4(0xffffffff));
        vm.chainId(block.chainid + 1);
        assertEq(account.isValidSignature(hash, sig), bytes4(0xffffffff));
    }

    function test_factoryPredictsAndRecords() public {
        bytes32 salt = keccak256("scout");
        address predicted = factory.predict(subject, salt);
        assertFalse(factory.isAccount(predicted));
        PQAccount created = factory.create(subject, salt);
        assertEq(address(created), predicted);
        assertTrue(factory.isAccount(predicted));
        assertEq(created.SUBJECT(), subject);
        assertEq(address(created.AUTHORIZER()), address(authorizer));
        assertFalse(factory.isAccount(address(target)));
    }

    function test_refusesAnUnknownSubject() public {
        vm.expectRevert(
            abi.encodeWithSelector(PQAccount.UnknownSubject.selector, bytes32(uint256(1)))
        );
        factory.create(bytes32(uint256(1)), bytes32(0));
    }

    function test_receivesTokensAndEth() public {
        assertEq(
            account.onERC1155Received(address(0), address(0), 1, 1, ""),
            account.onERC1155Received.selector
        );
        uint256[] memory none = new uint256[](0);
        assertEq(
            account.onERC1155BatchReceived(address(0), address(0), none, none, ""),
            account.onERC1155BatchReceived.selector
        );
        assertEq(
            account.onERC721Received(address(0), address(0), 1, ""),
            account.onERC721Received.selector
        );
        assertTrue(account.supportsInterface(0x4e2312e0));
        assertTrue(account.supportsInterface(0x150b7a02));
        assertTrue(account.supportsInterface(0x01ffc9a7));
        assertFalse(account.supportsInterface(0xffffffff));
        (bool ok,) = address(account).call{value: 1}("");
        assertTrue(ok);
    }
}
