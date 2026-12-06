// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {PQAccountFactory} from "../PQAccount.sol";
import {IEACView, IENSv2Registry} from "./IENSv2.sol";

/// @title QuantumSafeCheck
/// @notice Says whether an ENSv2 name under a fleet name is controlled only by post-quantum
///         accounts (brief §7.1, DECISIONS D-15 and D-48).
/// @dev For every name from the given name up to the fleet's own second-level `.eth` name:
///
///      1. the owner is a `PQAccount` from `FACTORY`;
///      2. every account holding a role that can change the name (anything except renewing) on
///         the name, on the root of each registry below `.eth`, and on the root of the name's
///         resolver, is such a `PQAccount`;
///      3. for each record key the caller relies on, every account holding a per-key setter role
///         on the resolver is such a `PQAccount`;
///      4. no candidate account is an ERC-1155 operator of a non-`PQAccount` owner.
///
///      ENSv2 keeps no on-chain list of role holders, only a count per role (at most 15). The
///      caller therefore passes the holders it knows of (from `EACRolesChanged` events) as
///      `candidates`, in strictly ascending order, and the check proves the list complete: for
///      every role, the number of listed holders must equal the on-chain count. A missing holder
///      makes the check fail, never pass.
///
///      **Outside the check.** `.eth` and the root, including root roles on `ETHRegistry`, are
///      controlled by ENS governance. ERC-1155 operators are not counted by ENSv2, so an
///      operator not in `candidates` cannot be seen; a `PQAccount` only approves one through a
///      signed batch. Per-key resolver roles live on unbounded resources, so only the keys in
///      `recordKeys` are checked.
contract QuantumSafeCheck {
    /// @notice Factory whose accounts count as post-quantum.
    PQAccountFactory public immutable FACTORY;
    /// @notice The `.eth` registry the fleet name lives in.
    IENSv2Registry public immutable ETH_REGISTRY;

    /// @dev Every role and admin role except renew (slot 4) and its admin (slot 36).
    uint256 internal constant CONTROL_MASK =
        0x11111111111111111111111111101111 << 128 | 0x11111111111111111111111111101111;
    /// @dev Every role and admin role.
    uint256 internal constant ALL_MASK =
        0x11111111111111111111111111111111 << 128 | 0x11111111111111111111111111111111;

    error InvalidName();
    error CandidatesNotSorted();

    constructor(PQAccountFactory factory, IENSv2Registry ethRegistry) {
        FACTORY = factory;
        ETH_REGISTRY = ethRegistry;
    }

    /// @notice Whether `labels` (leaf first, ending with the fleet label, without `eth`) is
    ///         quantum-safe up to the fleet name.
    /// @param labels E.g. `["scout", "pqmfleet"]` for `scout.pqmfleet.eth`.
    /// @param candidates Every account the caller knows to hold roles, strictly ascending.
    /// @param recordKeys Per-key resolver resources to check, as `keccak256(key)` for text keys
    ///        or `keccak256(abi.encodePacked(coinType))` for addresses.
    function isQuantumSafe(
        string[] calldata labels,
        address[] calldata candidates,
        uint256[] calldata recordKeys
    ) external view returns (bool) {
        (bool safe,) = check(labels, candidates, recordKeys);
        return safe;
    }

    /// @notice As `isQuantumSafe`, with the reason for a failure.
    function check(
        string[] calldata labels,
        address[] calldata candidates,
        uint256[] calldata recordKeys
    ) public view returns (bool safe, string memory reason) {
        if (labels.length == 0) revert InvalidName();
        for (uint256 i = 1; i < candidates.length; ++i) {
            // Strict order rules out duplicates, which could pad a role count.
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (candidates[i] <= candidates[i - 1]) revert CandidatesNotSorted();
        }
        IENSv2Registry registry = ETH_REGISTRY;
        // From the fleet name (last label) down to the leaf (first label).
        for (uint256 i = labels.length; i > 0; --i) {
            string calldata label = labels[i - 1];
            reason = _checkLevel(registry, label, i == 1, candidates, recordKeys);
            if (bytes(reason).length != 0) return (false, reason);
            if (i > 1) {
                // Walking down the name is a chain of calls by nature.
                // forge-lint: disable-next-line(calls-loop)
                registry = registry.getSubregistry(label);
                if (address(registry) == address(0)) {
                    return (false, string.concat("no subregistry: ", label));
                }
            }
        }
        return (true, "");
    }

    /// @dev Checks one name in `registry`; returns an empty string if it passes.
    function _checkLevel(
        IENSv2Registry registry,
        string calldata label,
        bool leaf,
        address[] calldata candidates,
        uint256[] calldata recordKeys
    ) private view returns (string memory) {
        uint256 id = uint256(keccak256(bytes(label)));
        // The root of a registry below `.eth` controls every name in it.
        if (registry != ETH_REGISTRY && !_holdersArePQ(registry, 0, candidates, CONTROL_MASK)) {
            return string.concat("registry root roles above ", label);
        }
        // forge-lint: disable-next-line(calls-loop)
        address owner = registry.getOwner(id);
        if (owner == address(0)) return string.concat("no owner: ", label);
        // forge-lint: disable-next-line(calls-loop)
        if (!FACTORY.isAccount(owner)) return string.concat("owner not PQ: ", label);
        if (!_holdersArePQ(registry, id, candidates, CONTROL_MASK)) {
            return string.concat("name roles: ", label);
        }
        for (uint256 c = 0; c < candidates.length; ++c) {
            address candidate = candidates[c];
            // forge-lint: disable-next-line(calls-loop)
            if (!FACTORY.isAccount(candidate) && registry.isApprovedForAll(owner, candidate)) {
                return string.concat("operator not PQ: ", label);
            }
        }
        // forge-lint: disable-next-line(calls-loop)
        address resolver = registry.getResolver(label);
        if (resolver == address(0)) return leaf ? "leaf has no resolver" : "";
        if (!_holdersArePQ(IEACView(resolver), 0, candidates, ALL_MASK)) {
            return string.concat("resolver roles: ", label);
        }
        for (uint256 k = 0; k < recordKeys.length; ++k) {
            // forge-lint: disable-next-line(calls-loop)
            if (!_holdersArePQ(IEACView(resolver), recordKeys[k], candidates, ALL_MASK)) {
                return string.concat("record key roles: ", label);
            }
        }
        return "";
    }

    /// @dev True if, for every role slot in `mask`, the candidates holding it are exactly as many
    ///      as `roleCount` reports and all of them are `PQAccount`s.
    function _holdersArePQ(
        IEACView eac,
        uint256 resource,
        address[] calldata candidates,
        uint256 mask
    ) private view returns (bool) {
        // forge-lint: disable-next-line(calls-loop)
        uint256 onChain = eac.roleCount(resource);
        uint256[] memory held = new uint256[](candidates.length);
        for (uint256 c = 0; c < candidates.length; ++c) {
            // forge-lint: disable-next-line(calls-loop)
            held[c] = eac.roles(resource, candidates[c]) & mask;
            // forge-lint: disable-next-line(calls-loop)
            if (held[c] != 0 && !FACTORY.isAccount(candidates[c])) return false;
        }
        for (uint256 slot = 0; slot < 64; ++slot) {
            if ((mask >> (slot * 4)) & 1 == 0) continue;
            uint256 expected = (onChain >> (slot * 4)) & 0xF;
            uint256 listed = 0;
            for (uint256 c = 0; c < candidates.length; ++c) {
                if ((held[c] >> (slot * 4)) & 1 == 1) ++listed;
            }
            if (listed != expected) return false;
        }
        return true;
    }
}
