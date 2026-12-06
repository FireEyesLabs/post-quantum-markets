/**
 * Pays an agent by its ENS name, after the checks in `@pqm/ens` (brief §7.1): the name must be
 * quantum-safe up to the fleet name, its records must carry a valid post-quantum signature from
 * the owning account, its key record must match the authorizer, and the key must match the one
 * pinned on first use. Any failure refuses the payment.
 *
 *   pay-by-name.ts <name> [<name> …] [--pay <hbar>]
 *
 * Without `--pay` it only reports. With it, each name that passes is paid that much HBAR on
 * Hedera testnet from the builder's deployer account, to the Hedera account in the signed records.
 * Pins are kept in `tools/ops/.ens-pins.json` (git-ignored).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  AccountId,
  Client,
  Hbar,
  HbarUnit,
  PrivateKey,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { inspectAgent, type AgentReport, type Pin, type PinStore } from "@pqm/ens";
import { createPublicClient, http, type Address } from "viem";
import { sepolia } from "viem/chains";

import { REPO, accountIdOf, loadConfig, loadDeployer, log } from "./common.js";

const args = process.argv.slice(2);
const payIndex = args.indexOf("--pay");
const amount = payIndex >= 0 ? args[payIndex + 1] : undefined;
const names = payIndex < 0 ? args : [...args.slice(0, payIndex), ...args.slice(payIndex + 2)];
if (names.length === 0) throw new Error("usage: pay-by-name.ts <name> [<name> …] [--pay <hbar>]");
if (payIndex >= 0 && (amount === undefined || !(Number(amount) > 0) || Number(amount) > 1)) {
  throw new Error("--pay takes an HBAR amount above 0 and at most 1");
}

const deployment = JSON.parse(
  readFileSync(resolve(REPO, "packages/shared/config/ens-sepolia.json"), "utf8"),
) as {
  chainId: number;
  ens: { universalResolver: Address; ethRegistry: Address };
  contracts: { quantumSafeCheck: Address | null };
};
if (deployment.contracts.quantumSafeCheck === null)
  throw new Error("QuantumSafeCheck not deployed");

class FilePinStore implements PinStore {
  constructor(private readonly path: string) {}
  private read(): Record<string, Pin> {
    return existsSync(this.path)
      ? (JSON.parse(readFileSync(this.path, "utf8")) as Record<string, Pin>)
      : {};
  }
  get(name: string): Promise<Pin | undefined> {
    return Promise.resolve(this.read()[name]);
  }
  set(name: string, pin: Pin): Promise<void> {
    writeFileSync(this.path, `${JSON.stringify({ ...this.read(), [name]: pin }, null, 2)}\n`);
    return Promise.resolve();
  }
}

const client = createPublicClient({
  chain: sepolia,
  transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
});
const pins = new FilePinStore(resolve(REPO, "tools/ops/.ens-pins.json"));

function print(r: AgentReport): void {
  const mark = (ok: boolean): string => (ok ? "ok  " : "FAIL");
  log(`\n${r.name}`);
  log(`  owner            ${r.owner ?? "none"}`);
  log(`  ${mark(r.quantumSafe.ok)} quantum-safe   ${r.quantumSafe.reason}`);
  log(`  ${mark(r.recordsSigned.ok)} records signed ${r.recordsSigned.reason}`);
  log(`  ${mark(r.pqKey.ok)} key record     ${r.pqKey.reason}`);
  log(`  trust            ${r.trust}`);
  log(`  Hedera account   ${r.hederaAccount ?? "none"}`);
  log(`  payment assets   ${r.payment.join(", ") || "none"}`);
  for (const a of r.operatedAccounts) {
    log(
      `  operates         ${a.account} on chain ${a.chainId}: ${a.verified ? "consent verified" : (a.reason ?? "")}`,
    );
  }
  log(`  status           ${r.status ?? "none"}`);
  log(r.payable ? "  => PAYABLE" : `  => REFUSED: ${r.refusals.join("; ")}`);
}

const reports: AgentReport[] = [];
for (const name of names) {
  const report = await inspectAgent(
    client,
    {
      chainId: deployment.chainId,
      universalResolver: deployment.ens.universalResolver,
      ethRegistry: deployment.ens.ethRegistry,
      quantumSafeCheck: deployment.contracts.quantumSafeCheck,
    },
    name,
    pins,
  );
  print(report);
  reports.push(report);
}

if (amount !== undefined) {
  const config = loadConfig();
  if (config.network !== "testnet") throw new Error("this script only pays on testnet");
  const deployer = loadDeployer();
  const payer = await accountIdOf(config, deployer.account.address);
  const hedera = Client.forTestnet().setOperator(
    payer,
    PrivateKey.fromStringECDSA(deployer.privateKey),
  );
  for (const r of reports) {
    if (!r.payable || r.hederaAccount === null) continue;
    const to = AccountId.fromString(r.hederaAccount.split(":")[2] ?? "");
    const value = Hbar.from(amount, HbarUnit.Hbar);
    const tx = await new TransferTransaction()
      .addHbarTransfer(payer, value.negated())
      .addHbarTransfer(to, value)
      .setTransactionMemo(`pay-by-name ${r.name}`)
      .execute(hedera);
    const receipt = await tx.getReceipt(hedera);
    log(
      `\nPaid ${amount} HBAR to ${r.name} (${to.toString()}): ${receipt.status.toString()}, tx ${tx.transactionId.toString()}`,
    );
  }
  hedera.close();
}
