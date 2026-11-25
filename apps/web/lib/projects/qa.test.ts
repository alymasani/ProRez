import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hygiene, knownSecretValues, parseTestSummary, qualityGate, scanSecrets, scanUnsafe, type GateInput } from "./qa";
import { buildClaudeArgs, parseClaudeOutput, sanitizedEnv } from "./providers/claude-cli";
import { sandboxArgs } from "./sandbox";
import { AGENT_ALLOW, AGENT_TOOLS } from "./agents";
import { canTransitionBuild } from "./state";

describe("test-result parsing", () => {
  it.each([
    ["vitest", " Test Files  2 passed (2)\n      Tests  7 passed | 1 skipped (8)", { passed: 7, failed: 0, skipped: 1 }],
    ["vitest fail", "      Tests  2 failed | 5 passed (7)", { passed: 5, failed: 2, skipped: 0 }],
    ["jest", "Tests:       1 failed, 3 passed, 4 total", { passed: 3, failed: 1, skipped: 0 }],
    ["pytest", "==== 2 failed, 9 passed, 1 skipped in 0.42s ====", { passed: 9, failed: 2, skipped: 1 }],
    ["pytest -q", "12 passed in 1.02s", { passed: 12, failed: 0, skipped: 0 }],
    ["cargo", "test result: ok. 4 passed; 0 failed; 1 ignored; 0 measured\ntest result: ok. 2 passed; 0 failed; 0 ignored", { passed: 6, failed: 0, skipped: 1 }],
    ["node:test", "# tests 5\n# pass 4\n# fail 1\n# skipped 0", { passed: 4, failed: 1, skipped: 0 }],
    ["go", "--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\tex/pkg\t0.01s", { passed: 1, failed: 1, skipped: 0 }],
  ])("%s", (_name, output, expected) => expect(parseTestSummary(output)).toEqual(expected));
  it("returns nulls when nothing recognisable ran", () => expect(parseTestSummary("done")).toEqual({ passed: null, failed: null, skipped: null }));
});

const gate = (over: Partial<GateInput>): GateInput => ({
  build: { exitCode: 0 }, tests: { exitCode: 0, summary: { passed: 10, failed: 0, skipped: 0 }, timedOut: false }, lint: { exitCode: 0 },
  secrets: [], unsafe: [], hygiene: { files: 10, readme: true, architecture: true, tests: 3, ci: true, license: false }, untracedRequirements: [], repairsLeft: 1, ...over,
});

describe("quality gate (false-pass prevention)", () => {
  it("passes only with passing, non-empty tests and clean scans", () => expect(qualityGate(gate({})).outcome).toBe("passed"));
  it("failing tests are never warnings", () => {
    expect(qualityGate(gate({ tests: { exitCode: 1, summary: { passed: 9, failed: 1, skipped: 0 }, timedOut: false } })).outcome).toBe("needs_repair");
    expect(qualityGate(gate({ tests: { exitCode: 1, summary: { passed: 9, failed: 1, skipped: 0 }, timedOut: false }, repairsLeft: 0 })).outcome).toBe("failed");
    expect(qualityGate(gate({ tests: { exitCode: 0, summary: { passed: 9, failed: 2, skipped: 0 }, timedOut: false } })).outcome).not.toMatch(/^passed/);
  });
  it("exit code 0 with zero detected tests needs a human", () => {
    expect(qualityGate(gate({ tests: { exitCode: 0, summary: { passed: null, failed: null, skipped: null }, timedOut: false } })).outcome).toBe("awaiting_human_review");
    expect(qualityGate(gate({ tests: { exitCode: 0, summary: { passed: 0, failed: 0, skipped: 3 }, timedOut: false } })).outcome).toBe("awaiting_human_review");
  });
  it("secrets fail the gate regardless of repairs; hygiene problems are warnings", () => {
    expect(qualityGate(gate({ secrets: [{ rule: "aws-access-key", file: "a", line: 1, severity: "high", detail: "" }] })).outcome).toBe("failed");
    const w = qualityGate(gate({ hygiene: { files: 3, readme: false, architecture: false, tests: 1, ci: false, license: false } }));
    expect(w.outcome).toBe("passed_with_warnings");
    expect(w.warnings.join(" ")).toMatch(/README/);
  });
  it("build failure and timeouts block", () => {
    expect(qualityGate(gate({ build: { exitCode: 2 } })).outcome).toBe("needs_repair");
    expect(qualityGate(gate({ tests: { exitCode: null, summary: { passed: null, failed: null, skipped: null }, timedOut: true } })).reasons.join(" ")).toMatch(/timed out/);
  });
});

