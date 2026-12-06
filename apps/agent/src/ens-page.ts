/**
 * The fleet's ENS page (brief §7.1), public and read-only on the server side:
 *
 * - `GET /ens` lists the fleet's names and checks any name with the pay-by-name checks
 *   (`?name=`), rendered on the server with no script.
 * - `GET /ens/api/inspect/:name` returns the same report as JSON.
 * - The migration form moves a `.eth` name the visitor holds into their `PQAccount` with
 *   `PQNameMigrator`. The server only reads the chain and encodes calls; the visitor's wallet
 *   signs the statement and sends the transactions, and their post-quantum signature is pasted
 *   in from their own signing tool.
 *
 * Nothing here holds a key. Sepolia is read through a public RPC.
 */
import {
  inspectAgent,
  nameMigratorAbi,
  pqAccountAbi,
  pqAccountFactoryAbi,
  registryAbi,
  type AgentReport,
  type EnsDeployment,
} from "@pqm/ens";
import { parseEvmDeployment, type EvmDeployment } from "@pqm/shared";
import ensSepolia from "@pqm/shared/config/ens-sepolia.json" with { type: "json" };
import { Hono } from "hono";
import { html, raw } from "hono/html";
import {
  createPublicClient,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  http,
  isAddress,
  isAddressEqual,
  isHex,
  labelhash,
  recoverTypedDataAddress,
  type Address,
} from "viem";
import { sepolia } from "viem/chains";

const RPC = "https://ethereum-sepolia-rpc.publicnode.com";

interface Deployment {
  chainId: number;
  ens: { universalResolver: Address; ethRegistry: Address };
  contracts: {
    factory: Address | null;
    quantumSafeCheck: Address | null;
    migrator: Address | null;
  };
  fleet: { name: string };
  identities: Record<string, { account: Address | null }>;
  demo: { lookalike: string; impostor: string };
}
const deployment = ensSepolia as unknown as Deployment;

/** The deployment as the signing review needs it (operator account, fleet registry, agents). */
export const ensDeployment = (): EvmDeployment => parseEvmDeployment(ensSepolia);

function client() {
  return createPublicClient({ chain: sepolia, transport: http(RPC) });
}

function clientDeployment(): EnsDeployment | null {
  const qsc = deployment.contracts.quantumSafeCheck;
  if (qsc === null) return null;
  return {
    chainId: deployment.chainId,
    universalResolver: deployment.ens.universalResolver,
    ethRegistry: deployment.ens.ethRegistry,
    quantumSafeCheck: qsc,
  };
}

const NAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/;

export const fleetNames = (): string[] => {
  const fleet = deployment.fleet.name;
  return [fleet, ...["scout", "strategist", "risk", "mm"].map((l) => `${l}.${fleet}`)];
};

// ---------------------------------------------------------------------------------------------
// Migration statement
// ---------------------------------------------------------------------------------------------

