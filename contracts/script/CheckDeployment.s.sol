// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console} from "forge-std/Script.sol";

import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";

/// @notice Checks a deployed `PQAuthorizer` and its verifiers against the shared test vectors,
///         by simulation against the live chain (nothing is broadcast).
/// @dev Usage: AUTHORIZER=<address> forge script script/CheckDeployment.s.sol --rpc-url <url>
contract CheckDeployment is Script {
    bytes4 internal constant VALID = IPQVerifier.verify.selector;

    function run() external {
        PQAuthorizer authorizer = PQAuthorizer(vm.envAddress("AUTHORIZER"));
        string memory json =
            vm.readFile(string.concat(vm.projectRoot(), "/test/vectors/pq-vectors.json"));
        IPQVerifier falcon = authorizer.FALCON_VERIFIER();
        IPQVerifier mldsa = authorizer.MLDSA_VERIFIER();

        // Falcon-512: the registration step's signature over its digest.
        bytes memory fKey = falcon.setKey(vm.parseJsonBytes(json, ".falcon[0].keyEncoding"));
        bytes32 fDigest = vm.parseJsonBytes32(json, ".steps.register.digest");
        bytes memory fSig = vm.parseJsonBytes(json, ".steps.register.signature");
        require(falcon.verify(fKey, fDigest, fSig) == VALID, "falcon: valid signature rejected");
        require(
            falcon.verify(fKey, keccak256("wrong digest"), fSig) != VALID,
            "falcon: wrong digest accepted"
        );

        // ML-DSA-44: the recovery step's signature over its digest.
        bytes memory mKey = mldsa.setKey(vm.parseJsonBytes(json, ".mldsa[0].expandedKey"));
        require(
            keccak256(abi.encodePacked(address(bytes20(mKey)).codehash))
                == keccak256(abi.encodePacked(vm.parseJsonBytes32(json, ".mldsa[0].codeHash"))),
            "mldsa: key commitment mismatch"
        );
        bytes32 mDigest = vm.parseJsonBytes32(json, ".steps.initiateRecovery.digest");
        bytes memory mSig = vm.parseJsonBytes(json, ".steps.initiateRecovery.signature");
        require(mldsa.verify(mKey, mDigest, mSig) == VALID, "mldsa: valid signature rejected");
        require(
            mldsa.verify(mKey, keccak256("wrong digest"), mSig) != VALID,
            "mldsa: wrong digest accepted"
        );

        console.log("chain id       ", block.chainid);
        console.log("authorizer     ", address(authorizer));
        console.log("recovery delay ", authorizer.RECOVERY_DELAY());
        console.log("falcon-512 and ml-dsa-44 verification: OK");
    }
}
