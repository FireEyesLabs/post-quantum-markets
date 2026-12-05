// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

contract PQAuthorizerTest is VectorFixture {
    // ---------------------------------------------------------------- construction

    function test_RevertWhen_DelayTooLong() public {
        uint256 delay = authorizer.MAX_RECOVERY_DELAY() + 1;
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.RecoveryDelayTooLong.selector, delay));
        new PQAuthorizer(falconVerifier, mldsaVerifier, delay);
    }

    function test_RevertWhen_ZeroVerifier() public {
        vm.expectRevert(PQAuthorizer.ZeroAddress.selector);
        new PQAuthorizer(IPQVerifier(address(0)), mldsaVerifier, 1 days);
    }

    // ---------------------------------------------------------------- encoding

    /// @notice The on-chain digest equals the digest computed by `@pqm/pq` for every step.
    function test_DigestMatchesOffchainEncoding() public view {
        string[11] memory names = [
            "register",
            "releaseNative",
            "releaseToken",
            "rotateKey",
            "releaseAfterRotate",
            "initiateRecovery",
            "cancelRecovery",
            "reinitiateRecovery",
            "releaseAfterRecovery",
            "setOperatingAccount",
            "associateToken"
        ];
        for (uint256 i = 0; i < names.length; i++) {
            Step memory s = step(names[i]);
            assertEq(
                authorizer.authorizationDigest(s.consumer, subjectId, s.actionHash, s.nonce),
                s.digest,
                names[i]
            );
        }
    }

    // ---------------------------------------------------------------- registration

    function test_Register() public {
        vm.expectEmit(authorizerAddr);
        emit PQAuthorizer.SubjectRegistered(
            subjectId,
            vm.computeCreateAddress(address(falconVerifier), vm.getNonce(address(falconVerifier))),
            keccak256(falconKey(0)),
            mldsaCodeHash(0)
        );
        assertEq(registerSubject(), subjectId);

        PQAuthorizer.Subject memory s = authorizer.getSubject(subjectId);
        assertEq(s.nonce, 1);
        assertEq(s.recoveryNonce, 0);
        assertEq(s.backupKeyCodeHash, mldsaCodeHash(0));
        // The SSTORE2 code hash computed off-chain matches the deployed key pointer.
        assertEq(s.falconKey.codehash, falconKeyCodeHash(0));
    }

    function test_RevertWhen_RegisterTwice() public {
        registerSubject();
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.SubjectExists.selector, subjectId));
        registerSubject();
    }

    function test_RevertWhen_RegisterWithoutPossession() public {
        // A valid signature, but for a different action (not the register proof).
        bytes memory sig = step("releaseNative").signature;
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.register(falconKey(0), mldsaCodeHash(0), sig);
    }

    function test_RevertWhen_RegisterOtherKeyWithProof() public {
        // Key 0's proof of possession does not register key 1.
        bytes memory sig = step("register").signature;
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.register(falconKey(1), mldsaCodeHash(0), sig);
    }

    function test_RevertWhen_RegisterZeroBackup() public {
        bytes memory sig = step("register").signature;
        vm.expectRevert(PQAuthorizer.ZeroBackupKey.selector);
        authorizer.register(falconKey(0), bytes32(0), sig);
    }

    function test_RevertWhen_RegisterMalformedKey() public {
        bytes memory sig = step("register").signature;
        vm.expectRevert(PQAuthorizer.InvalidKey.selector);
        authorizer.register(hex"1234", mldsaCodeHash(0), sig);
    }

    // ---------------------------------------------------------------- authorization

    function test_Authorize() public {
        registerSubject();
        Step memory s = step("releaseNative");
        vm.expectEmit(authorizerAddr);
        emit PQAuthorizer.Authorized(subjectId, s.consumer, s.actionHash, s.nonce);
        authorizeStep(s);
        assertEq(authorizer.getSubject(subjectId).nonce, 2);
    }

    function test_RevertWhen_Replayed() public {
        registerSubject();
        Step memory s = step("releaseNative");
        authorizeStep(s);
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.InvalidNonce.selector, subjectId, 2, 1));
        authorizeStep(s);
    }

    function test_RevertWhen_WrongConsumer() public {
        registerSubject();
        Step memory s = step("releaseNative");
        vm.prank(address(0xBEEF));
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, s.signature);
    }

    function test_RevertWhen_WrongChain() public {
        registerSubject();
        vm.chainId(295);
        Step memory s = step("releaseNative");
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, s.signature);
    }

    function test_RevertWhen_WrongAuthorizerInstance() public {
        // The same signature is rejected by another authorizer on the same chain.
        PQAuthorizer other = new PQAuthorizer(falconVerifier, mldsaVerifier, RECOVERY_DELAY);
        Step memory reg = step("register");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        other.register(falconKey(0), mldsaCodeHash(0), reg.signature);
    }

    function test_RevertWhen_TamperedSignature() public {
        registerSubject();
        Step memory s = step("releaseNative");
        bytes memory bad = tamper(s.signature, 100);
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, bad);
    }

    function test_RevertWhen_TamperedSalt() public {
        registerSubject();
        Step memory s = step("releaseNative");
        bytes memory bad = tamper(s.signature, 3);
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, bad);
    }

    function test_RevertWhen_UnknownSubject() public {
        Step memory s = step("releaseNative");
        vm.prank(s.consumer);
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.UnknownSubject.selector, subjectId));
        authorizer.authorize(subjectId, s.actionHash, s.nonce, s.signature);
    }

    function testFuzz_RevertWhen_NonceMismatch(uint256 nonce) public {
        registerSubject();
        vm.assume(nonce != 1);
        Step memory s = step("releaseNative");
        vm.prank(s.consumer);
        vm.expectRevert(
            abi.encodeWithSelector(PQAuthorizer.InvalidNonce.selector, subjectId, 1, nonce)
        );
        authorizer.authorize(subjectId, s.actionHash, nonce, s.signature);
    }

    function testFuzz_RevertWhen_ActionMismatch(bytes32 actionHash) public {
        registerSubject();
        Step memory s = step("releaseNative");
        vm.assume(actionHash != s.actionHash);
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, actionHash, s.nonce, s.signature);
    }

    function testFuzz_RevertWhen_ConsumerMismatch(address consumer) public {
        registerSubject();
        Step memory s = step("releaseNative");
        vm.assume(consumer != s.consumer);
        vm.prank(consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, s.signature);
    }

    function testFuzz_RevertWhen_RandomSignature(bytes32 seed) public {
        registerSubject();
        Step memory s = step("releaseNative");
        bytes memory sig = new bytes(authorizer.FALCON_SIGNATURE_LENGTH());
        for (uint256 i = 0; i < sig.length; i += 32) {
            bytes32 word = keccak256(abi.encode(seed, i));
            assembly {
                mstore(add(add(sig, 32), i), word)
            }
        }
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, sig);
        assertEq(authorizer.getSubject(subjectId).nonce, 1, "nonce must not move");
    }

    function testFuzz_RevertWhen_WrongSignatureLength(uint16 length) public {
        registerSubject();
        vm.assume(length != authorizer.FALCON_SIGNATURE_LENGTH());
        Step memory s = step("releaseNative");
        vm.prank(s.consumer);
        vm.expectRevert(
            abi.encodeWithSelector(
                PQAuthorizer.InvalidSignatureLength.selector,
                authorizer.FALCON_SIGNATURE_LENGTH(),
                uint256(length)
            )
        );
        authorizer.authorize(subjectId, s.actionHash, s.nonce, new bytes(length));
    }

    // ---------------------------------------------------------------- rotation

    function _advanceToRotation() internal {
        registerSubject();
        authorizeStep(step("releaseNative"));
        authorizeStep(step("releaseToken"));
    }

    function test_RotateKey() public {
        _advanceToRotation();
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);
        assertEq(authorizer.getSubject(subjectId).falconKey.codehash, falconKeyCodeHash(1));

        // The new key signs the next authorization.
        authorizeStep(step("releaseAfterRotate"));
        assertEq(authorizer.getSubject(subjectId).nonce, 5);
    }

    function test_RevertWhen_RotateToUnsignedKey() public {
        _advanceToRotation();
        Step memory r = step("rotateKey");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.rotateKey(subjectId, falconKey(2), r.nonce, r.signature);
    }

    function test_RevertWhen_OldKeyAfterRotation() public {
        _advanceToRotation();
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);
        // A key-0 signature for nonce 4 does not exist in the vectors; key 0's register proof
        // re-used as an authorization fails both on consumer and on key.
        Step memory s = step("releaseAfterRotate");
        bytes memory oldKeySig = step("releaseNative").signature;
        vm.prank(s.consumer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.authorize(subjectId, s.actionHash, s.nonce, oldKeySig);
    }

    // ---------------------------------------------------------------- recovery

    function _advanceToRecovery() internal returns (address backupPointer) {
        _advanceToRotation();
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);
        authorizeStep(step("releaseAfterRotate"));
        backupPointer = storeBackupKey(0);
    }

    function _initiate(string memory name, address pointer) internal {
        authorizer.initiateRecovery(
            subjectId,
            vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
            vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash"),
            pointer,
            step(name).signature
        );
    }

    function test_BackupKeyPointerMatchesOffchainCodeHash() public {
        assertEq(storeBackupKey(0).codehash, mldsaCodeHash(0));
        assertEq(storeBackupKey(1).codehash, mldsaCodeHash(1));
    }

    function test_RecoveryLifecycle() public {
        address pointer = _advanceToRecovery();

        // Backup key starts a recovery.
        _initiate("initiateRecovery", pointer);
        PQAuthorizer.PendingRecovery memory p = authorizer.getPendingRecovery(subjectId);
        assertEq(p.executableAt, vm.getBlockTimestamp() + RECOVERY_DELAY);
        assertEq(authorizer.getSubject(subjectId).recoveryNonce, 1);

        // The primary key cancels it.
        Step memory c = step("cancelRecovery");
        vm.expectEmit(authorizerAddr);
        emit PQAuthorizer.RecoveryCancelled(subjectId, 0);
        authorizer.cancelRecovery(subjectId, c.nonce, c.signature);
        assertEq(authorizer.getPendingRecovery(subjectId).executableAt, 0);

        // The backup key starts a new one (recovery nonce 1).
        _initiate("reinitiateRecovery", pointer);

        // The timelock is enforced.
        bytes memory newKey = falconKey(2);
        uint256 executableAt = vm.getBlockTimestamp() + RECOVERY_DELAY;
        vm.expectRevert(
            abi.encodeWithSelector(PQAuthorizer.RecoveryNotReady.selector, executableAt)
        );
        authorizer.finalizeRecovery(subjectId, newKey);

        vm.warp(executableAt);
        authorizer.finalizeRecovery(subjectId, newKey);
        PQAuthorizer.Subject memory s = authorizer.getSubject(subjectId);
        assertEq(s.falconKey.codehash, falconKeyCodeHash(2));
        assertEq(s.backupKeyCodeHash, mldsaCodeHash(1));

        // The recovered key signs the next authorization.
        authorizeStep(step("releaseAfterRecovery"));
    }

    function test_RevertWhen_RecoverySignatureReplayed() public {
        address pointer = _advanceToRecovery();
        _initiate("initiateRecovery", pointer);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        _initiate("initiateRecovery", pointer);
    }

    function test_RevertWhen_RecoveryWithWrongBackupPointer() public {
        _advanceToRecovery();
        address wrong = storeBackupKey(1);
        vm.expectRevert(
            abi.encodeWithSelector(
                PQAuthorizer.BackupKeyMismatch.selector, mldsaCodeHash(0), mldsaCodeHash(1)
            )
        );
        _initiate("initiateRecovery", wrong);
    }

    function test_RevertWhen_RecoverySignatureTampered() public {
        address pointer = _advanceToRecovery();
        bytes memory bad = tamper(step("initiateRecovery").signature, 500);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        authorizer.initiateRecovery(
            subjectId,
            vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
            vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash"),
            pointer,
            bad
        );
    }

    function test_RevertWhen_FinalizeWithWrongKey() public {
        address pointer = _advanceToRecovery();
        _initiate("initiateRecovery", pointer);
        vm.warp(vm.getBlockTimestamp() + RECOVERY_DELAY);
        bytes memory wrong = falconKey(1);
        vm.expectRevert(
            abi.encodeWithSelector(
                PQAuthorizer.KeyHashMismatch.selector,
                vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
                keccak256(wrong)
            )
        );
        authorizer.finalizeRecovery(subjectId, wrong);
    }

    function test_RevertWhen_FinalizeWithoutPending() public {
        registerSubject();
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.NoPendingRecovery.selector, subjectId));
        authorizer.finalizeRecovery(subjectId, falconKey(2));
    }

    function test_RevertWhen_CancelWithoutPending() public {
        registerSubject();
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.NoPendingRecovery.selector, subjectId));
        authorizer.cancelRecovery(subjectId, 1, step("cancelRecovery").signature);
    }
}
