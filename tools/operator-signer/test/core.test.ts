import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { falconKeygen, falconKeyHash } from "@pqm/pq";
import { parseNetworkConfig, signingRequestSchema, type NetworkConfig } from "@pqm/shared";
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import {
  createOperatorKeys,
  registrationBundle,
  registrationRequest,
  signRequest,
} from "../src/core.js";
import { decryptKeyFile, encryptKeyFile, KeyFileError, parseKeyFile } from "../src/keyfile.js";

const PASS = "correct horse battery staple";
const vectors = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../contracts/test/vectors/pq-vectors.json"),
    "utf8",
  ),
) as {
  environment: Record<string, string>;
  subjectId: string;
  steps: Record<string, { digest: string }>;
};

describe("key files", () => {
  const falcon = falconKeygen(new Uint8Array(48).fill(1));
  const file = encryptKeyFile(
    {
      algorithm: "falcon-512",
      role: "test",
      ...falcon,
      fingerprint: falconKeyHash(falcon.publicKey),
    },
    PASS,
  );

  it("round-trips through JSON with the right passphrase", () => {
    const parsed = parseKeyFile(JSON.stringify(file));
    expect(decryptKeyFile(parsed, PASS)).toEqual(falcon.secretKey);
  });

  it("rejects a wrong passphrase", () => {
    expect(() => decryptKeyFile(file, `${PASS}!`)).toThrow(KeyFileError);
  });

  it("rejects a file whose public key was swapped", () => {
    const other = falconKeygen(new Uint8Array(48).fill(2));
    const edited = {
      ...file,
      publicKey: `0x${Buffer.from(other.publicKey).toString("hex")}` as const,
    };
    expect(() => decryptKeyFile(edited, PASS)).toThrow(KeyFileError);
  });

  it("refuses short passphrases", () => {
    expect(() =>
      encryptKeyFile(
        { algorithm: "falcon-512", role: "t", ...falcon, fingerprint: "0x00" },
        "short",
      ),
    ).toThrow(/at least 12/);
  });
});

describe("registration and signing", () => {
  const env = vectors.environment;
  const config: NetworkConfig = parseNetworkConfig({
    ...testnet,
    contracts: { authorizer: env.authorizer, treasury: env.treasury },
  });
  const keys = createOperatorKeys(PASS);

  it("creates three distinct keys with the right algorithms", () => {
    expect([keys.primary.algorithm, keys.backup.algorithm, keys.offline.algorithm]).toEqual([
      "falcon-512",
      "ml-dsa-44",
      "slh-dsa-shake-128s",
    ]);
  });

  it("signs a registration that names the key being registered", () => {
    const request = registrationRequest(config, keys.primary, keys.backup);
    const secret = decryptKeyFile(keys.primary, PASS);
    const response = signRequest(request, [config], keys.primary, secret);
    const bundle = registrationBundle(request, response, keys.primary, keys.backup);
    expect(bundle.subjectId).toBe(request.subjectId);
    expect(bundle.signature).toHaveLength(2 + 2 * (40 + 32 * 32));
  });

  it("refuses to sign a request with problems", () => {
    const request = signingRequestSchema.parse({
      format: "pqm.signing-request.v1",
      id: "bad",
      network: "testnet",
      chainId: 296,
      authorizer: env.authorizer,
      consumer: "0x9999999999999999999999999999999999999999",
      subjectId: vectors.subjectId,
      nonce: "1",
      action: {
        type: "treasury.release",
        token: "0x0000000000000000000000000000000000000000",
        amount: "1",
        recipient: env.operatingAccount,
      },
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    expect(() =>
      signRequest(request, [config], keys.primary, decryptKeyFile(keys.primary, PASS)),
    ).toThrow(/Refusing to sign/);
  });

  it("refuses the wrong kind of key", () => {
    const request = registrationRequest(config, keys.primary, keys.backup);
    expect(() =>
      signRequest(request, [config], keys.backup, decryptKeyFile(keys.backup, PASS)),
    ).toThrow(/falcon-512 key/);
  });
});
