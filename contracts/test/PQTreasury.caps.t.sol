// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {PQTreasury} from "../src/PQTreasury.sol";
import {VectorFixture} from "./utils/VectorFixture.sol";

/// @dev Exposes the cap accounting without signatures, for fuzzing.
contract PQTreasuryHarness is PQTreasury {
    constructor(PQAuthorizer authorizer, bytes32 operator, address[] memory t, uint128[] memory c)
        PQTreasury(authorizer, operator, address(0xA11CE), 1 days, 3 days, t, c)
    {}

    function consume(address token, uint256 amount) external {
        _consumeAllowance(token, amount);
    }
}

/// @notice Fuzzes the payout cap accounting against a simple model.
contract PQTreasuryCapsTest is VectorFixture {
    PQTreasuryHarness internal harness;
    uint128 internal constant CAP = 10 * 1e8;

    function setUp() public override {
        super.setUp();
        registerSubject();
        address[] memory tokens = new address[](1);
        uint128[] memory caps = new uint128[](1);
        caps[0] = CAP;
        harness = new PQTreasuryHarness(authorizer, subjectId, tokens, caps);
    }

    /// @dev Releases within one period never exceed the cap, and a release is refused exactly
    ///      when it would exceed what is left of the cap.
    function testFuzz_SpendingNeverExceedsCapPerPeriod(
        uint96[16] memory amounts,
        uint32[16] memory gaps
    ) public {
        uint256 periodStart = vm.getBlockTimestamp() / 1 days;
        uint256 spent;
        for (uint256 i = 0; i < amounts.length; i++) {
            vm.warp(vm.getBlockTimestamp() + bound(gaps[i], 0, 2 days));
            uint256 period = vm.getBlockTimestamp() / 1 days;
            if (period != periodStart) (periodStart, spent) = (period, 0);

            uint256 value = bound(amounts[i], 0, 2 * uint256(CAP));
            if (spent + value > CAP) {
                vm.expectRevert(
                    abi.encodeWithSelector(
                        PQTreasury.PayoutCapExceeded.selector, address(0), value, CAP - spent
                    )
                );
                harness.consume(address(0), value);
            } else {
                harness.consume(address(0), value);
                spent += value;
            }
            assertLe(spent, CAP);
            assertEq(harness.availableToRelease(address(0)), CAP - spent);
        }
    }

    function testFuzz_RevertWhen_NoCap(address token, uint256 value) public {
        vm.assume(token != address(0) && value > 0);
        vm.expectRevert(
            abi.encodeWithSelector(PQTreasury.PayoutCapExceeded.selector, token, value, 0)
        );
        harness.consume(token, value);
    }
}
