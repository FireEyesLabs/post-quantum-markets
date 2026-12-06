// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

import {PQAccountFactory} from "../src/PQAccount.sol";
import {PQAuthorizer} from "../src/PQAuthorizer.sol";
import {QuantumSafeCheck} from "../src/ens/QuantumSafeCheck.sol";
import {IENSv2Registry} from "../src/ens/IENSv2.sol";
import {IPQVerifier} from "../src/interfaces/IPQVerifier.sol";
import {MockFalconVerifier} from "./mocks/MockFalconVerifier.sol";
import {MockRegistry, MockResolver} from "./mocks/MockENSv2.sol";

contract QuantumSafeCheckTest is Test {
    // ENSv2 role bits (RegistryRolesLib, PermissionedResolverLib).
    uint256 constant REGISTRAR = 1 << 0;
    uint256 constant RENEW = 1 << 16;
    uint256 constant SET_SUBREGISTRY = 1 << 20;
    uint256 constant SET_RESOLVER = 1 << 24;
    uint256 constant CAN_TRANSFER_ADMIN = (1 << 28) << 128;
    uint256 constant SET_TEXT = 1 << 4;
    uint256 constant ALL =
        0x11111111111111111111111111111111 << 128 | 0x11111111111111111111111111111111;

    PQAccountFactory factory;
    QuantumSafeCheck checker;
    MockRegistry eth;
    MockRegistry fleetRegistry;
    MockResolver scoutResolver;
    address root;
    address scout;
    address eoa = address(0xE0A);
    uint256 fleetId;
    uint256 scoutId;
    uint256 avatarKey = uint256(keccak256("avatar"));

    function setUp() public {
        MockFalconVerifier v = new MockFalconVerifier();
        PQAuthorizer authorizer =
            new PQAuthorizer(IPQVerifier(address(v)), IPQVerifier(address(v)), 1 days);
        bytes memory key = hex"01";
        bytes32 backup = keccak256("b");
        bytes32 id = keccak256(abi.encode(keccak256(key), backup));
        bytes32 action = keccak256(abi.encode(authorizer.REGISTER_TAG(), keccak256(key), backup));
        authorizer.register(
            key,
            backup,
            v.sign(
                v.setKey(key), authorizer.authorizationDigest(address(authorizer), id, action, 0)
            )
        );
        factory = new PQAccountFactory(authorizer);
        root = address(factory.create(id, "root"));
        scout = address(factory.create(id, "scout"));

        eth = new MockRegistry();
        fleetRegistry = new MockRegistry();
        scoutResolver = new MockResolver();
        checker = new QuantumSafeCheck(factory, IENSv2Registry(address(eth)));

        // The ETH registrar holds REGISTRAR | RENEW at the .eth root: governance, not checked.
        eth.grant(0, address(0xE7), REGISTRAR | RENEW);
        fleetId = eth.set("pqmfleet", root, address(0), IENSv2Registry(address(fleetRegistry)));
        eth.grant(fleetId, root, SET_SUBREGISTRY | SET_RESOLVER | CAN_TRANSFER_ADMIN);
        fleetRegistry.grant(0, root, REGISTRAR | RENEW);
        scoutId =
            fleetRegistry.set("scout", scout, address(scoutResolver), IENSv2Registry(address(0)));
        fleetRegistry.grant(scoutId, scout, SET_RESOLVER | CAN_TRANSFER_ADMIN);
        scoutResolver.grant(0, scout, ALL);
    }

    function labels() internal pure returns (string[] memory l) {
        l = new string[](2);
        l[0] = "scout";
        l[1] = "pqmfleet";
    }

    function sorted(address a, address b) internal pure returns (address[] memory c) {
        c = new address[](2);
        (c[0], c[1]) = a < b ? (a, b) : (b, a);
    }

    function sorted3(address a, address b, address x) internal pure returns (address[] memory c) {
        c = new address[](3);
        c[0] = a;
        c[1] = b;
        c[2] = x;
        for (uint256 i = 0; i < 3; i++) {
            for (uint256 j = i + 1; j < 3; j++) {
                if (c[j] < c[i]) (c[i], c[j]) = (c[j], c[i]);
            }
        }
    }

    function keys() internal view returns (uint256[] memory k) {
        k = new uint256[](1);
        k[0] = avatarKey;
    }

    function test_aFleetOfPQAccountsIsSafe() public view {
        (bool safe, string memory reason) = checker.check(labels(), sorted(root, scout), keys());
        assertTrue(safe, reason);
        assertTrue(checker.isQuantumSafe(labels(), sorted(root, scout), keys()));
    }

    function test_anEOAOwnerIsNotSafe() public {
        fleetRegistry.set("scout", eoa, address(scoutResolver), IENSv2Registry(address(0)));
        (bool safe, string memory reason) = checker.check(labels(), sorted(root, scout), keys());
        assertFalse(safe);
        assertEq(reason, "owner not PQ: scout");
    }

    function test_aHiddenRoleHolderFailsTheCount() public {
        fleetRegistry.grant(scoutId, eoa, SET_RESOLVER);
        // Not listed: the count no longer matches.
        assertFalse(checker.isQuantumSafe(labels(), sorted(root, scout), keys()));
        // Listed: it is not a PQAccount.
        assertFalse(checker.isQuantumSafe(labels(), sorted3(root, scout, eoa), keys()));
    }

    function test_rolesOnTheFleetRegistryRootMatter() public {
        fleetRegistry.grant(0, eoa, SET_RESOLVER);
        (bool safe, string memory reason) =
            checker.check(labels(), sorted3(root, scout, eoa), keys());
        assertFalse(safe);
        assertEq(reason, "registry root roles above scout");
    }

    function test_renewOnlyHoldersAreAllowed() public {
        fleetRegistry.grant(scoutId, eoa, RENEW);
        assertTrue(checker.isQuantumSafe(labels(), sorted3(root, scout, eoa), keys()));
    }

    function test_resolverRootAndRecordKeyRoles() public {
        scoutResolver.grant(avatarKey, eoa, SET_TEXT);
        (bool safe, string memory reason) =
            checker.check(labels(), sorted3(root, scout, eoa), keys());
        assertFalse(safe);
        assertEq(reason, "record key roles: scout");

        MockResolver other = new MockResolver();
        other.grant(0, eoa, SET_TEXT);
        fleetRegistry.set("scout", scout, address(other), IENSv2Registry(address(0)));
        (safe, reason) = checker.check(labels(), sorted3(root, scout, eoa), new uint256[](0));
        assertFalse(safe);
        assertEq(reason, "resolver roles: scout");
    }

    function test_anEOAOperatorIsNotSafe() public {
        fleetRegistry.approve(scout, eoa);
        (bool safe, string memory reason) =
            checker.check(labels(), sorted3(root, scout, eoa), keys());
        assertFalse(safe);
        assertEq(reason, "operator not PQ: scout");
    }

    function test_duplicateOrUnsortedCandidatesAreRefused() public {
        address[] memory dup = new address[](2);
        dup[0] = scout;
        dup[1] = scout;
        vm.expectRevert(QuantumSafeCheck.CandidatesNotSorted.selector);
        checker.check(labels(), dup, keys());
    }

    function test_theLeafNeedsAResolver() public {
        fleetRegistry.set("scout", scout, address(0), IENSv2Registry(address(0)));
        (, string memory reason) = checker.check(labels(), sorted(root, scout), keys());
        assertEq(reason, "leaf has no resolver");
    }

    function test_theFleetNameAloneAndMissingNames() public {
        string[] memory fleetOnly = new string[](1);
        fleetOnly[0] = "pqmfleet";
        (bool safe,) = checker.check(fleetOnly, sorted(root, scout), keys());
        assertFalse(safe); // the fleet name has no resolver here
        string[] memory missing = new string[](2);
        missing[0] = "ghost";
        missing[1] = "pqmfleet";
        (, string memory reason) = checker.check(missing, sorted(root, scout), keys());
        assertEq(reason, "no owner: ghost");
        vm.expectRevert(QuantumSafeCheck.InvalidName.selector);
        checker.check(new string[](0), sorted(root, scout), keys());
    }
}
