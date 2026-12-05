// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title IHRC719
/// @notice Hedera token association facade (HIP-719). On Hedera every HTS token address exposes
///         these functions; a contract calls `associate()` on the token to associate itself.
interface IHRC719 {
    /// @notice Associates the caller with this token.
    /// @return responseCode Hedera response code; 22 means SUCCESS.
    function associate() external returns (uint256 responseCode);
}