/** The EIP-712 statement `PQNameMigrator.migrationDigest` hashes. Exported for tests. */
export function migrationTypedData(args: {
  migrator: Address;
  chainId: number;
  registry: Address;
  tokenId: bigint;
  holder: Address;
  account: Address;
  deadline: bigint;
}) {
  return {
    domain: {
      name: "PQNameMigrator",
      version: "1",
      chainId: args.chainId,
      verifyingContract: args.migrator,
    },
    types: {
      Migration: [
        { name: "registry", type: "address" },
        { name: "tokenId", type: "uint256" },
        { name: "holder", type: "address" },
        { name: "account", type: "address" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Migration" as const,
    message: {
      registry: args.registry,
      tokenId: args.tokenId,
      holder: args.holder,
      account: args.account,
      deadline: args.deadline,
    },
  };
}

interface MigrationInput {
  name: string;
  account: Address;
  holder: Address;
  deadline: bigint;
}

function parseMigrationInput(body: Record<string, unknown>): MigrationInput | string {
  const name = typeof body.name === "string" ? body.name.trim().toLowerCase() : "";
  if (!/^[a-z0-9-]+\.eth$/.test(name)) return "only second-level .eth names can be moved here";
  if (typeof body.account !== "string" || !isAddress(body.account)) return "bad account address";
  if (typeof body.holder !== "string" || !isAddress(body.holder)) return "bad holder address";
  const now = Math.floor(Date.now() / 1_000);
  const deadline =
    typeof body.deadline === "string" && /^\d+$/.test(body.deadline)
      ? BigInt(body.deadline)
      : BigInt(now + 3_600);
  if (deadline <= BigInt(now) || deadline > BigInt(now + 86_400)) {
    return "deadline must be within the next day";
  }
  return { name, account: getAddress(body.account), holder: getAddress(body.holder), deadline };
}

async function prepareMigration(input: MigrationInput) {
  const c = client();
  const { factory, migrator } = deployment.contracts;
  if (factory === null || migrator === null) throw new Error("migrator not deployed");
  const registry = deployment.ens.ethRegistry;
  const isAccount = await c.readContract({
    address: factory,
    abi: pqAccountFactoryAbi,
    functionName: "isAccount",
    args: [input.account],
  });
  if (!isAccount) return { error: "the account is not a PQAccount from the fleet's factory" };
  const id = BigInt(labelhash(input.name.slice(0, -4)));
  const owner = await c.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "getOwner",
    args: [id],
  });
  if (!isAddressEqual(owner, input.holder)) return { error: `the name is held by ${owner}` };
  const tokenId = await c.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "getTokenId",
    args: [id],
  });
  const typed = migrationTypedData({
    migrator,
    chainId: deployment.chainId,
    registry,
    tokenId,
    holder: input.holder,
    account: input.account,
    deadline: input.deadline,
  });
  const digest = await c.readContract({
    address: migrator,
    abi: nameMigratorAbi,
    functionName: "migrationDigest",
    args: [registry, tokenId, input.holder, input.account, input.deadline],
  });
  if (hashTypedData(typed) !== digest)
    throw new Error("statement encoding does not match the contract");
  const pqDigest = await c.readContract({
    address: input.account,
    abi: pqAccountAbi,
    functionName: "erc1271Digest",
    args: [digest],
  });
  return { registry, tokenId, migrator, typed, digest, pqDigest };
}

// ---------------------------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------------------------

const STYLE = raw(`<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 820px; margin: 2rem auto; padding: 0 1rem; color: #1b1b1f; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.1rem; margin-top: 2rem; }
  .card { border: 1px solid #d0d0d7; border-radius: 8px; padding: 1rem; margin: 1rem 0; }
  .muted { color: #5b5b66; } .ok { color: #116329; } .bad { color: #a40e26; }
  table { border-collapse: collapse; } td { padding: 0.15rem 1rem 0.15rem 0; vertical-align: top; }
  code { font-size: 0.9em; word-break: break-all; } input, textarea { font: inherit; width: 100%; box-sizing: border-box; }
  button { font: inherit; padding: 0.3rem 0.8rem; margin: 0.3rem 0.3rem 0.3rem 0; }
</style>`);

function report(r: AgentReport) {
  const row = (label: string, ok: boolean, text: string) =>
    html`<tr>
      <td>${label}</td>
      <td class="${ok ? "ok" : "bad"}">${ok ? "pass" : "fail"}</td>
      <td>${text}</td>
    </tr>`;
  return html`<div class="card">
    <h2>
      ${r.name}:
      <span class="${r.payable ? "ok" : "bad"}">${r.payable ? "safe to pay" : "refused"}</span>
    </h2>
    <table>
      ${row("Quantum-safe", r.quantumSafe.ok, r.quantumSafe.reason)}
      ${row("Records signed", r.recordsSigned.ok, r.recordsSigned.reason)}
      ${row("Key record", r.pqKey.ok, r.pqKey.reason)}
    </table>
    <table>
      <tr>
        <td class="muted">Owner</td>
        <td><code>${r.owner ?? "none"}</code></td>
      </tr>
      <tr>
        <td class="muted">Pays to</td>
        <td>${r.hederaAccount ?? "none"}</td>
      </tr>
      <tr>
        <td class="muted">Accepts</td>
        <td>${r.payment.join(", ") || "none"}</td>
      </tr>
      ${r.operatedAccounts.map(
        (a) =>
          html`<tr>
            <td class="muted">Operates</td>
            <td>
              <code>${a.account}</code> on chain ${a.chainId}:
              ${a.verified ? "consent verified" : (a.reason ?? "")}
            </td>
          </tr>`,
      )}
      <tr>
        <td class="muted">Status</td>
        <td>${r.status ?? "none"}</td>
      </tr>
    </table>
    ${r.refusals.length > 0 ? html`<p class="bad">${r.refusals.join("; ")}</p>` : ""}
    <p class="muted">
      This shared page keeps no pins. A paying client also pins the key on first use and refuses if
      it changes.
    </p>
  </div>`;
}

