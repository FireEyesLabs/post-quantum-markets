// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title IPQVerifier
/// @notice ERC-7913-style interface of the ZKNOX post-quantum signature verifiers.
/// @dev Matches `ZKNOX_falcon` (Falcon-512) and `ZKNOX_dilithium` (ML-DSA-44). A key is stored
///      once with `setKey`, which writes it to an SSTORE2 data contract and returns that contract's
///      20-byte address. `verify` then takes that address as the key.
interface IPQVerifier {
    /// @notice Stores a public key and returns its ERC-7913 key (the 20-byte SSTORE2 pointer).
    /// @param key Verifier-specific public key encoding.
    /// @return pointer `abi.encodePacked(address)` of the data contract holding the key.
    function setKey(bytes memory key) external returns (bytes memory pointer);

    /// @notice Verifies `signature` over `hash` under the key stored at `key`.
    /// @param key 20-byte SSTORE2 pointer returned by `setKey`.
    /// @param hash The 32-byte message that was signed.
    /// @param signature Verifier-specific signature encoding.
    /// @return magic `IPQVerifier.verify.selector` if valid, `0xffffffff` otherwise.
    function verify(bytes calldata key, bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4 magic);
}
