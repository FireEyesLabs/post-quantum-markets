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
        deployCodeTo(
            "PQTreasury.sol:PQTreasury",
            abi.encode(authorizer, subjectId, operatingAccount),
            treasuryAddr
        );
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

    function test_RevertWhen_OperatorNotRegistered() public {
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.OperatorNotRegistered.selector, bytes32(uint256(1)))
        );
        new PQTreasury(authorizer, bytes32(uint256(1)), operatingAccount);
    }

    function test_RevertWhen_ZeroOperatingAccount() public {
        vm.expectRevert(PQTreasury.ZeroAddress.selector);
        new PQTreasury(authorizer, subjectId, address(0));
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
        vm.assume(value != amount("releaseNative"));
        Step memory s = step("releaseNative");
        vm.expectRevert(PQAuthorizer.InvalidSignature.selector);
        treasury.release(address(0), value, s.nonce, s.signature);
    }

    function test_RevertWhen_AssetChanged() public {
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
        treasury.release(address(0), FUNDING, 1, new bytes(65));
    }

    function test_RevertWhen_NativeTransferFails() public {
        vm.etch(operatingAccount, hex"5f5ffd"); // PUSH0 PUSH0 REVERT
        Step memory s = step("releaseNative");
        uint256 value = amount("releaseNative");
        vm.expectRevert(PQTreasury.NativeTransferFailed.selector);
        treasury.release(address(0), value, s.nonce, s.signature);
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
        vm.warp(block.timestamp + RECOVERY_DELAY);
        authorizer.finalizeRecovery(subjectId, falconKey(2));
        _release("releaseAfterRecovery", address(0));
    }

    function test_SetOperatingAccount() public {
        _advanceToRecoveredKey();
        Step memory s = step("setOperatingAccount");
        vm.expectEmit(treasuryAddr);
        emit PQTreasury.OperatingAccountChanged(operatingAccount, newOperatingAccount, s.nonce);
        treasury.setOperatingAccount(newOperatingAccount, s.nonce, s.signature);
        assertEq(treasury.operatingAccount(), newOperatingAccount);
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