const MIGRATE_SCRIPT = raw(`<script>
const $ = (id) => document.getElementById(id);
let prepared = null, holderSignature = null;
const say = (t) => { $("log").textContent += t + "\\n"; };
async function wallet() {
  if (!window.ethereum) throw new Error("no browser wallet found");
  const [holder] = await ethereum.request({ method: "eth_requestAccounts" });
  if ((await ethereum.request({ method: "eth_chainId" })) !== "0xaa36a7") {
    await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xaa36a7" }] });
  }
  return holder;
}
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
async function step(fn) { try { await fn(); } catch (e) { say("Error: " + e.message); } }
$("prepare").onclick = () => step(async () => {
  const holder = await wallet();
  prepared = await post("/ens/api/migration", { name: $("name").value, account: $("account").value, holder });
  say("Statement ready. Sign it with your wallet, then sign this digest with your Falcon key:");
  $("pqdigest").textContent = prepared.pqDigest;
});
$("approve").onclick = () => step(async () => {
  const from = await wallet();
  const hash = await ethereum.request({ method: "eth_sendTransaction", params: [{ from, ...prepared.approveTx }] });
  say("Approval sent: " + hash);
});
$("sign").onclick = () => step(async () => {
  const from = await wallet();
  holderSignature = await ethereum.request({ method: "eth_signTypedData_v4", params: [from, prepared.typedData] });
  say("Statement signed by " + from);
});
$("migrate").onclick = () => step(async () => {
  const from = await wallet();
  const call = await post("/ens/api/migration/call", { ...prepared.input, holderSignature, pqSignature: $("pqsig").value.trim() });
  const hash = await ethereum.request({ method: "eth_sendTransaction", params: [{ from, ...call.tx }] });
  say("Migration sent: " + hash + ". When it is mined, check the name above.");
});
</script>`);

