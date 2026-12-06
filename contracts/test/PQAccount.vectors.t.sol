// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAccount} from "../src/PQAccount.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

/// @notice `PQAccount` against real Falcon-512 signatures made by `@pqm/pq`: proves the batch
///         encoding and the ERC-1271 digest are identical in TypeScript and Solidity.
contract PQAccountVectorsTest is VectorFixture {
    PQAccount internal account;

    function setUp() public override {
        super.setUp();
        registerSubject();
        address at = vm.parseJsonAddress(json, ".environment.account");
        deployCodeTo("PQAccount.sol:PQAccount", abi.encode(authorizer, subjectId), at);
        account = PQAccount(payable(at));
        vm.deal(at, 1 ether);
    }

    function vectorCalls() internal view returns (PQAccount.Call[] memory c) {
        c = new PQAccount.Call[](2);
        for (uint256 i = 0; i < 2; i++) {
            string memory p = string.concat(".account.calls[", vm.toString(i), "]");
            c[i] = PQAccount.Call(
                vm.parseJsonAddress(json, string.concat(p, ".target")),
                vm.parseUint(vm.parseJsonString(json, string.concat(p, ".value"))),
                vm.parseJsonBytes(json, string.concat(p, ".data"))
            );
        }
    }

    function test_executeWithARealFalconSignature() public {
        PQAccount.Call[] memory c = vectorCalls();
        bytes32 expected = vm.parseJsonBytes32(json, ".account.execute.actionHash");
        assertEq(account.executeActionHash(c), expected);
        bytes memory sig = vm.parseJsonBytes(json, ".account.execute.signature");
        address recipient = c[1].target;
        uint256 before = recipient.balance;
        account.execute(c, 1, sig);
        assertEq(recipient.balance, before + 1);

        vm.expectRevert();
        account.execute(c, 2, sig);
    }

    function test_erc1271WithARealFalconSignature() public {
        bytes32 hash = vm.parseJsonBytes32(json, ".account.erc1271.hash");
        bytes memory sig = vm.parseJsonBytes(json, ".account.erc1271.signature");
        assertEq(account.erc1271Digest(hash), vm.parseJsonBytes32(json, ".account.erc1271.digest"));
        assertEq(account.isValidSignature(hash, sig), bytes4(0x1626ba7e));
        assertEq(account.isValidSignature(hash, tamper(sig, 100)), bytes4(0xffffffff));
    }

    function test_erc1271IsRefusedWhileARecoveryIsPending() public {
        bytes32 hash = vm.parseJsonBytes32(json, ".account.erc1271.hash");
        bytes memory sig = vm.parseJsonBytes(json, ".account.erc1271.signature");
        authorizer.initiateRecovery(
            subjectId,
            vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
            vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash"),
            storeBackupKey(0),
            step("initiateRecovery").signature
        );
        assertEq(account.isValidSignature(hash, sig), bytes4(0xffffffff));
    }
}
