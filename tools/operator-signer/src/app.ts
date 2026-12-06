/** DOM wiring for the offline signing page. All logic lives in `core.ts` and `keyfile.ts`. */
import {
  parseEvmDeployment,
  parseNetworkConfig,
  reviewRequest,
  signingRequestSchema,
  type SigningRequest,
} from "@pqm/shared";
import ensSepolia from "@pqm/shared/config/ens-sepolia.json" with { type: "json" };
import testnet from "@pqm/shared/config/testnet.json" with { type: "json" };

import {
  createOperatorKeys,
  registrationBundle,
  registrationRequest,
  signRequest,
} from "./core.js";
import { decryptKeyFile, KeyFileError, parseKeyFile, type KeyFile } from "./keyfile.js";

const CONFIGS = [parseNetworkConfig(testnet)];
/** The ENS fleet on Sepolia, whose name the operator's key controls (D-49). */
const EVM = [parseEvmDeployment(ensSepolia)];

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`missing element #${id}`);
  return node;
}

const input = (id: string): HTMLInputElement => el(id) as HTMLInputElement;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;

function setStatus(id: string, kind: "ok" | "bad" | "muted", text: string): void {
  const node = el(id);
  node.className = `status ${kind}`;
  node.textContent = text;
}

function save(name: string, data: unknown): void {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

async function readFile(input: HTMLInputElement): Promise<string | undefined> {
  return input.files?.[0]?.text();
}

/** Lets the page repaint before a slow step (scrypt, key generation). */
const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

function errorText(error: unknown): string {
  if (error instanceof KeyFileError) return error.message;
  if (error instanceof Error) return `Error: ${error.message}`;
  return String(error);
}

// ---------------------------------------------------------------- tabs

for (const button of document.querySelectorAll<HTMLButtonElement>("nav button")) {
  button.addEventListener("click", () => {
    for (const other of document.querySelectorAll<HTMLButtonElement>("nav button")) {
      other.classList.toggle("active", other === button);
      el(other.dataset.tab ?? "").hidden = other !== button;
    }
  });
}

// ---------------------------------------------------------------- sign a request

let request: SigningRequest | undefined;
let requestOk = false;
let signKey: KeyFile | undefined;

function updateSignButton(): void {
  button("sign-go").disabled = !(request !== undefined && requestOk && signKey !== undefined);
}

input("sign-request").addEventListener("change", (event) => {
  void (async () => {
    const box = el("sign-review");
    box.hidden = false;
    box.replaceChildren();
    request = undefined;
    requestOk = false;
    try {
      const text = await readFile(event.target as HTMLInputElement);
      if (text === undefined) return;
      request = signingRequestSchema.parse(JSON.parse(text));
      const review = reviewRequest(request, CONFIGS, EVM);
      const summary = document.createElement("div");
      summary.className = "summary";
      summary.textContent = review.summary;
      const list = document.createElement("dl");
      for (const line of review.lines) {
        const dt = document.createElement("dt");
        dt.textContent = line.label;
        const dd = document.createElement("dd");
        dd.textContent = line.value;
        list.append(dt, dd);
      }
      box.append(summary, list);
      if (review.problems.length > 0) {
        const problems = document.createElement("p");
        problems.className = "problems";
        problems.textContent = `Do not sign: ${review.problems.join(" ")}`;
        box.append(problems);
      }
      requestOk = review.problems.length === 0;
    } catch {
      box.textContent = "This file is not a valid signing request.";
      box.className = "review bad";
    }
    updateSignButton();
  })();
});

input("sign-key").addEventListener("change", (event) => {
  void (async () => {
    signKey = undefined;
    try {
      const text = await readFile(event.target as HTMLInputElement);
      if (text !== undefined) {
        signKey = parseKeyFile(text);
        el("sign-key-info").textContent =
          `${signKey.algorithm}: ${signKey.role}. Fingerprint ${signKey.fingerprint}`;
      }
    } catch (error) {
      el("sign-key-info").textContent = errorText(error);
    }
    updateSignButton();
  })();
});

el("sign-go").addEventListener("click", () => {
  void (async () => {
    if (request === undefined || signKey === undefined) return;
    setStatus("sign-status", "muted", "Unlocking the key and signing…");
    await nextFrame();
    try {
      const secret = decryptKeyFile(signKey, input("sign-pass").value);
      const response = signRequest(request, CONFIGS, signKey, secret, EVM);
      secret.fill(0);
      save(`${request.id}.signature.json`, response);
      setStatus(
        "sign-status",
        "ok",
        `Signed. Saved ${request.id}.signature.json: upload it in the operator inbox.`,
      );
    } catch (error) {
      setStatus("sign-status", "bad", errorText(error));
    }
  })();
});

// ---------------------------------------------------------------- register keys

const networkSelect = el("reg-network") as HTMLSelectElement;
for (const config of CONFIGS.filter((c) => c.contracts.authorizer !== null)) {
  const option = document.createElement("option");
  option.value = config.network;
  option.textContent = `Hedera ${config.network} (PQAuthorizer ${config.contracts.authorizer ?? ""})`;
  networkSelect.append(option);
}
if (networkSelect.options.length === 0) {
  const option = document.createElement("option");
  option.textContent = "No network has a PQAuthorizer yet";
  networkSelect.append(option);
  button("reg-go").disabled = true;
}

el("reg-go").addEventListener("click", () => {
  void (async () => {
    const config = CONFIGS.find((c) => c.network === networkSelect.value);
    if (config === undefined) return;
    setStatus("reg-status", "muted", "Unlocking the primary key and signing…");
    await nextFrame();
    try {
      const primaryText = await readFile(input("reg-primary"));
      const backupText = await readFile(input("reg-backup"));
      if (primaryText === undefined || backupText === undefined) {
        throw new KeyFileError("Choose both key files.");
      }
      const primary = parseKeyFile(primaryText);
      const backup = parseKeyFile(backupText);
      const registration = registrationRequest(config, primary, backup);
      const secret = decryptKeyFile(primary, input("reg-pass").value);
      const response = signRequest(registration, CONFIGS, primary, secret, EVM);
      secret.fill(0);
      const name = `pqm-registration-${config.network}.json`;
      save(name, registrationBundle(registration, response, primary, backup));
      setStatus(
        "reg-status",
        "ok",
        `Saved ${name}. Subject ID ${registration.subjectId}. Primary key fingerprint ${primary.fingerprint}.`,
      );
    } catch (error) {
      setStatus("reg-status", "bad", errorText(error));
    }
  })();
});

// ---------------------------------------------------------------- create keys

el("create-go").addEventListener("click", () => {
  void (async () => {
    const pass = input("create-pass").value;
    if (pass !== input("create-pass2").value) {
      setStatus("create-status", "bad", "The two passphrases differ.");
      return;
    }
    setStatus(
      "create-status",
      "muted",
      "Creating and encrypting three keys. This takes a few seconds…",
    );
    await nextFrame();
    try {
      const keys = createOperatorKeys(pass);
      save("pqm-primary-falcon512.key.json", keys.primary);
      save("pqm-backup-mldsa44.key.json", keys.backup);
      save("pqm-offline-slhdsa.key.json", keys.offline);
      setStatus(
        "create-status",
        "ok",
        `Saved three key files. Primary key fingerprint ${keys.primary.fingerprint}. Next: Register keys.`,
      );
    } catch (error) {
      setStatus("create-status", "bad", errorText(error));
    }
  })();
});
