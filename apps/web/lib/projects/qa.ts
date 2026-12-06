/**
 * Milestone 5E: deterministic quality checks and the quality gate.
 * Facts come from executed commands and file scans; an agent's statements are
 * never accepted as evidence, and a failing or empty test run can never pass.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { listFiles } from "./workspace";
import type { Blueprint } from "./schemas";

export interface TestSummary { passed: number | null; failed: number | null; skipped: number | null }

/** Extracts counts from common runners' summaries (vitest, jest, pytest, go test, cargo, node:test). */
export function parseTestSummary(output: string): TestSummary {
  const out = output.replace(/\x1b\[[0-9;]*m/g, "");
  let m = /Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(?:(\d+)\s+passed)?(?:\s*\|\s*(\d+)\s+skipped)?\s*\((\d+)\)/.exec(out); // vitest
  if (m) return { passed: Number(m[2] ?? 0), failed: Number(m[1] ?? 0), skipped: Number(m[3] ?? 0) };
  m = /Tests:\s+(?:(\d+) failed, )?(?:(\d+) skipped, )?(?:(\d+) passed, )?(\d+) total/.exec(out); // jest
  if (m) return { passed: Number(m[3] ?? 0), failed: Number(m[1] ?? 0), skipped: Number(m[2] ?? 0) };
  m = /^# pass (\d+)[\s\S]*?^# fail (\d+)(?:[\s\S]*?^# skipped (\d+))?/m.exec(out); // node:test (TAP)
  if (m) return { passed: Number(m[1]), failed: Number(m[2]), skipped: Number(m[3] ?? 0) };
  m = /ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)(?:[\s\S]*?ℹ skipped (\d+))?/.exec(out); // node:test (spec reporter)
  if (m) return { passed: Number(m[1]), failed: Number(m[2]), skipped: Number(m[3] ?? 0) };
  const cargo = [...out.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
  if (cargo.length) return cargo.reduce((a, x) => ({ passed: a.passed! + Number(x[1]), failed: a.failed! + Number(x[2]), skipped: a.skipped! + Number(x[3]) }), { passed: 0, failed: 0, skipped: 0 } as TestSummary);
  const py = /=+ (?:(\d+) failed, )?(?:(\d+) passed)?(?:, (\d+) skipped)?.* in [\d.]+s/.exec(out) ?? /^(?:(\d+) failed, )?(\d+) passed(?:, (\d+) skipped)? in [\d.]+s/m.exec(out);
  if (py) return { passed: Number(py[2] ?? 0), failed: Number(py[1] ?? 0), skipped: Number(py[3] ?? 0) };
  if (/^(ok|FAIL|---)\s/m.test(out)) { // go test (package level)
    const passed = (out.match(/^--- PASS/gm) ?? []).length || (out.match(/^ok\s/gm) ?? []).length;
    const failed = (out.match(/^--- FAIL/gm) ?? []).length || (out.match(/^FAIL\s/gm) ?? []).length;
    return { passed, failed, skipped: (out.match(/^--- SKIP/gm) ?? []).length };
  }
  return { passed: null, failed: null, skipped: null };
}

export interface Finding { rule: string; file: string; line: number; severity: "high" | "medium" | "low"; detail: string }

export const SECRET_RULES: { rule: string; re: RegExp }[] = [
  { rule: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { rule: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { rule: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { rule: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { rule: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { rule: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { rule: "supabase-secret", re: /\bsb_secret_[A-Za-z0-9_-]{16,}\b/ },
  { rule: "telegram-bot-token", re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { rule: "postgres-url-with-password", re: /\bpostgres(?:ql)?:\/\/[^\s:/@]+:[^\s@/]{6,}@[^\s/]+/ },
  { rule: "generic-assigned-secret", re: /\b(?:api[_-]?key|secret|password|passwd|token)\b\s*[:=]\s*["'][A-Za-z0-9/+_\-=]{20,}["']/i },
];
export const PLACEHOLDER = /(?:example|placeholder|changeme|your[_-]|xxxx|dummy|fake|test[_-]?secret)/i;

const TEXT_EXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|md|txt|py|go|rs|sh|env|ini|cfg|conf|html|css|sql|lock|gitignore|dockerfile)$|^(?:Dockerfile|Makefile|\.env.*)$/i;

/** Scans tracked-candidate files for credential patterns AND for literal values of ProRez's own secrets. */
export async function scanSecrets(dir: string, knownSecrets: readonly string[] = []): Promise<Finding[]> {
  const findings: Finding[] = [];
  const literals = [...new Set(knownSecrets.filter((s) => s && s.length >= 12))];
  for (const rel of await listFiles(dir, 5000)) {
    if (!TEXT_EXT.test(path.basename(rel)) && !TEXT_EXT.test(rel)) continue;
    let content: string;
    try { content = await readFile(path.join(dir, rel), "utf8"); } catch { continue; }
    if (content.length > 2_000_000) continue;
    const lines = content.split("\n");
    lines.forEach((line, i) => {
      for (const s of literals) if (line.includes(s)) findings.push({ rule: "prorez-secret-value", file: rel, line: i + 1, severity: "high", detail: "Contains the value of one of ProRez's own credentials." });
      for (const { rule, re } of SECRET_RULES) if (re.test(line) && (rule !== "generic-assigned-secret" || !PLACEHOLDER.test(line))) findings.push({ rule, file: rel, line: i + 1, severity: "high", detail: `Possible ${rule.replaceAll("-", " ")}.` });
    });
    if (/^\.env(?:\.|$)/.test(path.basename(rel)) && !/\.example$/.test(rel)) findings.push({ rule: "env-file", file: rel, line: 0, severity: "medium", detail: "An environment file is present in the project." });
  }
  return findings;
}

const UNSAFE: { rule: string; re: RegExp; ext: RegExp; detail: string }[] = [
  { rule: "eval", re: /\beval\s*\(|\bnew Function\s*\(/, ext: /\.[cm]?[jt]sx?$/, detail: "Dynamic code evaluation." },
  { rule: "shell-interpolation", re: /\bexec(?:Sync)?\s*\(\s*`[^`]*\$\{/, ext: /\.[cm]?[jt]sx?$/, detail: "Shell command built with template interpolation (injection risk)." },
  { rule: "python-shell", re: /shell\s*=\s*True|\bos\.system\s*\(/, ext: /\.py$/, detail: "Shell execution in Python." },
  { rule: "unsafe-deserialization", re: /\bpickle\.loads?\s*\(|\byaml\.load\s*\((?![^)]*SafeLoader)/, ext: /\.py$/, detail: "Unsafe deserialization." },
  { rule: "path-from-request", re: /path\.(?:join|resolve)\([^)]*\breq(?:uest)?\.(?:params|query|body)/, ext: /\.[cm]?[jt]sx?$/, detail: "Filesystem path built from request data (traversal risk)." },
  { rule: "tls-verification-disabled", re: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False|InsecureSkipVerify:\s*true/, ext: /\.(?:[cm]?[jt]sx?|py|go)$/, detail: "TLS verification disabled." },
  { rule: "wildcard-bind", re: /listen\([^)]*["']0\.0\.0\.0["']|bind\(\(["']0\.0\.0\.0["']/, ext: /\.(?:[cm]?[jt]sx?|py)$/, detail: "Service binds all interfaces by default." },
];

export async function scanUnsafe(dir: string): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const rel of await listFiles(dir, 5000)) {
    const rules = UNSAFE.filter((u) => u.ext.test(rel));
    if (!rules.length || /(^|\/)(?:tests?|__tests__)\/|\.test\.|_test\.|\.spec\./.test(rel)) continue;
    const lines = (await readFile(path.join(dir, rel), "utf8").catch(() => "")).split("\n");
    lines.forEach((line, i) => { for (const u of rules) if (u.re.test(line)) findings.push({ rule: u.rule, file: rel, line: i + 1, severity: "medium", detail: u.detail }); });
  }
  return findings;
}

export async function hygiene(dir: string) {
  const files = await listFiles(dir, 5000);
  const has = (re: RegExp) => files.some((f) => re.test(f));
  return {
    files: files.length,
    readme: has(/^README(\.md)?$/i),
    architecture: has(/^(?:ARCHITECTURE|DESIGN)\.md$/i) || has(/^docs\/.*\.md$/i),
    tests: files.filter((f) => /(^|\/)(?:tests?|__tests__)\/|\.test\.|_test\.|\.spec\.|test_[^/]+\.py$/.test(f)).length,
    ci: has(/^\.github\/workflows\/.+\.ya?ml$/),
    license: has(/^LICEN[CS]E/i),
  };
}

export type Outcome = "passed" | "passed_with_warnings" | "needs_repair" | "failed" | "awaiting_human_review";

export interface GateInput {
  build: { exitCode: number | null } | null;
  tests: { exitCode: number | null; summary: TestSummary; timedOut: boolean };
  lint: { exitCode: number | null } | null;
  secrets: Finding[];
  unsafe: Finding[];
  hygiene: Awaited<ReturnType<typeof hygiene>>;
  untracedRequirements: string[];
  repairsLeft: number;
}

export function qualityGate(g: GateInput): { outcome: Outcome; reasons: string[]; warnings: string[] } {
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (g.secrets.some((s) => s.severity === "high")) reasons.push(`Secret scan found ${g.secrets.length} potential credential(s); publication is blocked.`);
  if (g.build && g.build.exitCode !== 0) reasons.push(`Build failed (exit ${g.build.exitCode}).`);
  if (g.tests.timedOut) reasons.push("The test suite timed out.");
  else if (g.tests.exitCode !== 0) reasons.push(`Tests failed (exit ${g.tests.exitCode}${g.tests.summary.failed ? `, ${g.tests.summary.failed} failing` : ""}).`);
  else if ((g.tests.summary.failed ?? 0) > 0) reasons.push(`${g.tests.summary.failed} test(s) reported failing despite exit code 0.`);
  if (reasons.length) {
    const secret = g.secrets.some((s) => s.severity === "high");
    return { outcome: secret ? "failed" : g.repairsLeft > 0 ? "needs_repair" : "failed", reasons, warnings };
  }
  if (g.tests.summary.passed === null || g.tests.summary.passed === 0) {
    return { outcome: "awaiting_human_review", reasons: ["The test command succeeded but no passing tests were detected; a human must confirm the suite actually ran."], warnings };
  }
  if (g.lint && g.lint.exitCode !== 0) warnings.push(`Lint reported problems (exit ${g.lint.exitCode}).`);
  if (g.unsafe.length) warnings.push(`${g.unsafe.length} potentially unsafe code pattern(s) to review.`);
  if (!g.hygiene.readme) warnings.push("README is missing.");
  if (!g.hygiene.architecture) warnings.push("Architecture documentation is missing.");
  if (!g.hygiene.ci) warnings.push("No CI workflow.");
  if (g.untracedRequirements.length) warnings.push(`Targeted requirements without a verified milestone: ${g.untracedRequirements.join(", ")}.`);
  if (g.secrets.length) warnings.push(`${g.secrets.length} lower-severity secret-scan finding(s).`);
  return { outcome: warnings.length ? "passed_with_warnings" : "passed", reasons, warnings };
}

/** Requirement → milestone → verification trace. */
export function requirementTrace(b: Blueprint, verified: ReadonlySet<string>) {
  return b.requirementTrace.map((t) => ({
    requirementId: t.requirementId, skill: t.skill, milestones: t.milestoneKeys,
    verifiedBy: t.milestoneKeys.filter((k) => verified.has(k)),
    status: t.milestoneKeys.some((k) => verified.has(k)) ? "verified" : t.milestoneKeys.length ? "not_verified" : "not_planned",
  }));
}

/** Values of ProRez's own credentials, for the literal-value secret scan. */
export function knownSecretValues(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const keys = ["DATABASE_URL", "DIRECT_URL", "SUPABASE_SECRET_KEY", "SUPABASE_PUBLISHABLE_KEY", "TELEGRAM_BOT_TOKEN", "TAVILY_API_KEY", "BRAVE_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "GH_TOKEN"];
  const values: string[] = [];
  for (const k of keys) {
    const v = env[k];
    if (!v) continue;
    values.push(v);
    try { const u = new URL(v); if (u.password) values.push(decodeURIComponent(u.password)); } catch { /* not a URL */ }
  }
  return values;
}
