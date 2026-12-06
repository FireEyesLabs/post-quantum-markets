// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IPQVerifier} from "../../src/interfaces/IPQVerifier.sol";

/// @notice Test-only stand-in for a post-quantum verifier. A "signature" over `hash` under key
///         pointer `key` is `keccak256(abi.encode(key, hash))` padded with zeros to `LENGTH`.
///         Real Falcon signatures are covered by the shared vectors.
contract MockFalconVerifier is IPQVerifier {
    uint256 public constant LENGTH = 1064;

    function setKey(bytes memory key) external pure returns (bytes memory) {
        return abi.encodePacked(address(uint160(uint256(keccak256(key)))));
    }

    function verify(bytes calldata key, bytes32 hash, bytes calldata signature)
        external
        pure
        returns (bytes4)
    {
        return keccak256(signature) == keccak256(sign(key, hash))
            ? IPQVerifier.verify.selector
            : bytes4(0xffffffff);
    }

    function sign(bytes memory key, bytes32 hash) public pure returns (bytes memory sig) {
        sig = new bytes(LENGTH);
        bytes32 tag = keccak256(abi.encode(key, hash));
        assembly ("memory-safe") {
            mstore(add(sig, 32), tag)
        }
    }
}
