/**
 * Mirror node REST client. Balances, HCS reads and read-only contract calls all go through the
 * mirror node, so they never depend on the JSON-RPC relay (D-19).
 */
import type { TopicMessage } from "@pqm/shared";
import type { Address, Hex } from "viem";

/** Error from the mirror node, with the HTTP status. */
export class MirrorError extends Error {
  override readonly name = "MirrorError";
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface RawTopicMessage {
  consensus_timestamp: string;
  message: string;
  sequence_number: number;
  chunk_info: {
    initial_transaction_id: { account_id: string; nonce: number; transaction_valid_start: string };
    number: number;
    total: number;
  } | null;
}

interface RawAccount {
  account: string;
  evm_address: string | null;
  balance: { balance: number; tokens: { token_id: string; balance: number }[] };
}

/** A logical topic message plus the HCS sequence number of its last chunk. */
export interface MirrorTopicMessage extends TopicMessage {
  readonly lastSequenceNumber: number;
}

export interface AccountInfo {
  readonly accountId: string;
  readonly evmAddress: Address | null;
  readonly tinybars: bigint;
  readonly tokens: ReadonlyMap<string, bigint>;
}

const decodeBase64 = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export class MirrorClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private async get<T>(path: string): Promise<T> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new MirrorError(response.status, `GET ${path}: ${await response.text()}`);
    }
    return (await response.json()) as T;
  }

  /** Account balance and identity, by `0.0.N` ID or EVM address. */
  async getAccount(idOrAddress: string): Promise<AccountInfo> {
    const raw = await this.get<RawAccount>(`/api/v1/accounts/${idOrAddress}`);
    return {
      accountId: raw.account,
      evmAddress: raw.evm_address as Address | null,
      tinybars: BigInt(raw.balance.balance),
      tokens: new Map(raw.balance.tokens.map((t) => [t.token_id, BigInt(t.balance)])),
    };
  }

  /**
   * Every logical message on a topic after HCS sequence number `afterSequence`, in order, with
   * chunked messages reassembled. An incomplete trailing chunk group is left out.
   */
  async getTopicMessages(topicId: string, afterSequence = 0): Promise<MirrorTopicMessage[]> {
    const out: MirrorTopicMessage[] = [];
    const pending = new Map<string, { parts: Uint8Array[]; total: number; first: string }>();
    // The mirror node rejects `gt:0`, so the filter is written as `gte:` the next number.
    let path: string | null =
      `/api/v1/topics/${topicId}/messages?order=asc&limit=100&sequencenumber=gte:${(afterSequence + 1).toString()}`;
    while (path !== null) {
      const page: { messages: RawTopicMessage[]; links: { next: string | null } } =
        await this.get(path);
      for (const m of page.messages) {
        const bytes = decodeBase64(m.message);
        const chunk = m.chunk_info;
        if (chunk === null || chunk.total === 1) {
          out.push({
            bytes,
            consensusTimestamp: m.consensus_timestamp,
            lastSequenceNumber: m.sequence_number,
          });
          continue;
        }
        const id = chunk.initial_transaction_id;
        const key = `${id.account_id}@${id.transaction_valid_start}#${id.nonce.toString()}`;
        const group = pending.get(key) ?? {
          parts: [],
          total: chunk.total,
          first: m.consensus_timestamp,
        };
        group.parts[chunk.number - 1] = bytes;
        pending.set(key, group);
        if (group.parts.filter(Boolean).length === group.total) {
          pending.delete(key);
          const size = group.parts.reduce((n, p) => n + p.length, 0);
          const joined = new Uint8Array(size);
          let offset = 0;
          for (const part of group.parts) {
            joined.set(part, offset);
            offset += part.length;
          }
          out.push({
            bytes: joined,
            consensusTimestamp: group.first,
            lastSequenceNumber: m.sequence_number,
          });
        }
      }
      path = page.links.next;
    }
    return out;
  }

  /**
   * Contract call simulated by the mirror node on Hedera's own EVM; nothing is sent. `value` is in
   * tinybars. Throws `MirrorError` with the revert data if the call would revert.
   */
  async call(to: Address, data: Hex, from?: Address, gas = 15_000_000, value = 0n): Promise<Hex> {
    return this.contractCall({ to, data, from, gas, value: Number(value), estimate: false });
  }

  /** Gas the mirror node estimates for a call, by simulation. */
  async estimateGas(to: Address, data: Hex, from: Address, value = 0n): Promise<bigint> {
    return BigInt(
      await this.contractCall({ to, data, from, value: Number(value), estimate: true }),
    );
  }

  private async contractCall(body: Record<string, unknown>): Promise<Hex> {
    const response = await this.fetcher(`${this.baseUrl}/api/v1/contracts/call`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ block: "latest", ...body }),
    });
    if (!response.ok) {
      throw new MirrorError(response.status, `contracts/call: ${await response.text()}`);
    }
    return ((await response.json()) as { result: Hex }).result;
  }

  /** Current HBAR exchange rate: how many US cents one HBAR is worth, as a fraction. */
  async getExchangeRate(): Promise<{ centEquivalent: bigint; hbarEquivalent: bigint }> {
    const raw = await this.get<{
      current_rate: { cent_equivalent: number; hbar_equivalent: number };
    }>("/api/v1/network/exchangerate");
    return {
      centEquivalent: BigInt(raw.current_rate.cent_equivalent),
      hbarEquivalent: BigInt(raw.current_rate.hbar_equivalent),
    };
  }

  /** Serial numbers of the NFTs of `tokenId` that `accountId` holds. */
  async getAccountNftSerials(accountId: string, tokenId: string): Promise<bigint[]> {
    const raw = await this.get<{ nfts: { serial_number: number }[] }>(
      `/api/v1/accounts/${accountId}/nfts?token.id=${tokenId}&limit=100`,
    );
    return raw.nfts.map((n) => BigInt(n.serial_number));
  }

  /** The fungible-token allowance `ownerId` has granted `spenderId` (0 if none). */
  async getTokenAllowance(ownerId: string, tokenId: string, spenderId: string): Promise<bigint> {
    const raw = await this.get<{ allowances: { amount: number; spender: string }[] }>(
      `/api/v1/accounts/${ownerId}/allowances/tokens?token.id=${tokenId}&spender.id=${spenderId}`,
    );
    return BigInt(raw.allowances.find((a) => a.spender === spenderId)?.amount ?? 0);
  }

  /**
   * The HBAR fee charged for an EVM transaction, by hash: the fee on its Hedera record, which
   * includes the gas actually charged (at least 80% of the gas limit on Hedera).
   */
  async getEvmTransactionFee(hash: Hex): Promise<{ result: string; chargedFeeTinybars: bigint }> {
    const result = await this.get<{ timestamp: string; result: string }>(
      `/api/v1/contracts/results/${hash}`,
    );
    const raw = await this.get<{ transactions: { charged_tx_fee: number; name: string }[] }>(
      `/api/v1/transactions?timestamp=${result.timestamp}`,
    );
    const tx =
      raw.transactions.find((t) => t.name === "ETHEREUMTRANSACTION") ?? raw.transactions[0];
    if (tx === undefined) throw new MirrorError(404, `no record for ${hash}`);
    return { result: result.result, chargedFeeTinybars: BigInt(tx.charged_tx_fee) };
  }

  /** Fee and result of a transaction, by its Hedera transaction ID (`0.0.N-sss-nnn`). */
  async getTransaction(
    transactionId: string,
  ): Promise<{ result: string; chargedFeeTinybars: bigint }> {
    const raw = await this.get<{ transactions: { result: string; charged_tx_fee: number }[] }>(
      `/api/v1/transactions/${transactionId}`,
    );
    const tx = raw.transactions[0];
    if (tx === undefined) throw new MirrorError(404, `transaction ${transactionId} not found`);
    return { result: tx.result, chargedFeeTinybars: BigInt(tx.charged_tx_fee) };
  }

  /** Result of an EVM transaction by hash. */
  async getContractResult(
    hash: Hex,
  ): Promise<{ result: string; gasUsed: bigint; gasLimit: bigint }> {
    const raw = await this.get<{ result: string; gas_used: number; gas_limit: number }>(
      `/api/v1/contracts/results/${hash}`,
    );
    return { result: raw.result, gasUsed: BigInt(raw.gas_used), gasLimit: BigInt(raw.gas_limit) };
  }
}
