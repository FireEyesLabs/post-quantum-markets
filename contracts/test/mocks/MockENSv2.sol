// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IENSv2Registry} from "../../src/ens/IENSv2.sol";

/// @notice Role bookkeeping with ENSv2's semantics: a bitmap per (resource, account) and a 4-bit
///         holder count per role slot.
contract MockEAC {
    mapping(uint256 => mapping(address => uint256)) internal _roles;
    mapping(uint256 => uint256) internal _counts;

    function grant(uint256 resource, address account, uint256 bitmap) public {
        uint256 added = bitmap & ~_roles[resource][account];
        _roles[resource][account] |= bitmap;
        for (uint256 slot = 0; slot < 64; ++slot) {
            if ((added >> (slot * 4)) & 1 == 1) _counts[resource] += 1 << (slot * 4);
        }
    }

    function roles(uint256 resource, address account) external view returns (uint256) {
        return _roles[resource][account];
    }

    function roleCount(uint256 resource) external view returns (uint256) {
        return _counts[resource];
    }
}

contract MockResolver is MockEAC {}

contract MockRegistry is MockEAC {
    struct Entry {
        address owner;
        address resolver;
        IENSv2Registry subregistry;
    }

    mapping(uint256 => Entry) public entries;
    mapping(address => mapping(address => bool)) internal _operators;

    function set(string memory label, address owner, address resolver, IENSv2Registry sub)
        external
        returns (uint256 id)
    {
        id = uint256(keccak256(bytes(label)));
        entries[id] = Entry(owner, resolver, sub);
    }

    function approve(address owner, address operator) external {
        _operators[owner][operator] = true;
    }

    function getOwner(uint256 id) external view returns (address) {
        return entries[id].owner;
    }

    function getSubregistry(string calldata label) external view returns (IENSv2Registry) {
        return entries[uint256(keccak256(bytes(label)))].subregistry;
    }

    function getResolver(string calldata label) external view returns (address) {
        return entries[uint256(keccak256(bytes(label)))].resolver;
    }

    function getResource(uint256 id) external pure returns (uint256) {
        return id;
    }

    function isApprovedForAll(address owner, address operator) external view returns (bool) {
        return _operators[owner][operator];
    }
}
