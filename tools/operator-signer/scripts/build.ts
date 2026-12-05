/**
 * Builds `dist/operator-signer.html`: one self-contained file with the script and styles inlined
 * and pinned by hash in its Content Security Policy, which also blocks every network connection.
 * The build is deterministic, so CI can check that the committed file matches the source.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const OUTPUT = resolve(root, "dist/operator-signer.html");

const sha256 = (text: string): string =>
  `sha256-${createHash("sha256").update(text, "utf8").digest("base64")}`;

export async function buildPage(): Promise<string> {
  const result = await build({
    entryPoints: [resolve(root, "src/app.ts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    charset: "utf8",
    write: false,
    logLevel: "silent",
  });
  const script = (result.outputFiles[0]?.text ?? "").replaceAll("</script", "<\\/script");
  const style = readFileSync(resolve(root, "src/style.css"), "utf8");
  return readFileSync(resolve(root, "src/template.html"), "utf8")
    .replace("%SCRIPT_HASH%", sha256(script))
    .replace("%STYLE_HASH%", sha256(style))
    .replace("%STYLE%", () => style)
    .replace("%SCRIPT%", () => script);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const page = await buildPage();
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, page);
  const digest = createHash("sha256").update(page).digest("hex");
  console.log(
    `wrote ${OUTPUT} (${Math.round(page.length / 1024).toString()} KiB, sha256 ${digest})`,
  );
}