function page(body: unknown) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Quantum-safe agent names</title>
        ${STYLE}
      </head>
      <body>
        ${body}
      </body>
    </html>`;
}

export const ensRoutes = new Hono();

ensRoutes.get("/", async (c) => {
  const d = clientDeployment();
  const name = (c.req.query("name") ?? "").trim().toLowerCase();
  let checked: unknown = "";
  if (name !== "" && d !== null) {
    checked = NAME.test(name)
      ? report(await inspectAgent(client(), d, name, null))
      : html`<p class="bad">Enter a .eth name.</p>`;
  }
  const link = (n: string) => html`<a href="/ens?name=${n}">${n}</a>`;
  return c.html(
    page(
      html`<h1>Quantum-safe agent names</h1>
        <p>
          The agents of Post-Quantum Markets are named under
          <strong>${deployment.fleet.name}</strong>
          on ENSv2 (Sepolia). Every name is owned and controlled only by a smart account that acts
          on a Falcon-512 signature, and every identity record is signed by that key. Before paying
          an agent by name, a client checks all of this on chain.
        </p>
        <form method="get" action="/ens">
          <input name="name" placeholder="mm.${deployment.fleet.name}" value="${name}" />
          <button>Check</button>
        </form>
        ${checked}
        <h2>The fleet</h2>
        <p>${fleetNames().map((n, i) => html`${i > 0 ? ", " : ""}${link(n)}`)}</p>
        <p class="muted">
          Names that must be refused: ${link(deployment.demo.lookalike)} (a lookalike held by an
          ordinary key) and ${link(deployment.demo.impostor)} (post-quantum owned, but its records
          were copied from mm with the payee changed).
        </p>
        <h2>Move your name into a post-quantum account</h2>
        <div class="card">
          <p>
            Moves a <code>.eth</code> name you hold into your <code>PQAccount</code> with
            <code>PQNameMigrator</code> (<code>${deployment.contracts.migrator ?? ""}</code>). Both
            your current wallet and your post-quantum key sign the same statement. Create the
            account first with <code>PQAccountFactory.create</code> for your
            <code>PQAuthorizer</code> subject.
          </p>
          <p><input id="name" placeholder="yourname.eth" /></p>
          <p><input id="account" placeholder="Your PQAccount address (0x…)" /></p>
          <button id="prepare">1. Prepare statement</button>
          <p class="muted">Falcon digest to sign: <code id="pqdigest">(prepare first)</code></p>
          <button id="approve">2. Approve the migrator</button>
          <button id="sign">3. Sign with your wallet</button>
          <p>
            <textarea
              id="pqsig"
              rows="3"
              placeholder="4. Paste your Falcon signature (hex, ZKNOX encoding)"
            ></textarea>
          </p>
          <button id="migrate">5. Move the name</button>
          <pre id="log" class="muted"></pre>
        </div>
        ${MIGRATE_SCRIPT}`,
    ),
  );
});

ensRoutes.get("/api/inspect/:name", async (c) => {
  const d = clientDeployment();
  const name = c.req.param("name").toLowerCase();
  if (d === null) return c.json({ error: "not deployed" }, 503);
  if (!NAME.test(name)) return c.json({ error: "not a .eth name" }, 400);
  return c.json(await inspectAgent(client(), d, name, null));
});

ensRoutes.post("/api/migration", async (c) => {
  const input = parseMigrationInput(await c.req.json<Record<string, unknown>>());
  if (typeof input === "string") return c.json({ error: input }, 400);
  const p = await prepareMigration(input);
  if ("error" in p) return c.json({ error: p.error }, 400);
  return c.json({
    input: { ...input, deadline: input.deadline.toString() },
    digest: p.digest,
    pqDigest: p.pqDigest,
    typedData: JSON.stringify(p.typed, (_k, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    ),
    approveTx: {
      to: p.registry,
      data: encodeFunctionData({
        abi: registryAbi,
        functionName: "setApprovalForAll",
        args: [p.migrator, true],
      }),
    },
  });
});

ensRoutes.post("/api/migration/call", async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const input = parseMigrationInput(body);
  if (typeof input === "string") return c.json({ error: input }, 400);
  const { holderSignature, pqSignature } = body;
  if (!isHex(holderSignature) || !isHex(pqSignature)) {
    return c.json({ error: "both signatures are required, as hex" }, 400);
  }
  const p = await prepareMigration(input);
  if ("error" in p) return c.json({ error: p.error }, 400);
  const signer = await recoverTypedDataAddress({ ...p.typed, signature: holderSignature }).catch(
    () => null,
  );
  if (signer === null || !isAddressEqual(signer, input.holder)) {
    return c.json({ error: "the wallet signature is not the holder's" }, 400);
  }
  const magic = await client()
    .readContract({
      address: input.account,
      abi: pqAccountAbi,
      functionName: "isValidSignature",
      args: [p.digest, pqSignature],
    })
    .catch(() => "0xffffffff");
  if (magic !== "0x1626ba7e") return c.json({ error: "the Falcon signature does not verify" }, 400);
  return c.json({
    tx: {
      to: p.migrator,
      data: encodeFunctionData({
        abi: nameMigratorAbi,
        functionName: "migrate",
        args: [
          p.registry,
          p.tokenId,
          input.holder,
          input.account,
          input.deadline,
          holderSignature,
          pqSignature,
        ],
      }),
    },
  });
});
