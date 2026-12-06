import { describe, expect, it } from "vitest";
import { domainSeparator, recoverTypedDataAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  RESOLVER_ALL_ROLES,
  agentRegistrationKey,
  consentTypedData,
  decodeAccountList,
  decodeConsentProof,
  dnsEncode,
  encodeAccountList,
  encodeConsentProof,
  erc7930Evm,
  evmCoinType,
  formatPqKey,
  formatSignedRefs,
  parsePqKey,
  parseSignedRefs,
  recordBytes,
  recordResource,
  recordsDigest,
  type PqKeyRecord,
  type RecordRef,
} from "../src/index.js";

const A: Address = "0x1111111111111111111111111111111111111111";
const B: Address = "0x2222222222222222222222222222222222222222";

describe("ENSIP-25", () => {
  it("encodes the registry as in the ENSIP's example", () => {
    expect(erc7930Evm(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432")).toBe(
      "0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432",
    );
    expect(agentRegistrationKey(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", 167n)).toBe(
      "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]",
    );
  });

  it("pads odd-length chain references (Sepolia is 0xaa36a7)", () => {
    expect(erc7930Evm(11_155_111, A)).toBe(`0x0001000003aa36a714${A.slice(2)}`);
  });
});

describe("ENSIP-28", () => {
  it("uses the domain separator the ENSIP gives for Sepolia", () => {
    const typed = consentTypedData({
      recordsChainId: 11_155_111,
      name: "mm.pqmarkets.eth",
      accountChainId: 296,
      account: A,
      expiresAt: 1n,
    });
    expect(domainSeparator({ domain: typed.domain })).toBe(
      "0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6",
    );
  });

  it("round-trips the account list and the proof, and a signed consent recovers", async () => {
    expect(decodeAccountList(encodeAccountList([A, B]))).toEqual([A, B]);
    expect(() => decodeAccountList("0x1234")).toThrow();
    const signer = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const typed = consentTypedData({
      recordsChainId: 11_155_111,
      name: "mm.pqmarkets.eth",
      accountChainId: 296,
      account: signer.address,
      expiresAt: 1_830_000_000n,
    });
    const signature = await signer.signTypedData(typed);
    const proof = decodeConsentProof(encodeConsentProof(1_830_000_000n, signature));
    expect(proof.expiresAt).toBe(1_830_000_000n);
    expect(await recoverTypedDataAddress({ ...typed, signature: proof.signature })).toBe(
      signer.address,
    );
  });
});

describe("records", () => {
  const refs: RecordRef[] = [
    { kind: "text", key: "pqm.hedera" },
    { kind: "data", key: "accounts[296]" },
    { kind: "addr", coinType: evmCoinType(296) },
  ];
  const values: Hex[] = [
    recordBytes({ kind: "text", key: "pqm.hedera" }, "hedera:testnet:0.0.5"),
    "0x01",
    A,
  ];

  it("parses what it formats and rejects junk", () => {
    const text = formatSignedRefs(refs);
    expect(text).toBe("text:pqm.hedera,data:accounts[296],addr:2147483944");
    expect(parseSignedRefs(text)).toEqual(refs);
    expect(() => parseSignedRefs("nope")).toThrow();
    expect(() => parseSignedRefs("addr:x")).toThrow();
    expect(() => formatSignedRefs([{ kind: "text", key: "a,b" }])).toThrow();
  });

  it("binds the digest to the name, the account and every value", () => {
    const base = { chainId: 11_155_111n, name: "mm.pqmarkets.eth", account: A, refs, values };
    const d = recordsDigest(base);
    expect(recordsDigest({ ...base, name: "mm.pqrnarkets.eth" })).not.toBe(d);
    expect(recordsDigest({ ...base, account: B })).not.toBe(d);
    expect(recordsDigest({ ...base, values: [values[0] ?? "0x", "0x02", A] })).not.toBe(d);
    expect(recordsDigest({ ...base, chainId: 1n })).not.toBe(d);
  });

  it("DNS-encodes names", () => {
    expect(dnsEncode("mm.pqmarkets.eth")).toBe("0x026d6d0970716d61726b6574730365746800");
  });

  it("round-trips the key record", () => {
    const r: PqKeyRecord = {
      algorithm: "falcon-512",
      subject: `0x${"ab".repeat(32)}`,
      keyHash: `0x${"cd".repeat(32)}`,
      authorizerChainId: 11_155_111,
      authorizer: "0x6B54C48124Aa4eB237D7508484b9aE34E9847cD3" as const,
    };
    expect(parsePqKey(formatPqKey(r))).toEqual(r);
    expect(() => parsePqKey("falcon-512;subject=0x1")).toThrow();
  });

  it("computes resolver resources as PermissionedResolverLib does", () => {
    // keccak256(bytes(key)) and keccak256(abi.encodePacked(uint256 coinType)).
    expect(recordResource({ kind: "text", key: "status" })).toBe(
      0xcd423760c9650eb549b1615f6cf96d420e32aadcea2ff5fe11c26457244adcc1n,
    );
    expect(recordResource({ kind: "addr", coinType: 60n })).toBe(
      0xc6bb06cb7f92603de181bf256cd16846b93b752a170ff24824098b31aa008a7en,
    );
  });

  it("grants every resolver role and admin role", () => {
    expect(RESOLVER_ALL_ROLES & 1n).toBe(1n);
    expect(RESOLVER_ALL_ROLES >> 128n).toBe(RESOLVER_ALL_ROLES & ((1n << 128n) - 1n));
  });
});
