/**
 * HCS submission through `@hiero-ledger/sdk`. In Workers the SDK's browser build talks gRPC-web
 * over `fetch` (D-01), so HCS writes never depend on the JSON-RPC relay (D-19).
 */
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";

/** Result of an HCS submission: the sequence number of the last chunk. */
export interface HcsSubmitResult {
  readonly sequenceNumber: number;
  readonly transactionIds: readonly string[];
}

/** Error raised when HCS rejects a submission. */
export class HcsSubmitError extends Error {
  override readonly name = "HcsSubmitError";
}

/** Creates an SDK client for `network` that pays with the agent's ECDSA account. */
export function createHederaClient(
  network: "testnet" | "mainnet",
  accountId: string,
  privateKeyHex: string,
): Client {
  const client = network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  return client.setOperator(accountId, PrivateKey.fromStringECDSA(privateKeyHex));
}

/** Submits `bytes` to `topicId`, chunking messages over 1024 bytes, and waits for consensus. */
export async function submitTopicMessage(
  client: Client,
  topicId: string,
  bytes: Uint8Array,
  maxChunks = 5,
): Promise<HcsSubmitResult> {
  const tx = new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(bytes)
    .setMaxChunks(maxChunks);
  const responses = await tx.executeAll(client);
  const transactionIds: string[] = [];
  let sequenceNumber = 0;
  for (const response of responses) {
    const receipt = await response.getReceipt(client);
    if (receipt.status.toString() !== "SUCCESS") {
      throw new HcsSubmitError(`HCS submit to ${topicId} failed: ${receipt.status.toString()}`);
    }
    transactionIds.push(response.transactionId.toString());
    sequenceNumber = receipt.topicSequenceNumber?.toNumber() ?? sequenceNumber;
  }
  return { sequenceNumber, transactionIds };
}
