// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {PQTreasury} from "../src/PQTreasury.sol";

/// @notice Deploys a `PQTreasury` for a registered operator subject.
/// @dev Usage:
///      forge script script/DeployTreasury.s.sol --rpc-url <url> --broadcast --private-key <key>
///      Environment:
///      - `AUTHORIZER`: the `PQAuthorizer` address.
///      - `OPERATOR_SUBJECT`: the operator's subject ID (bytes32), already registered.
///      - `OPERATING_ACCOUNT`: the agent's operating account (EVM address).
///      - `PAYOUT_PERIOD` (seconds, default 1 day) and `CHANGE_DELAY` (seconds, default 3 days).
///      - `NATIVE_CAP`: payout cap per period for the native asset, in its smallest unit
///        (tinybars on Hedera). Default 100 HBAR.
///      - `TOKEN` and `TOKEN_CAP`: optionally one more asset and its cap (for example testnet USDC).
contract DeployTreasury is Script {
    function run() external returns (PQTreasury treasury) {
        PQAuthorizer authorizer = PQAuthorizer(vm.envAddress("AUTHORIZER"));
        bytes32 operator = vm.envBytes32("OPERATOR_SUBJECT");
        address operatingAccount = vm.envAddress("OPERATING_ACCOUNT");
        uint256 period = vm.envOr("PAYOUT_PERIOD", uint256(1 days));
        uint256 changeDelay = vm.envOr("CHANGE_DELAY", uint256(3 days));
        uint128 nativeCap = uint128(vm.envOr("NATIVE_CAP", uint256(100e8)));
        address token = vm.envOr("TOKEN", address(0));

        uint256 assets = token == address(0) ? 1 : 2;
        address[] memory tokens = new address[](assets);
        uint128[] memory caps = new uint128[](assets);
        caps[0] = nativeCap;
        if (assets == 2) {
            tokens[1] = token;
            caps[1] = uint128(vm.envUint("TOKEN_CAP"));
        }

        vm.startBroadcast();
        treasury = new PQTreasury(
            authorizer, operator, operatingAccount, period, changeDelay, tokens, caps
        );
        vm.stopBroadcast();

        console.log("chain id          ", block.chainid);
        console.log("PQTreasury        ", address(treasury));
        console.log("operating account ", operatingAccount);
        console.log("payout period     ", period);
        console.log("change delay      ", changeDelay);
        console.log("native cap        ", nativeCap);
    }
}
