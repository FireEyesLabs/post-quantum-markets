/** Minimal ABIs for the ENSv2 contracts on Sepolia and for this project's ENS contracts. */
import { parseAbi } from "viem";

export const universalResolverAbi = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
]);

export const registryAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function getOwner(uint256 anyId) view returns (address)",
  "function getTokenId(uint256 anyId) view returns (uint256)",
  "function getExpiry(uint256 anyId) view returns (uint64)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function roles(uint256 anyId, address account) view returns (uint256)",
  "function roleCount(uint256 anyId) view returns (uint256)",
  "function isEmancipated() view returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
  "function setParent(address parent, string label)",
  "function getParent() view returns (address parent, string label)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function setResolver(uint256 anyId, address resolver)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants)",
]);

export const resolverAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
  "function data(bytes32 node, string key) view returns (bytes)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
  "function resolve(bytes name, bytes data) view returns (bytes)",
  "function setText(bytes name, string key, string value)",
  "function setData(bytes name, string key, bytes value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
]);

export const ethRegistrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function commitmentAt(bytes32 commitment) view returns (uint64)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);

export const verifiableFactoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);

export const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

/** ERC-8004 identity registry (an ERC-721). */
export const agentRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function tokenURI(uint256 agentId) view returns (string)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

export const pqAccountAbi = parseAbi([
  "struct Call { address target; uint256 value; bytes data; }",
  "function execute(Call[] calls, uint256 nonce, bytes signature) payable returns (bytes[])",
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
  "function erc1271Digest(bytes32 hash) view returns (bytes32)",
  "function SUBJECT() view returns (bytes32)",
  "function AUTHORIZER() view returns (address)",
]);

export const pqAccountFactoryAbi = parseAbi([
  "function create(bytes32 subjectId, bytes32 salt) returns (address)",
  "function predict(bytes32 subjectId, bytes32 salt) view returns (address)",
  "function isAccount(address account) view returns (bool)",
]);

export const pqAuthorizerAbi = parseAbi([
  "struct Subject { address falconKey; uint64 nonce; uint64 recoveryNonce; bytes32 backupKeyCodeHash; }",
  "function getSubject(bytes32 subjectId) view returns (Subject)",
  "function register(bytes falconKey, bytes32 backupKeyCodeHash, bytes signature) returns (bytes32)",
]);

export const quantumSafeCheckAbi = parseAbi([
  "function check(string[] labels, address[] candidates, uint256[] recordKeys) view returns (bool safe, string reason)",
  "function isQuantumSafe(string[] labels, address[] candidates, uint256[] recordKeys) view returns (bool)",
]);

export const nameMigratorAbi = parseAbi([
  "function migrationDigest(address registry, uint256 tokenId, address holder, address account, uint256 deadline) view returns (bytes32)",
  "function migrate(address registry, uint256 tokenId, address holder, address account, uint256 deadline, bytes holderSignature, bytes pqSignature)",
  "function used(bytes32 digest) view returns (bool)",
]);

/** ENSv2 registry roles (`RegistryRolesLib`). */
export const REGISTRY_ROLES = {
  REGISTRAR: 1n << 0n,
  SET_PARENT: 1n << 8n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER: 1n << 28n,
} as const;

/** Every `PermissionedResolver` role, with its admin role. */
export const RESOLVER_ALL_ROLES = (() => {
  const roles = [0n, 4n, 8n, 12n, 16n, 20n, 24n, 28n, 120n, 124n].reduce(
    (acc, shift) => acc | (1n << shift),
    0n,
  );
  return roles | (roles << 128n);
})();

export const admin = (role: bigint): bigint => role << 128n;
