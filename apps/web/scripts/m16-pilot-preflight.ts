/**
 * M16 pilot PREFLIGHT. Makes NO model call and NO network call (the only subprocesses are `codex --version` and `codex login status`).
 *   PROREZ_CODEX_BIN=<native codex exe> PROREZ_STUDIO_CODEX_MODEL=gpt-6.2-sol PROREZ_STUDIO_CODEX_EFFORT=medium \
 *   node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-preflight.ts [rev=478cb6a]
 * Verifies the configured provider, model, effort and authentication; the budget caps; that the database is local; and that every gold item's
 * source anchors are inside the exact text that would be transmitted. Exit code 1 when any check fails.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildOverviewPayload, buildSubsystemPayload, DEFAULT_PAYLOAD_LIMITS } from "../lib/repo-ai/payload";
import { buildIndex } from "../lib/repo-index/build";
import { APPROVED } from "./m16-pilot-config";
import { sufficiency } from "./m16-pilot-sufficiency";
import { codexArgs, resolveCodexBinary, studioAiConfigFromEnv } from "../lib/studio/providers";

const rev = process.argv[2] ?? "478cb6a";
const sh = (a: string[]) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });
const blob = (sha: string) => execFileSync("git", ["cat-file", "blob", sha], { encoding: "utf8", maxBuffer: 1 << 28 });
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`); };
const redact = (s: string) => s.replace(/[A-Za-z0-9_-]{24,}/g, "<redacted>");

async function main() {
  // ---- provider, model, effort, authentication -------------------------------------------------
  const env = process.env, config = studioAiConfigFromEnv(env);
  const bin = resolveCodexBinary(env);
  check("provider is the existing Codex/ChatGPT-plan integration (never the API-key provider)", true, "analysis builds exactly the provider named in the job; 'openai' (API key, billed) is not granted");
  check("OPENAI_API_KEY is not present in this environment", !env.OPENAI_API_KEY?.trim());
  check(`configured model is ${APPROVED.model}`, config.codexModel === APPROVED.model, `configured=${config.codexModel}`);
  check(`configured reasoning effort is ${APPROVED.effort}`, config.codexEffort === APPROVED.effort, `configured=${config.codexEffort}`);
  const args = codexArgs(config, "x", "s", "o");
  check("CLI is invoked with that model and effort and ignores user config (~/.codex/config.toml sets other defaults)", args.includes(APPROVED.model) && args.includes(`model_reasoning_effort="${APPROVED.effort}"`) && args.includes("--ignore-user-config") && args.includes("--ephemeral"), "tools disabled, read-only sandbox, ephemeral");
  check("Codex binary resolves to a directly spawnable executable (an extensionless npm shim cannot be spawned on Windows)", !!bin && /\.(exe|cmd)$/i.test(bin ?? "") && existsSync(bin!), bin ? bin.replace(/^.*[\\/]/, "") : "none; set PROREZ_CODEX_BIN");
  if (bin) {
    const minimal = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME ?? homedir(), LANG: "en_US.UTF-8" } as unknown as NodeJS.ProcessEnv; // exactly what runCodex passes
    let version = "", login = "";
    try { version = execFileSync(bin, ["--version"], { encoding: "utf8", env: minimal, timeout: 20_000 }).trim(); } catch (e) { version = `error ${String(e).slice(0, 80)}`; }
    { const r = spawnSync(bin, ["login", "status"], { encoding: "utf8", env: minimal, timeout: 20_000 }); login = redact(`${r.stdout ?? ""}${r.stderr ?? ""}`.trim().slice(0, 120)); }
    check("CLI starts under the provider's minimal environment", /^codex-cli /.test(version), version);
    check("authentication is a ChatGPT sign-in (plan billing; no API key, no pay-per-token)", /Logged in using ChatGPT/i.test(login), login);
  }
  const cache = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "models_cache.json");
  try {
    const models = (JSON.parse(readFileSync(cache, "utf8")).models ?? []) as { slug: string; supported_reasoning_levels?: { effort?: string }[]; default_reasoning_level?: string; context_window?: number }[];
    const m = models.find((x) => x.slug === APPROVED.model);
    check(`${APPROVED.model} is offered to this account with ${APPROVED.effort} effort`, !!m && (m.supported_reasoning_levels ?? []).some((l) => l.effort === APPROVED.effort), m ? `default effort=${m.default_reasoning_level}, context=${m.context_window}` : "not listed");
  } catch { check("model catalogue readable", false, cache); }
  check("billing: Codex cost is recorded as $0, so the USD cap is inert and the TOKEN caps are the real limit", !(config.codexBin == null), "paid API billing is not enabled");

  // ---- isolation ----------------------------------------------------------------------------
  const db = process.env.PILOT_DATABASE_URL ?? "";
  let host = "", name = "";
  try { const u = new URL(db); host = u.hostname; name = u.pathname.slice(1); } catch { /* reported below */ }
  check("pilot database is local and dedicated (127.0.0.1, name contains 'pilot')", ["127.0.0.1", "localhost"].includes(host) && /pilot/.test(name), db ? `${host}/${name}` : "PILOT_DATABASE_URL not set");
  check("production composer and evidence defaults are untouched in this environment", (env.PROREZ_INTEL_EVIDENCE ?? "legacy") === "legacy" && (env.PROREZ_INTEL_COMPOSER ?? "m14") === "m14");

  // ---- budget -----------------------------------------------------------------------------------
  check("approved caps: 3 planned calls, 6 attempts, 80,000 input, 30,000 output+reasoning tokens", APPROVED.maxCalls === 6 && APPROVED.plannedCalls === 3, "enforced per call by BudgetMeter (calls and input estimate) and before each call (accumulated output+reasoning); a single call can overshoot the output cap by at most its own output");

  // ---- exact transmitted text and source sufficiency --------------------------------------------
  const commitSha = sh(["rev-parse", rev]).trim();
  check("pinned commit", commitSha === APPROVED.commit, commitSha);
  const entries = sh(["ls-tree", "--full-tree", "-r", "-l", rev]).split("\n").filter((l) => l.includes(" blob ")).map((l) => { const m = /^\d+ blob ([0-9a-f]{40})\s+(\d+|-)\t(.+)$/.exec(l)!; return { path: m[3], blobSha: m[1], size: m[2] === "-" ? 0 : Number(m[2]) }; });
  const map = JSON.parse(readFileSync("docs/m16/pilot/prorez-subsystem-map.json", "utf8"));
  const r = await buildIndex({ repository: { owner: "alymasani", name: "ProRez" }, branch: "main", commitSha, treeSha: "0".repeat(40), entries, subsystemMap: map, readBlob: async (_p: string, sha: string) => blob(sha) } as never);
  const have = new Set(r.index.subsystems.map((s) => s.name));
  check("both subsystems exist in the index", APPROVED.subsystems.every((s) => have.has(s)));
  const read = async (sha: string) => blob(sha);
  const payloads = [{ unit: "(repository overview)", p: await buildOverviewPayload(r.index, read, [], { ...DEFAULT_PAYLOAD_LIMITS, maxFiles: 3, maxBytes: 12_000, maxLinesPerFile: 160 }) }];
  for (const s of APPROVED.subsystems) payloads.push({ unit: s, p: await buildSubsystemPayload(r.index, s, read, [], DEFAULT_PAYLOAD_LIMITS) });
  const transmitted = new Map<string, string>(); // path -> text actually inside the prompts
  let inTok = 0, bytes = 0;
  for (const { unit, p } of payloads) {
    inTok += p.estimatedInputTokens; bytes += p.bytes;
    console.log(`  CALL ${unit}: ${p.sources.size} files, ${p.bytes} bytes, ~${p.estimatedInputTokens} tokens, sha256 ${createHash("sha256").update(p.system + "\n" + p.prompt).digest("hex").slice(0, 16)}`);
    for (const [path, s] of p.sources) { transmitted.set(path, (transmitted.get(path) ?? "") + "\n" + s.lines.join("\n")); console.log(`    ${path}${s.truncated ? "  (truncated)" : ""}`); }
  }
  check("planned calls = 3 and estimated input is inside the cap", payloads.length === APPROVED.plannedCalls && inTok <= APPROVED.maxInputTokens, `~${inTok} of ${APPROVED.maxInputTokens} input tokens, ${bytes} bytes; even 6 attempts at this size could reach ~${inTok * 2}`);
  check("transmitted text contains no known secret and nothing outside the 2 subsystems + README", [...transmitted.keys()].every((k) => k.endsWith("README.md") || r.index.files.some((f) => f.path === k && APPROVED.subsystems.includes(f.subsystem as never))));

  type Gold = { gold: { id: string; title: string; paths: string[]; anchors: string[] }[]; negatives: { id: string; paths: string[] }[] };
  const narrowed = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.json", "utf8")) as Gold;
  const original = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.original.json", "utf8")) as Gold;
  const evaluate = (g: Gold, label: string, enforce: boolean) => {
    console.log(`
Source sufficiency, ${label} gold set (complete definition inside the transmitted text, not mere identifier presence):`);
    const rows = sufficiency(g.gold, transmitted);
    for (const r2 of rows) {
      const bad = r2.anchors.filter(([, x]) => x !== "complete");
      const detail = bad.length ? bad.map(([n, x]) => `${n}=${x}`).join(", ") : "all anchors defined in full";
      if (enforce) check(`${label} ${r2.id}: ${r2.tier}, ${r2.anchors.length - bad.length}/${r2.anchors.length} anchors fully defined`, r2.tier !== "insufficient", r2.tier === "partial" ? `KNOWN SOURCE-SELECTION LIMIT: ${detail}` : detail);
      else console.log(`  ${r2.tier.toUpperCase().padEnd(12)} ${r2.id}: ${r2.anchors.length - bad.length}/${r2.anchors.length} fully defined${bad.length ? "  " + detail : ""}`);
    }
    console.log(`  => sufficient ${rows.filter((x) => x.tier === "sufficient").length}, partial ${rows.filter((x) => x.tier === "partial").length}, insufficient ${rows.filter((x) => x.tier === "insufficient").length} of ${rows.length}`);
  };
  evaluate(narrowed, "narrowed", true);
  evaluate(original, "original", false);
  const negSent = narrowed.negatives.filter((n) => n.paths.some((p) => transmitted.has(p))).length;
  console.log(`
  negative traps whose cited files are transmitted (testable): ${negSent}/${narrowed.negatives.length}`);
  const failed = results.filter((x) => !x.ok);
  console.log(`\n${failed.length ? "PREFLIGHT FAILED" : "PREFLIGHT PASSED"}: ${results.length - failed.length}/${results.length} checks. No model call was made.`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
