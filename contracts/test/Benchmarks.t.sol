// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQTreasury} from "../src/PQTreasury.sol";
import {MockHtsToken} from "./mocks/MockHtsToken.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

/// @notice Gas benchmarks for every successful operation, measured as separate transactions.
///         Results are written to `snapshots/Benchmarks.json` by
///         `forge test --match-contract Benchmarks --isolate`.
contract Benchmarks is VectorFixture {
    function test_GasLifecycle() public {
        // Raw verifier cost.
        Step memory reg = step("register");
        address pointer = address(bytes20(falconVerifier.setKey(falconKey(0))));
        vm.snapshotGasLastCall("ZKNOX_falcon.setKey");
        falconVerifier.verify(abi.encodePacked(pointer), reg.digest, reg.signature);
        vm.snapshotGasLastCall("ZKNOX_falcon.verify (ERC-7913)");

        authorizer.register(falconKey(0), mldsaCodeHash(0), reg.signature);
        vm.snapshotGasLastCall("PQAuthorizer.register");

        deployTreasury(NATIVE_CAP, TOKEN_CAP);
        PQTreasury treasury = PQTreasury(payable(treasuryAddr));
        deployCodeTo("MockHtsToken.sol:MockHtsToken", tokenAddr);
        MockHtsToken(tokenAddr).mint(treasuryAddr, 1_000 * 1e6);
        vm.deal(treasuryAddr, 1_000 * 1e8);

        Step memory s = step("releaseNative");
        treasury.release(address(0), amount("releaseNative"), s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.release (native)");
        s = step("releaseToken");
        treasury.release(tokenAddr, amount("releaseToken"), s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.release (token)");

        s = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), s.nonce, s.signature);
        vm.snapshotGasLastCall("PQAuthorizer.rotateKey");
        s = step("releaseAfterRotate");
        treasury.release(address(0), amount("releaseNative"), s.nonce, s.signature);

        address backup = address(bytes20(mldsaVerifier.setKey(mldsaExpandedKey(0))));
        vm.snapshotGasLastCall("ZKNOX_dilithium.setKey (expanded ML-DSA-44 key)");
        bytes32 newKeyHash = vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash");
        bytes32 newBackup = vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash");
        authorizer.initiateRecovery(
            subjectId, newKeyHash, newBackup, backup, step("initiateRecovery").signature
        );
        vm.snapshotGasLastCall("PQAuthorizer.initiateRecovery (ML-DSA-44)");
        s = step("cancelRecovery");
        authorizer.cancelRecovery(subjectId, s.nonce, s.signature);
        vm.snapshotGasLastCall("PQAuthorizer.cancelRecovery");
        authorizer.initiateRecovery(
            subjectId, newKeyHash, newBackup, backup, step("reinitiateRecovery").signature
        );
        vm.warp(vm.getBlockTimestamp() + RECOVERY_DELAY);
        authorizer.finalizeRecovery(subjectId, falconKey(2));
        vm.snapshotGasLastCall("PQAuthorizer.finalizeRecovery");

        s = step("releaseAfterRecovery");
        treasury.release(address(0), amount("releaseNative"), s.nonce, s.signature);
        s = step("setOperatingAccount");
        treasury.setOperatingAccount(newOperatingAccount, s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.setOperatingAccount");
        s = step("associateToken");
        treasury.associateToken(tokenAddr, s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.associateToken");

        s = step("raisePayoutCap");
        treasury.setPayoutCap(address(0), uint128(amount("raisedNativeCap")), s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.setPayoutCap (schedule increase)");
        s = step("lowerPayoutCap");
        treasury.setPayoutCap(address(0), uint128(amount("loweredNativeCap")), s.nonce, s.signature);
        vm.snapshotGasLastCall("PQTreasury.setPayoutCap (lower)");
    }
}
