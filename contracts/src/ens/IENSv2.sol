// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The parts of ENSv2 (contracts-v2 v1.0.1) this project reads. See DECISIONS D-48.
interface IEACView {
    /// @notice Roles `account` holds directly on `resource` (registries accept any ID form).
    function roles(uint256 resource, address account) external view returns (uint256);
    /// @notice Number of holders of each role on `resource`, one 4-bit count per role slot.
    function roleCount(uint256 resource) external view returns (uint256);
}

interface IENSv2Registry is IEACView {
    function getOwner(uint256 anyId) external view returns (address);
    function getSubregistry(string calldata label) external view returns (IENSv2Registry);
    function getResolver(string calldata label) external view returns (address);
    function getResource(uint256 anyId) external view returns (uint256);
    function isApprovedForAll(address account, address operator) external view returns (bool);
}
