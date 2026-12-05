/** Conversions between Hedera entity IDs (`0.0.N`) and their long-zero EVM addresses. */
import { getAddress, type Address } from "viem";

const ENTITY_ID = /^0\.0\.(\d+)$/;
const LONG_ZERO_PREFIX = "0x000000000000000000000000";

/** Returns true for a Hedera entity ID in `0.0.N` form. */
export function isEntityId(value: string): boolean {
  return ENTITY_ID.test(value);
}

/** Long-zero EVM address of a Hedera entity, e.g. `0.0.429274` -> `0x...068cda`. */
export function entityIdToAddress(entityId: string): Address {
  const match = ENTITY_ID.exec(entityId);
  if (match?.[1] === undefined) throw new Error(`not a Hedera entity ID: ${entityId}`);
  const num = BigInt(match[1]);
  if (num >= 2n ** 64n) throw new Error(`entity number too large: ${entityId}`);
  return getAddress(`0x${num.toString(16).padStart(40, "0")}`);
}

/** Entity ID of a long-zero address, or `undefined` for any other (alias) address. */
export function addressToEntityId(address: Address): string | undefined {
  const lower = address.toLowerCase();
  if (!lower.startsWith(LONG_ZERO_PREFIX)) return undefined;
  return `0.0.${BigInt(`0x${lower.slice(LONG_ZERO_PREFIX.length)}`).toString()}`;
}
