import {
  concatHex,
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  stringToBytes,
  type Address,
} from "viem";
import { describe, expect, it } from "vitest";

import { fleetNames, migrationTypedData } from "../src/ens-page.js";

const k = (s: string) => keccak256(stringToBytes(s));

describe("migration statement", () => {
  it("hashes exactly as PQNameMigrator.migrationDigest does", () => {
    const args = {
      migrator: "0x00000000000000000000000000000000000000a1" as Address,
      chainId: 11_155_111,
      registry: "0x00000000000000000000000000000000000000b2" as Address,
      tokenId: 123n,
      holder: "0x00000000000000000000000000000000000000c3" as Address,
      account: "0x00000000000000000000000000000000000000d4" as Address,
      deadline: 1_800_000_000n,
    };
    // The contract's own construction, step by step.
    const domain = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
        ],
        [
          k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
          k("PQNameMigrator"),
          k("1"),
          BigInt(args.chainId),
          args.migrator,
        ],
      ),
    );
    const struct = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "address" },
          { type: "uint256" },
          { type: "address" },
          { type: "address" },
          { type: "uint256" },
        ],
        [
          k(
            "Migration(address registry,uint256 tokenId,address holder,address account,uint256 deadline)",
          ),
          args.registry,
          args.tokenId,
          args.holder,
          args.account,
          args.deadline,
        ],
      ),
    );
    expect(hashTypedData(migrationTypedData(args))).toBe(
      keccak256(concatHex(["0x1901", domain, struct])),
    );
  });

  it("lists the fleet's names", () => {
    expect(fleetNames()).toEqual([
      "pqmarkets.eth",
      "scout.pqmarkets.eth",
      "strategist.pqmarkets.eth",
      "risk.pqmarkets.eth",
      "mm.pqmarkets.eth",
    ]);
  });
});