describe("scans", () => {
  it("finds credential patterns and ProRez's own secret values, but not placeholders", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "qa-"));
    await mkdir(path.join(dir, "src"));
    await writeFile(path.join(dir, "src/config.ts"), [
      'const key = "AKIAABCDEFGHIJKLMNOP";',
      'const url = "postgres://user:hunter2secret@db.example:5432/x";',
      'const apiKey = "your_api_key_here_placeholder_xxxx";',
      'const leaked = "my-super-secret-prorez-value-123";',
    ].join("\n"));
    await writeFile(path.join(dir, ".env"), "X=1");
    const f = await scanSecrets(dir, knownSecretValues({ TELEGRAM_BOT_TOKEN: "my-super-secret-prorez-value-123", DATABASE_URL: "postgresql://u:pw-is-long-enough-123@h/db" }));
    const rules = f.map((x) => x.rule);
    expect(rules).toEqual(expect.arrayContaining(["aws-access-key", "postgres-url-with-password", "prorez-secret-value", "env-file"]));
    expect(f.find((x) => x.line === 3 && x.file === "src/config.ts")).toBeUndefined();
  });

  it("flags unsafe patterns outside tests and checks hygiene", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "qa-"));
    await mkdir(path.join(dir, "src")); await mkdir(path.join(dir, "tests"));
    await writeFile(path.join(dir, "src/run.ts"), "import { execSync } from 'node:child_process';\nexecSync(`ls ${userInput}`);\neval(code);");
    await writeFile(path.join(dir, "tests/run.test.ts"), "eval('1')");
    await writeFile(path.join(dir, "README.md"), "# x");
    const u = await scanUnsafe(dir);
    expect(u.map((x) => x.rule).sort()).toEqual(["eval", "shell-interpolation"]);
    expect(await hygiene(dir)).toMatchObject({ readme: true, tests: 1, ci: false });
  });
});

describe("isolation configuration", () => {
  it("the coding agent gets file tools only, workspace-scoped, no settings/MCP, dontAsk, budget-capped", () => {
    const args = buildClaudeArgs({ prompt: "p", cwd: "/w", tools: AGENT_TOOLS, allow: AGENT_ALLOW, model: "sonnet", maxBudgetUsd: 2, timeoutMs: 1000 });
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    expect(at("--tools")).toBe("Read,Write,Edit,Glob,Grep");
    expect(args).not.toContain("Bash");
    expect(at("--permission-mode")).toBe("dontAsk");
    expect(at("--setting-sources")).toBe("");
    expect(args).toEqual(expect.arrayContaining(["--strict-mcp-config", "--no-session-persistence"]));
    expect(at("--max-budget-usd")).toBe("2");
    expect(AGENT_ALLOW.every((a) => !a.includes("..") && (a.includes("./**") || a === "Glob" || a === "Grep"))).toBe(true);
  });

  it("agent processes never inherit ProRez secrets", () => {
    const env = sanitizedEnv({ HOME: "/Users/x", USER: "x", DATABASE_URL: "postgres://secret", TELEGRAM_BOT_TOKEN: "t", SUPABASE_SECRET_KEY: "s", ANTHROPIC_API_KEY: "k", PATH: "/evil" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "USER"]);
    expect(env.PATH).not.toContain("/evil");
  });

  it("sandbox containers: no network by default, no capabilities, read-only root, limits, only the workspace mounted", () => {
    const a = sandboxArgs({ name: "n", workspace: "/ws/b/e", runtime: "node", command: "npm test", network: false, config: { memory: "1g", cpus: "1", pids: 128 }, uid: 501, gid: 20 });
    const at = (flag: string) => a[a.indexOf(flag) + 1];
    expect(at("--network")).toBe("none");
    expect(at("--cap-drop")).toBe("ALL");
    expect(at("--security-opt")).toBe("no-new-privileges");
    expect(a).toContain("--read-only");
    expect(at("--user")).toBe("501:20");
    expect(at("--memory")).toBe("1g");
    expect(at("--pids-limit")).toBe("128");
    expect(a.filter((x) => x === "-v")).toHaveLength(1);
    expect(at("-v")).toBe("/ws/b/e:/work:rw");
    expect(a.join(" ")).not.toMatch(/DATABASE_URL|TELEGRAM|SUPABASE|docker\.sock/);
    expect(sandboxArgs({ name: "n", workspace: "/w", runtime: "node", command: "npm i", network: true, config: { memory: "1g", cpus: "1", pids: 128 } })).toContain("bridge");
  });

  it("parses Claude Code JSON output including denials and cost", () => {
    const r = parseClaudeOutput(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.12, num_turns: 3, usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 }, permission_denials: [{ tool_name: "Read", tool_input: { file_path: "/etc/passwd" } }] }), "sonnet");
    expect(r).toMatchObject({ ok: true, costUsd: 0.12, inputTokens: 15, outputTokens: 7, turns: 3 });
    expect(r.denials[0].tool).toBe("Read");
    expect(parseClaudeOutput("not json", "s").ok).toBe(false);
    expect(parseClaudeOutput(JSON.stringify({ subtype: "error_max_budget_usd", is_error: true }), "s").ok).toBe(false);
  });
});

describe("lifecycle", () => {
  it("rejects impossible transitions", () => {
    expect(canTransitionBuild("draft", "queued")).toBe(false);
    expect(canTransitionBuild("proposal_selected", "approved")).toBe(false);
    expect(canTransitionBuild("awaiting_approval", "approved")).toBe(true);
    expect(canTransitionBuild("completed", "queued")).toBe(false);
    expect(canTransitionBuild("testing", "awaiting_review")).toBe(true);
    expect(canTransitionBuild("nonsense", "draft")).toBe(false);
  });
});
