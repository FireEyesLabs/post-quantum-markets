// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IHRC719} from "../../src/interfaces/IHRC719.sol";

/// @notice Minimal stand-in for a Hedera HTS token: an ERC-20 balance map plus the HIP-719
///         `associate()` facade. Test-only knobs make transfers or association fail.
contract MockHtsToken is IHRC719 {
    mapping(address => uint256) public balanceOf;
    mapping(address => bool) public associated;
    uint256 public associateResponseCode = 22;
    bool public transferReturnsFalse;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function setAssociateResponseCode(uint256 code) external {
        associateResponseCode = code;
    }

    function setTransferReturnsFalse(bool value) external {
        transferReturnsFalse = value;
    }

    function associate() external returns (uint256) {
        associated[msg.sender] = true;
        return associateResponseCode;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (transferReturnsFalse) return false;
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}
