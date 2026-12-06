/**
 * The fleet's ENS deployment on an EVM chain (`config/ens-sepolia.json`, D-49), and how the
 * signing tool reviews the operator's requests there.
 *
 * The operator's key controls the fleet name. A request for it is either the key's registration
 * with `PQAuthorizer` on that chain, or a batch for the operator's `PQAccount`. A batch may only
 * contain the calls listed here, each checked against the known addresses; anything else makes
 * the tool refuse to sign.
 */
import {
  decodeFunctionData,
  getAddress,
  isAddressEqual,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((v): Address => getAddress(v));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((v): Hex => v.toLowerCase() as Hex);

export const evmDeploymentSchema = z.object({
  network: z.literal("sepolia"),
  chainId: z.number().int().positive(),
  authorizer: address,
  ens: z.object({ ethRegistry: address }),
  operator: z.object({ subjectId: bytes32.nullable(), account: address.nullable() }),
  fleet: z.object({
    name: z.string().regex(/^[a-z0-9-]+\.eth$/),
    registry: address.nullable(),
    expiry: z.string().regex(/^\d+$/).nullable(),
  }),
  identities: z.record(
    z.string(),
    z.object({ account: address.nullable(), resolver: address.nullable() }),
  ),
});
export type EvmDeployment = z.infer<typeof evmDeploymentSchema>;

export function parseEvmDeployment(raw: unknown): EvmDeployment {
  return evmDeploymentSchema.parse(raw);
}

/** Calls the operator's account may make in a signed batch. */
export const operatorCallsAbi = parseAbi([
  "function setParent(address parent, string label)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry)",
]);

/** Registry role names, for describing role grants (`RegistryRolesLib`). */
const ROLE_NAMES: readonly [bigint, string][] = [
  [1n << 0n, "REGISTRAR"],
  [1n << 4n, "REGISTER_RESERVED"],
  [1n << 8n, "SET_PARENT"],
  [1n << 12n, "UNREGISTER"],
  [1n << 16n, "RENEW"],
  [1n << 20n, "SET_SUBREGISTRY"],
  [1n << 24n, "SET_RESOLVER"],
  [1n << 28n, "CAN_TRANSFER"],
  [1n << 124n, "UPGRADE"],
];

export function describeRoles(bitmap: bigint): string {
  if (bitmap === 0n) return "none (the agent can only edit its own records)";
  const names: string[] = [];
  for (const [bit, name] of ROLE_NAMES) {
    if ((bitmap & bit) !== 0n) names.push(name);
    if ((bitmap & (bit << 128n)) !== 0n) names.push(`${name} admin`);
  }
  return names.join(", ");
}

export interface EvmCall {
  readonly target: Address;
  readonly value: bigint;
  readonly data: Hex;
}

/**
 * Describes one call of an operator batch, or returns a problem. Only linking the fleet
 * registry to the fleet name and registering a known agent's name to its known account and
 * resolver are allowed.
 */
export function reviewOperatorCall(
  call: EvmCall,
  d: EvmDeployment,
): { description: string } | { problem: string } {
  const fleetLabel = d.fleet.name.slice(0, -".eth".length);
  if (call.value !== 0n) return { problem: "A call sends ETH; operator batches never do." };
  if (d.fleet.registry === null || !isAddressEqual(call.target, d.fleet.registry)) {
    return { problem: `Call to ${call.target}, which is not the fleet registry.` };
  }
  let decoded;
  try {
    decoded = decodeFunctionData({ abi: operatorCallsAbi, data: call.data });
  } catch {
    return { problem: "A call to the fleet registry is not one the tool knows." };
  }
  if (decoded.functionName === "setParent") {
    const [parent, label] = decoded.args;
    if (!isAddressEqual(parent, d.ens.ethRegistry) || label !== fleetLabel) {
      return { problem: "setParent names a parent other than the fleet name." };
    }
    return { description: `Link the fleet registry to ${d.fleet.name}` };
  }
  const [label, owner, registry, resolver, roles, expiry] = decoded.args;
  const agent = d.identities[label];
  const name = `${label}.${d.fleet.name}`;
  if (agent?.account == null || agent.resolver == null) {
    return { problem: `"${label}" is not a known agent.` };
  }
  if (!isAddressEqual(owner, agent.account)) {
    return { problem: `${name} would go to ${owner}, not the ${label} agent's account.` };
  }
  if (!isAddressEqual(resolver, agent.resolver)) {
    return { problem: `${name} would use resolver ${resolver}, not the ${label} agent's own.` };
  }
  if (!isAddressEqual(registry, zeroAddress)) {
    return { problem: `${name} would get a subregistry; agent names have none.` };
  }
  if (d.fleet.expiry !== null && expiry > BigInt(d.fleet.expiry)) {
    return { problem: `${name} would outlive the fleet name.` };
  }
  return {
    description: `Register ${name} to the ${label} agent's account ${owner}, with its own resolver; roles: ${describeRoles(roles)}; expires ${new Date(Number(expiry) * 1_000).toISOString().slice(0, 10)}`,
  };
}
