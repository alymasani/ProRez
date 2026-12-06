/**
 * Offline M16 pilot preview. NO network, NO GitHub, NO AI. Reads a local git revision and shows exactly what the deterministic
 * indexer would group and what an analysis would transmit.
 *   node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-preview.ts <rev> <map.json> <subsystem,subsystem> [inputUsdPerM outputUsdPerM]
 * Prints per call: files, bytes, estimated input tokens, redactions, truncations; then totals and an estimated cost.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { buildIndex } from "../lib/repo-index/build";
import { buildOverviewPayload, buildSubsystemPayload, DEFAULT_PAYLOAD_LIMITS } from "../lib/repo-ai/payload";

const [rev = "HEAD", mapFile, chosenArg = "", inUsd = "0.75", outUsd = "3.75"] = process.argv.slice(2);
const sh = (a: string[]) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const blob = (sha: string) => execFileSync("git", ["cat-file", "blob", sha], { encoding: "utf8", maxBuffer: 1 << 28 });
const entries = sh(["ls-tree", "--full-tree", "-r", "-l", rev]).split("\n").filter((l) => l.includes(" blob "))
  .map((l) => { const m = /^\d+ blob ([0-9a-f]{40})\s+(\d+|-)\t(.+)$/.exec(l)!; return { path: m[3], blobSha: m[1], size: m[2] === "-" ? 0 : Number(m[2]) }; });
const subsystemMap = mapFile ? JSON.parse(readFileSync(mapFile, "utf8")) : {};
const chosen = chosenArg.split(",").filter(Boolean);
const OUT_TOKENS_PER_CALL = 6_000; // planning ceiling for a structured answer, not a measurement

(async () => {
  const commitSha = sh(["rev-parse", rev]).trim();
  const r = await buildIndex({ repository: { owner: "alymasani", name: "ProRez" }, branch: "main", commitSha, treeSha: "0".repeat(40), entries, subsystemMap, readBlob: async (_p: string, sha: string) => blob(sha) } as never);
  const names = new Set(r.index.subsystems.map((s) => s.name));
  for (const s of r.index.subsystems) console.log(`${s.name.padEnd(32)} files=${String(s.files).padStart(4)} ${s.basis}/${s.confidence}`);
  const unknown = chosen.filter((c) => !names.has(c));
  if (unknown.length) throw new Error(`unknown subsystem(s): ${unknown.join(", ")}`);
  const calls: { unit: string; files: string[]; bytes: number; tokens: number; redacted: number; truncated: string[] }[] = [];
  const overview = await buildOverviewPayload(r.index, async (sha) => blob(sha), [], { ...DEFAULT_PAYLOAD_LIMITS, maxFiles: 3, maxBytes: 12_000, maxLinesPerFile: 160 });
  const add = (unit: string, p: Awaited<ReturnType<typeof buildSubsystemPayload>>) => calls.push({ unit, files: [...p.sources.keys()], bytes: p.bytes, tokens: p.estimatedInputTokens, redacted: p.redactedLines, truncated: [...p.sources.values()].filter((x) => x.truncated).map((x) => x.path) });
  add("(repository overview)", overview);
  for (const c of chosen) add(c, await buildSubsystemPayload(r.index, c, async (sha) => blob(sha), [], DEFAULT_PAYLOAD_LIMITS));
  for (const c of calls) { console.log(`\nCALL ${c.unit}: ${c.files.length} files, ${c.bytes} bytes, ~${c.tokens} input tokens, ${c.redacted} redacted line(s)`); for (const f of c.files) console.log(`  ${f}${c.truncated.includes(f) ? "  (truncated)" : ""}`); }
  const tin = calls.reduce((n, c) => n + c.tokens, 0), tout = calls.length * OUT_TOKENS_PER_CALL;
  console.log(`\nTOTAL planned calls=${calls.length} bytes=${calls.reduce((n, c) => n + c.bytes, 0)} ~inputTokens=${tin} planningOutputTokens=${tout} estUsd=${((tin * Number(inUsd) + tout * Number(outUsd)) / 1e6).toFixed(4)} @ $${inUsd}/$${outUsd} per M`);
  console.log(`commit ${commitSha} index=${r.index.status}`);
})().catch((e) => { console.error(e); process.exit(1); });
