// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {PQTreasury} from "../src/PQTreasury.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

/// @notice Drives the treasury and authorizer with arbitrary callers, nonces and signatures.
contract TreasuryHandler is Test {
    PQTreasury internal immutable TREASURY;
    PQAuthorizer internal immutable AUTHORIZER;
    bytes32 internal immutable SUBJECT;

    constructor(PQTreasury treasury, PQAuthorizer authorizer, bytes32 subject) {
        TREASURY = treasury;
        AUTHORIZER = authorizer;
        SUBJECT = subject;
    }

    function _signature(bytes32 seed) internal pure returns (bytes memory sig) {
        sig = new bytes(1064);
        for (uint256 i = 0; i < sig.length; i += 32) {
            bytes32 word = keccak256(abi.encode(seed, i));
            assembly {
                mstore(add(add(sig, 32), i), word)
            }
        }
    }

    function release(address caller, address token, uint256 amount, uint256 nonce, bytes32 seed)
        external
    {
        nonce = bound(nonce, 0, 2); // mostly the live nonce, so the Falcon verifier is exercised
        vm.prank(caller);
        try TREASURY.release(token, amount, nonce, _signature(seed)) {} catch {}
    }

    function setOperatingAccount(address caller, address account, uint256 nonce, bytes32 seed)
        external
    {
        nonce = bound(nonce, 0, 2);
        vm.prank(caller);
        try TREASURY.setOperatingAccount(account, nonce, _signature(seed)) {} catch {}
    }

    function authorize(address caller, bytes32 actionHash, uint256 nonce, bytes32 seed) external {
        nonce = bound(nonce, 0, 2);
        vm.prank(caller);
        try AUTHORIZER.authorize(SUBJECT, actionHash, nonce, _signature(seed)) {} catch {}
    }
}

/// @notice Without a valid Falcon signature, nothing can move funds, change the recipient or
///         consume the operator's nonce.
contract PQTreasuryInvariantTest is VectorFixture {
    PQTreasury internal treasury;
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
        vm.deal(treasuryAddr, FUNDING);

        TreasuryHandler handler = new TreasuryHandler(treasury, authorizer, subjectId);
        targetContract(address(handler));
    }

    function invariant_FundsStay() public view {
        assertEq(treasuryAddr.balance, FUNDING);
    }

    function invariant_RecipientUnchanged() public view {
        assertEq(treasury.operatingAccount(), operatingAccount);
    }

    function invariant_NonceUnchanged() public view {
        assertEq(authorizer.getSubject(subjectId).nonce, 1);
    }
}
