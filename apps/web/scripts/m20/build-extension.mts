/**
 * Builds the ProRez Autofill extension (Manifest V3) into extension/dist (git-ignored).
 *   node node_modules/tsx/dist/cli.mjs scripts/m20/build-extension.mts [--backend http://127.0.0.1:3000] [--out extension/dist]
 * The manifest "key" (public key only, extension/dev-key.json) gives the unpacked development build a stable
 * extension id, so ProRez can pin it with PROREZ_EXTENSION_IDS. The private key is not needed and not kept.
 */
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const backend = new URL(arg("backend", process.env.PROREZ_EXTENSION_BACKEND ?? "http://127.0.0.1:3000")).origin;
const out = path.resolve(arg("out", "extension/dist"));
const src = path.resolve("extension/src");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$|^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(backend)) throw new Error(`Backend must be loopback http or https: ${backend}`);

const keyFile = path.resolve("extension/dev-key.json");
if (!existsSync(keyFile)) {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(keyFile, JSON.stringify({ note: "Public key only: fixes the unpacked development extension id. Not a secret.", key: publicKey.export({ type: "spki", format: "der" }).toString("base64") }, null, 2) + "\n");
}
const key = JSON.parse(readFileSync(keyFile, "utf8")).key as string;
const extensionId = [...createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { "service-worker": path.join(src, "background/service-worker.ts"), content: path.join(src, "content/content.ts"), panel: path.join(src, "sidepanel/panel.ts") },
  outdir: out, bundle: true, format: "iife", target: "chrome116", minify: false, sourcemap: false, legalComments: "none",
  define: { __PROREZ_BACKEND__: JSON.stringify(backend) }, logLevel: "warning",
});
cpSync(path.join(src, "sidepanel/panel.html"), path.join(out, "panel.html"));
cpSync(path.join(src, "sidepanel/panel.css"), path.join(out, "panel.css"));
const manifest = {
  manifest_version: 3,
  name: "ProRez Autofill",
  version: "0.20.0",
  description: "Fills employer application forms from your approved ProRez package. Never submits.",
  key,
  minimum_chrome_version: "116",
  background: { service_worker: "service-worker.js" },
  action: { default_title: "ProRez Autofill" },
  side_panel: { default_path: "panel.html" },
  permissions: ["storage", "scripting", "sidePanel", "alarms"],
  host_permissions: [`${backend}/*`, "https://job-boards.greenhouse.io/*", "https://boards.greenhouse.io/*", "https://jobs.lever.co/*", "https://jobs.ashbyhq.com/*"],
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
};
writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ out, backend, extensionId }));
