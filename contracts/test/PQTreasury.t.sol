// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {PQTreasury} from "../src/PQTreasury.sol";
import {MockHtsToken} from "./mocks/MockHtsToken.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

contract PQTreasuryTest is VectorFixture {
    PQTreasury internal treasury;
    MockHtsToken internal token;

    uint256 internal constant FUNDING = 1_000 * 1e8;

    function setUp() public override {
        super.setUp();
        registerSubject();
        deployTreasury(NATIVE_CAP, TOKEN_CAP);
        treasury = PQTreasury(payable(treasuryAddr));
        deployCodeTo("MockHtsToken.sol:MockHtsToken", tokenAddr);
        token = MockHtsToken(tokenAddr);

        vm.deal(address(this), FUNDING);
        (bool ok,) = address(treasury).call{value: FUNDING}("");
        assertTrue(ok);
        token.mint(address(treasury), 1_000 * 1e6);
    }

    function _release(string memory name, address asset) internal {
        Step memory s = step(name);
        uint256 value = asset == address(0) ? amount("releaseNative") : amount("releaseToken");
        treasury.release(asset, value, s.nonce, s.signature);
    }

    // ---------------------------------------------------------------- construction

    function _newTreasury(bytes32 operator, address account, uint256 period, uint256 delay)
        internal
        returns (PQTreasury)
    {
        return new PQTreasury(
            authorizer, operator, account, period, delay, new address[](0), new uint128[](0)
        );
    }

    function test_RevertWhen_OperatorNotRegistered() public {
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.OperatorNotRegistered.selector, bytes32(uint256(1)))
        );
        _newTreasury(bytes32(uint256(1)), operatingAccount, 1 days, 0);
    }

    function test_RevertWhen_ZeroOperatingAccount() public {
        vm.expectRevert(PQTreasury.ZeroAddress.selector);
        _newTreasury(subjectId, address(0), 1 days, 0);
    }

    function test_RevertWhen_InvalidDurations() public {
        uint256 max = treasury.MAX_DURATION();
        vm.expectRevert(PQTreasury.InvalidDuration.selector);
        _newTreasury(subjectId, operatingAccount, 0, 0);
        vm.expectRevert(PQTreasury.InvalidDuration.selector);
        _newTreasury(subjectId, operatingAccount, max + 1, 0);
        vm.expectRevert(PQTreasury.InvalidDuration.selector);
        _newTreasury(subjectId, operatingAccount, 1 days, max + 1);
    }

    function test_RevertWhen_CapArraysMismatch() public {
        vm.expectRevert(PQTreasury.LengthMismatch.selector);
        new PQTreasury(
            authorizer, subjectId, operatingAccount, 1 days, 0, new address[](1), new uint128[](0)
        );
    }

    function test_InitialCaps() public view {
        assertEq(treasury.PERIOD(), PAYOUT_PERIOD);
        assertEq(treasury.CHANGE_DELAY(), CHANGE_DELAY);
        assertEq(treasury.payoutCap(address(0)), NATIVE_CAP);
        assertEq(treasury.payoutCap(tokenAddr), TOKEN_CAP);
        assertEq(treasury.availableToRelease(address(0)), NATIVE_CAP);
        assertEq(treasury.payoutCap(address(0xC0FFEE)), 0);
    }

    function test_Deposit() public {
        vm.deal(address(0xD0), 1 ether);
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.Deposited(address(0xD0), 1 ether);
        vm.prank(address(0xD0));
        (bool ok,) = address(treasury).call{value: 1 ether}("");
        assertTrue(ok);
    }

    // ---------------------------------------------------------------- release

    function test_ReleaseNative() public {
        uint256 value = amount("releaseNative");
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.Released(address(0), operatingAccount, value, 1);
        _release("releaseNative", address(0));
        assertEq(operatingAccount.balance, value);
        assertEq(address(treasury).balance, FUNDING - value);
    }

    function test_ReleaseToken() public {
        _release("releaseNative", address(0));
        _release("releaseToken", tokenAddr);
        assertEq(token.balanceOf(operatingAccount), amount("releaseToken"));
    }

    function test_RevertWhen_ReleaseReplayed() public {
        _release("releaseNative", address(0));
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(abi.encodeWithSelector(PQAuthorizer.InvalidNonce.selector, subjectId, 2, 1));
        treasury.release(address(0), value, s.nonce, s.signature);
    }

    function testFuzz_RevertWhen_AmountChanged(uint256 value) public {
        value = bound(value, 0, NATIVE_CAP); // within the cap, so the signature check decides
        vm.assume(value != amount("releaseNative"));
        Step memory s = step("releaseNative");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.release(address(0), value, s.nonce, s.signature);
    }

    function test_RevertWhen_AssetChanged() public {
        deployTreasury(NATIVE_CAP, NATIVE_CAP); // token cap high enough for the native amount
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.release(tokenAddr, value, s.nonce, s.signature);
    }

    function test_RevertWhen_RecipientRedirected() public {
        // Even if the stored recipient changed, a signature for the old recipient is useless.
        vm.store(treasuryAddr, bytes32(0), bytes32(uint256(uint160(address(0xBAD)))));
        assertEq(treasury.operatingAccount(), address(0xBAD));
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.release(address(0), value, s.nonce, s.signature);
    }

    function test_RevertWhen_CompromisedEcdsaKeyTriesToWithdraw() public {
        // The operating account's classical key cannot pull funds without a Falcon signature.
        vm.prank(operatingAccount);
        vm.expectRevert(
            abi.encodeWithSelector(PQAuthorizer.InvalidSignatureLength.selector, 1064, 65)
        );
        treasury.release(address(0), NATIVE_CAP, 1, new bytes(65));
    }

    function test_RevertWhen_NativeTransferFails() public {
        vm.etch(operatingAccount, hex"5f5ffd"); // PUSH0 PUSH0 REVERT
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(PQTreasury.NativeTransferFailed.selector);
        treasury.release(address(0), value, s.nonce, s.signature);
    }

    // ---------------------------------------------------------------- payout caps

    function test_RevertWhen_ValidSignatureExceedsCap() public {
        deployTreasury(4 * 1e8, TOKEN_CAP); // below the 5 HBAR the signature approves
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutCapExceeded.selector, address(0), value, 4e8)
        );
        treasury.release(address(0), value, s.nonce, s.signature);
        assertEq(authorizer.getSubject(subjectId).nonce, 1, "nonce not consumed");
        assertEq(operatingAccount.balance, 0);
    }

    function test_RevertWhen_AssetHasNoCap() public {
        deployTreasury(NATIVE_CAP, 0);
        _release("releaseNative", address(0));
        Step memory s = step("releaseToken");
        uint256 value = amount("releaseToken");
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutCapExceeded.selector, tokenAddr, value, 0)
        );
        treasury.release(tokenAddr, value, s.nonce, s.signature);
    }

    function test_CapAccumulatesWithinPeriodAndResets() public {
        deployTreasury(7 * 1e8, TOKEN_CAP);
        vm.warp(10 * PAYOUT_PERIOD); // start of a period
        _release("releaseNative", address(0));
        assertEq(treasury.availableToRelease(address(0)), 2e8);
        _release("releaseToken", tokenAddr);
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);

        Step memory s = step("releaseAfterRotate");
        uint256 value = amount("releaseNative");
        vm.warp(11 * PAYOUT_PERIOD - 1); // last second of the same period
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutCapExceeded.selector, address(0), value, 2e8)
        );
        treasury.release(address(0), value, s.nonce, s.signature);

        vm.warp(11 * PAYOUT_PERIOD); // next period
        assertEq(treasury.availableToRelease(address(0)), 7e8);
        treasury.release(address(0), value, s.nonce, s.signature);
        assertEq(operatingAccount.balance, 2 * value);
        assertEq(treasury.availableToRelease(address(0)), 2e8);
    }

    /// @dev Runs the lifecycle to nonce 9, where the payout cap vectors start.
    function _advanceToCapSteps() internal {
        _advanceToRecoveredKey();
        Step memory s = step("setOperatingAccount");
        treasury.setOperatingAccount(newOperatingAccount, s.nonce, s.signature);
        s = step("associateToken");
        treasury.associateToken(tokenAddr, s.nonce, s.signature);
    }

    function test_RaiseCapTakesEffectAfterDelay() public {
        _advanceToCapSteps();
        uint256 raised = amount("raisedNativeCap");
        Step memory s = step("raisePayoutCap");
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.PayoutCapIncreaseScheduled(
            address(0), raised, vm.getBlockTimestamp() + CHANGE_DELAY, s.nonce
        );
        treasury.setPayoutCap(address(0), uint128(raised), s.nonce, s.signature);

        assertEq(treasury.payoutCap(address(0)), NATIVE_CAP, "old cap until the delay passes");
        vm.warp(vm.getBlockTimestamp() + CHANGE_DELAY - 1);
        assertEq(treasury.payoutCap(address(0)), NATIVE_CAP);
        vm.warp(vm.getBlockTimestamp() + 1);
        assertEq(treasury.payoutCap(address(0)), raised);
        assertEq(treasury.availableToRelease(address(0)), raised);
    }

    function test_LowerCapIsImmediateAndCancelsPendingIncrease() public {
        _advanceToCapSteps();
        Step memory up = step("raisePayoutCap");
        treasury.setPayoutCap(
            address(0), uint128(amount("raisedNativeCap")), up.nonce, up.signature
        );

        uint256 lowered = amount("loweredNativeCap");
        Step memory down = step("lowerPayoutCap");
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.PayoutCapChanged(address(0), NATIVE_CAP, lowered, down.nonce);
        treasury.setPayoutCap(address(0), uint128(lowered), down.nonce, down.signature);

        assertEq(treasury.payoutCap(address(0)), lowered);
        vm.warp(vm.getBlockTimestamp() + CHANGE_DELAY);
        assertEq(treasury.payoutCap(address(0)), lowered, "pending increase was cancelled");
        PQTreasury.PayoutLimit memory limit = treasury.getPayoutLimit(address(0));
        assertEq(limit.pendingCap, 0);
        assertEq(limit.pendingEffectiveAt, 0);
    }

    function test_RevertWhen_CapActionTampered() public {
        _advanceToCapSteps();
        Step memory s = step("raisePayoutCap");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.setPayoutCap(address(0), type(uint128).max, s.nonce, s.signature);
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.setPayoutCap(tokenAddr, uint128(amount("raisedNativeCap")), s.nonce, s.signature);
    }

    function test_RevertWhen_TokenTransferReturnsFalse() public {
        _release("releaseNative", address(0));
        token.setTransferReturnsFalse(true);
        Step memory s = step("releaseToken");
        uint256 value = amount("releaseToken");
        vm.expectRevert(abi.encodeWithSelector(PQTreasury.TokenTransferFailed.selector, tokenAddr));
        treasury.release(tokenAddr, value, s.nonce, s.signature);
    }

    // ---------------------------------------------------------------- admin actions

    /// @dev Consumes nonces 2-8 so the later vector steps line up, exercising rotation and
    ///      recovery through the authorizer on the way.
    function _advanceToRecoveredKey() internal {
        _release("releaseNative", address(0));
        _release("releaseToken", tokenAddr);
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);
        _release("releaseAfterRotate", address(0));
        address pointer = storeBackupKey(0);
        bytes32 newKeyHash = vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash");
        bytes32 newBackup = vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash");
        authorizer.initiateRecovery(
            subjectId, newKeyHash, newBackup, pointer, step("initiateRecovery").signature
        );
        Step memory c = step("cancelRecovery");
        authorizer.cancelRecovery(subjectId, c.nonce, c.signature);
        authorizer.initiateRecovery(
            subjectId, newKeyHash, newBackup, pointer, step("reinitiateRecovery").signature
        );
        vm.warp(vm.getBlockTimestamp() + RECOVERY_DELAY);
        authorizer.finalizeRecovery(subjectId, falconKey(2));
        _release("releaseAfterRecovery", address(0));
    }

    // ---------------------------------------------------------------- operating-account timelock

    function _scheduleNewAccount() internal returns (uint256 effectiveAt) {
        _advanceToRecoveredKey();
        Step memory s = step("setOperatingAccount");
        effectiveAt = vm.getBlockTimestamp() + CHANGE_DELAY;
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.OperatingAccountChangeScheduled(newOperatingAccount, effectiveAt, s.nonce);
        treasury.setOperatingAccount(newOperatingAccount, s.nonce, s.signature);
    }

    function test_SetOperatingAccountIsDelayed() public {
        uint256 effectiveAt = _scheduleNewAccount();
        assertEq(treasury.operatingAccount(), operatingAccount, "old account until the delay");
        assertEq(treasury.pendingOperatingAccount(), newOperatingAccount);
        assertEq(treasury.pendingOperatingAccountEffectiveAt(), effectiveAt);
        vm.warp(effectiveAt - 1);
        assertEq(treasury.operatingAccount(), operatingAccount);
        vm.warp(effectiveAt);
        assertEq(treasury.operatingAccount(), newOperatingAccount);
    }

    function test_ReleasePaysOldAccountDuringDelay() public {
        _scheduleNewAccount();
        uint256 before = operatingAccount.balance;
        Step memory s = step("releaseToOldAccountDuringDelay");
        treasury.release(address(0), amount("releaseNative"), s.nonce, s.signature);
        assertEq(operatingAccount.balance, before + amount("releaseNative"));
        assertEq(newOperatingAccount.balance, 0);
    }

    function test_ReleasePaysNewAccountOnlyAfterDelay() public {
        uint256 effectiveAt = _scheduleNewAccount();
        Step memory s = step("releaseToNewAccountAfterDelay");
        uint256 value = amount("releaseNative");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.release(address(0), value, s.nonce, s.signature);

        vm.warp(effectiveAt);
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.OperatingAccountChanged(operatingAccount, newOperatingAccount);
        treasury.release(address(0), value, s.nonce, s.signature);
        assertEq(newOperatingAccount.balance, value);
        assertEq(treasury.pendingOperatingAccountEffectiveAt(), 0, "change applied to storage");
    }

    function test_CancelOperatingAccountChange() public {
        uint256 effectiveAt = _scheduleNewAccount();
        Step memory s = step("cancelOperatingAccountChange");
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.OperatingAccountChangeCancelled(newOperatingAccount, s.nonce);
        treasury.setOperatingAccount(operatingAccount, s.nonce, s.signature);
        vm.warp(effectiveAt + 1);
        assertEq(treasury.operatingAccount(), operatingAccount, "change was cancelled");
        assertEq(treasury.pendingOperatingAccount(), address(0));
    }

    // ---------------------------------------------------------------- recovery pause

    /// @dev Runs the lifecycle until a recovery with the backup key is pending (nonce 5 next).
    function _startRecovery() internal returns (address pointer) {
        _release("releaseNative", address(0));
        _release("releaseToken", tokenAddr);
        Step memory r = step("rotateKey");
        authorizer.rotateKey(subjectId, falconKey(1), r.nonce, r.signature);
        _release("releaseAfterRotate", address(0));
        assertFalse(treasury.payoutsPaused());
        pointer = storeBackupKey(0);
        authorizer.initiateRecovery(
            subjectId,
            vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
            vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash"),
            pointer,
            step("initiateRecovery").signature
        );
    }

    function test_RevertWhen_ReleaseDuringRecovery() public {
        _startRecovery();
        assertTrue(treasury.payoutsPaused());
        uint256 executableAt = vm.getBlockTimestamp() + RECOVERY_DELAY;
        Step memory s = step("releaseDuringRecovery"); // valid signature from the current key
        uint256 value = amount("releaseNative");
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutsPausedForRecovery.selector, executableAt)
        );
        treasury.release(address(0), value, s.nonce, s.signature);

        // Still paused once the delay has passed, until someone finalizes.
        vm.warp(executableAt);
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutsPausedForRecovery.selector, executableAt)
        );
        treasury.release(address(0), value, s.nonce, s.signature);
        assertEq(authorizer.getSubject(subjectId).nonce, 5, "nonce not consumed");
    }

    function test_ReleasesResumeAfterRecoveryCancelled() public {
        _startRecovery();
        Step memory c = step("cancelRecovery");
        authorizer.cancelRecovery(subjectId, c.nonce, c.signature);
        assertFalse(treasury.payoutsPaused());
        uint256 before = operatingAccount.balance;
        Step memory s = step("releaseAfterCancel");
        treasury.release(address(0), amount("releaseNative"), s.nonce, s.signature);
        assertEq(operatingAccount.balance, before + amount("releaseNative"));
    }

    function test_ReleasesResumeAfterRecoveryFinalized() public {
        address pointer = _startRecovery();
        Step memory c = step("cancelRecovery");
        authorizer.cancelRecovery(subjectId, c.nonce, c.signature);
        authorizer.initiateRecovery(
            subjectId,
            vm.parseJsonBytes32(json, ".recovery.newFalconKeyHash"),
            vm.parseJsonBytes32(json, ".recovery.newBackupCodeHash"),
            pointer,
            step("reinitiateRecovery").signature
        );
        assertTrue(treasury.payoutsPaused());
        vm.warp(vm.getBlockTimestamp() + RECOVERY_DELAY);
        authorizer.finalizeRecovery(subjectId, falconKey(2));
        assertFalse(treasury.payoutsPaused());
        _release("releaseAfterRecovery", address(0));
    }

    function test_AssociateToken() public {
        _advanceToRecoveredKey();
        Step memory s0 = step("setOperatingAccount");
        treasury.setOperatingAccount(newOperatingAccount, s0.nonce, s0.signature);
        Step memory s = step("associateToken");
        treasury.associateToken(tokenAddr, s.nonce, s.signature);
        assertTrue(token.associated(treasuryAddr));
    }

    function test_RevertWhen_AssociationFails() public {
        _advanceToRecoveredKey();
        Step memory s0 = step("setOperatingAccount");
        treasury.setOperatingAccount(newOperatingAccount, s0.nonce, s0.signature);
        token.setAssociateResponseCode(167); // TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT
        Step memory s = step("associateToken");
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.AssociationFailed.selector, tokenAddr, 167)
        );
        treasury.associateToken(tokenAddr, s.nonce, s.signature);
    }
}
