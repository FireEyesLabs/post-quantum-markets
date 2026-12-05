// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {ZKNOX_falcon} from "ETHFALCON/ZKNOX_falcon.sol";
import {ZKNOX_dilithium} from "ETHDILITHIUM/ZKNOX_dilithium.sol";

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";

/// @notice Deploys the ZKNOX Falcon-512 and ML-DSA-44 verifiers and a `PQAuthorizer`.
/// @dev Usage:
///      forge script script/DeployAuthorizer.s.sol --rpc-url <url> --broadcast --private-key <key>
///      `RECOVERY_DELAY` (seconds) is read from the environment and defaults to 2 days.
contract DeployAuthorizer is Script {
    function run() external returns (PQAuthorizer authorizer) {
        uint256 recoveryDelay = vm.envOr("RECOVERY_DELAY", uint256(2 days));

        vm.startBroadcast();
        IPQVerifier falcon = IPQVerifier(address(new ZKNOX_falcon()));
        IPQVerifier mldsa = IPQVerifier(address(new ZKNOX_dilithium()));
        authorizer = new PQAuthorizer(falcon, mldsa, recoveryDelay);
        vm.stopBroadcast();

        console.log("chain id        ", block.chainid);
        console.log("ZKNOX_falcon    ", address(falcon));
        console.log("ZKNOX_dilithium ", address(mldsa));
        console.log("PQAuthorizer    ", address(authorizer));
        console.log("recovery delay  ", recoveryDelay);
    }
}
