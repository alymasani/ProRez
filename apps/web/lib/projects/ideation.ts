/**
 * Milestone 5B/5C core: proposal generation from the archetype library, the
 * explainable evaluation rubric, novelty against existing work, feasibility,
 * blueprint construction and blueprint validation. Pure functions only; the
 * AI planner produces the same shapes and is scored by the same rubric.
 */
import { createHash } from "node:crypto";
import { ARCHETYPES, type Archetype } from "./archetypes";
import type { GapReport } from "./gap";
import { blueprintSchema, DEFAULT_RUBRIC, type Blueprint, type BuildConstraints, type Proposal, type ProposalScores, type Tier } from "./schemas";
import { skillCatalog } from "../skills/catalog";

export const PROPOSAL_PROMPT_VERSION = 1;
const nameOf = (id: string) => skillCatalog.find((s) => s.id === id)?.name ?? id;
const IMPORTANCE = { required: 1, preferred: 0.6, unknown: 0.35 } as const;

export interface ExistingWork { title: string; technologies: string[]; text: string }
export interface ProfileSkills { confirmed: Set<string> }

const STOP = new Set(["the", "and", "with", "for", "a", "an", "of", "to", "in", "on", "app", "application", "project", "system", "tool", "using", "based"]);
function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().replace(/[^a-z0-9+#.\s]/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOP.has(t)));
}
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Similarity of a proposal to each existing project; the highest is the novelty risk. */
export function noveltyCheck(p: { title: string; newTechnologies: string[]; challenges: string[]; techIds: string[] }, existing: readonly ExistingWork[]) {
  const pt = tokens([p.title, ...p.newTechnologies, ...p.challenges, ...p.techIds.map(nameOf)].join(" "));
  let best = { similarity: 0, title: null as string | null };
  for (const e of existing) {
    const sim = jaccard(pt, tokens([e.title, ...e.technologies, e.text].join(" ")));
    if (sim > best.similarity) best = { similarity: sim, title: e.title };
  }
  return { ...best, nearDuplicate: best.similarity >= 0.3 };
}

const HEAVY_INFRA: [string, RegExp][] = [
  ["Spark cluster", /\b(?:apache )?spark\b/],
  ["Kafka", /\bkafka\b|\bstrimzi\b/],
  ["Kubernetes cluster", /\bkind\b|\bminikube\b|\bhelm\b|\bkubebuilder\b|\bkeda\b/],
  ["local LLM", /\bollama\b|\bllama\.cpp\b|\bvllm\b/],
  ["Iceberg/Hadoop", /\biceberg\b|\bhadoop\b|\bhdfs\b/],
  ["Elasticsearch", /\belasticsearch\b|\bopensearch\b/],
];

export function feasibilityChecks(a: Pick<Archetype, "paidServices" | "hardware" | "newTechnologies" | "skills" | "externalDeps">, c: BuildConstraints) {
  const issues: string[] = [];
  let score = 1;
  if (a.paidServices.length) { score -= 0.3; issues.push(`Requires paid services: ${a.paidServices.join(", ")}.`); }
  if (a.hardware.length) { score -= 0.3; issues.push(`Requires hardware: ${a.hardware.join(", ")}.`); }
  const haystack = [...a.newTechnologies, ...a.externalDeps, ...a.skills.map((s) => nameOf(s.id))].join(" ").toLowerCase();
  const avoided = c.avoidTechnologies.filter((t) => haystack.includes(t.toLowerCase()));
  if (avoided.length) { score -= 0.4; issues.push(`Uses technologies you asked to avoid: ${avoided.join(", ")}.`); }
  // Services that cannot run inside the offline, resource-limited sandbox: tests would need real clusters or
  // multi-GB models (live test 2026-11-25: AI proposals needing Spark/Kafka/kind/Ollama all scored feasibility 1.0).
  const heavy = HEAVY_INFRA.filter(([, re]) => re.test(haystack)).map(([name]) => name);
  if (heavy.length) {
    score -= Math.min(0.45, 0.15 * heavy.length);
    issues.push(`Needs infrastructure the offline sandbox cannot run (${heavy.join(", ")}); plan mocks or embedded substitutes, or expect a partial build.`);
  }
  const wanted = c.includeTechnologies.filter((t) => haystack.includes(t.toLowerCase()));
  if (c.includeTechnologies.length && !wanted.length) { score -= 0.15; issues.push("Does not use any of your requested technologies."); }
  return { score: Math.max(0, Math.min(1, score)), issues, runsLocally: !a.paidServices.length && !a.hardware.length };
}

export function scoreProposal(a: Archetype, report: GapReport, profile: ProfileSkills, existing: readonly ExistingWork[], c: BuildConstraints, tier: Tier) {
  const skillW = new Map(a.skills.map((s) => [s.id, s.weight]));
  const reqTotal = report.requirements.reduce((s, r) => s + IMPORTANCE[r.priority], 0);
  const reqHit = report.requirements.reduce((s, r) => s + (skillW.has(r.skillId) ? IMPORTANCE[r.priority] : 0), 0);
  const jobRelevance = reqTotal ? reqHit / reqTotal : 0.3;
  const top = report.priorities.slice(0, 6);
  const topTotal = top.reduce((s, p) => s + p.score, 0);
  const gapHit = report.priorities.reduce((s, p) => s + p.score * (skillW.get(p.skillId) ?? 0), 0);
  const gapCoverage = topTotal ? Math.min(1, gapHit / topTotal) : 0;
  const engineeringDepth = Math.min(1, a.depth * (tier === "standard" ? 0.85 : tier === "flagship" ? 1.05 : 1));
  const novelty = noveltyCheck({ title: a.title, newTechnologies: a.newTechnologies, challenges: a.challenges, techIds: a.skills.map((s) => s.id) }, existing);
  const weightSum = a.skills.reduce((s, x) => s + x.weight, 0) || 1;
  const alreadyShown = a.skills.reduce((s, x) => s + (profile.confirmed.has(x.id) ? x.weight : 0), 0) / weightSum;
  const rawDiff = Math.max(0, 1 - novelty.similarity * 1.5 - 0.35 * alreadyShown);
  const differentiation = c.novelty === "allow_reuse" ? 0.8 + 0.2 * rawDiff : c.novelty === "neutral" ? 0.5 + 0.5 * rawDiff : rawDiff;
  const feas = feasibilityChecks(a, c);
  const learningValue = 1 - alreadyShown;
  const scores: ProposalScores = { jobRelevance, gapCoverage, engineeringDepth, differentiation, feasibility: feas.score, learningValue };
  const w = { ...DEFAULT_RUBRIC, ...c.weights };
  const wsum = Object.values(w).reduce((s, x) => s + (x ?? 0), 0) || 1;
  const total = Math.round((100 * (Object.keys(scores) as (keyof ProposalScores)[]).reduce((s, k) => s + scores[k] * (w[k] ?? 0), 0)) / wsum * 10) / 10;
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    scores: Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, round(v)])) as ProposalScores,
    total, weights: w, novelty, feasibility: feas,
    explanation: {
      coveredRequirements: report.requirements.filter((r) => skillW.has(r.skillId)).map((r) => ({ id: r.id, name: r.name, priority: r.priority, evidence: r.evidence })),
      coveredGaps: report.priorities.filter((p) => skillW.has(p.skillId)).map((p) => p.name),
      alreadyDemonstratedShare: round(alreadyShown),
    },
  };
}

export function archetypeToProposal(a: Archetype, report: GapReport, profile: ProfileSkills, tier: Tier): Proposal {
  const skillIds = new Set(a.skills.map((s) => s.id));
  return {
    archetypeId: a.id, title: a.title, pitch: a.pitch, problem: a.problem, primaryDomain: a.primaryDomain, runtime: a.runtime,
    targetRequirementIds: report.requirements.filter((r) => skillIds.has(r.skillId)).map((r) => r.id),
    skillGapsAddressed: report.priorities.filter((p) => skillIds.has(p.skillId)).map((p) => p.name),
    existingSkillsLeveraged: a.leverages.filter((id) => profile.confirmed.has(id)).map(nameOf),
    newTechnologies: a.newTechnologies, users: a.users, challenges: a.challenges, deliverables: a.deliverables,
    architecture: a.components, complexity: tier, externalDependencies: a.externalDeps, paidServices: a.paidServices,
    hardware: a.hardware, risks: a.risks, portfolioValue: a.portfolioValue,
  };
}

/** Ranks the archetype library and picks a diverse top-N (same domain only when the job concentrates there). */
export function localProposals(report: GapReport, profile: ProfileSkills, existing: readonly ExistingWork[], c: BuildConstraints, tier: Tier, exclude: ReadonlySet<string> = new Set()) {
  // A proposal must touch at least one real job requirement; diversity never justifies an unrelated project
  // (live test 2026-11-25: a storage engine was offered for a Java/Spark/Kubernetes job). Fewer, honest proposals beat padding.
  const ranked = ARCHETYPES.filter((a) => !exclude.has(a.id))
    .map((a) => ({ a, s: scoreProposal(a, report, profile, existing, c, tier) }))
    .filter((r) => r.s.explanation.coveredRequirements.length > 0)
    .sort((x, y) => y.s.total - x.s.total || x.a.id.localeCompare(y.a.id));
  const topAreas = report.developmentAreas.slice(0, 3).map((d) => d.area);
  const concentrated = topAreas.length > 0 && new Set(topAreas).size === 1;
  const picked: typeof ranked = [];
  const domains = new Set<string>();
  for (const r of ranked) {
    if (picked.length >= c.proposalCount) break;
    if (!concentrated && domains.has(r.a.primaryDomain) && ranked.length - picked.length > c.proposalCount) continue;
    picked.push(r);
    domains.add(r.a.primaryDomain);
  }
  for (const r of ranked) if (picked.length < c.proposalCount && !picked.includes(r)) picked.push(r);
  return picked.map(({ a, s }) => ({ proposal: archetypeToProposal(a, report, profile, tier), evaluation: s }));
}

const COMMANDS = {
  node: { install: "npm install --no-audit --no-fund", build: "npm run build --if-present", lint: "npm run lint --if-present", test: "npm test" },
  python: { install: "python -m venv .venv && .venv/bin/pip install -q -r requirements.txt", build: ".venv/bin/python -m compileall -q .", lint: null, test: ".venv/bin/python -m pytest -q" },
  go: { install: null, build: "go build ./...", lint: "go vet ./...", test: "go test ./..." },
  rust: { install: "cargo fetch", build: "cargo build --offline", lint: null, test: "cargo test --offline" },
} as const;
export const runtimeCommands = (runtime: keyof typeof COMMANDS) => COMMANDS[runtime];

/** Deterministic blueprint for an archetype-based proposal (the `local` planner). */
export function archetypeBlueprint(a: Archetype, proposal: Proposal, report: GapReport, tier: Tier): Blueprint {
  const targets = report.requirements.filter((r) => proposal.targetRequirementIds.includes(r.id));
  const milestones = a.milestones.map((ms) => ({
    key: ms.key, title: ms.title, objective: ms.objective, deliverables: ms.deliverables, modules: ms.modules, dependsOn: ms.dependsOn,
    acceptance: ms.acceptance, tests: ms.tests, risks: ms.risks.length ? ms.risks : ["None identified beyond the project risks."],
    evidence: `Planned tests pass in the sandbox (${ms.tests.slice(0, 2).join("; ")}) and the deliverables exist in the repository.`,
    requirementIds: targets.filter((r) => ms.skills.includes(r.skillId)).map((r) => r.id),
  }));
  if (tier === "flagship") {
    const last = milestones.at(-1)!.key;
    milestones.push({
      key: "m-hardening", title: "Hardening, observability and benchmarks report",
      objective: "Add fault-injection coverage for remaining failure modes, structured metrics, and a benchmark report with the environment documented.",
      deliverables: ["Fault-injection tests", "Metrics/logging", "BENCHMARKS.md"], modules: a.components.map((c) => c.name).slice(0, 4),
      dependsOn: [last], acceptance: ["Every failure scenario in the test plan has an automated test", "Benchmarks are reproducible from a documented command"],
      tests: a.testPlan.failure.map((f) => `failure: ${f}`).slice(0, 6), risks: ["Benchmark noise: report environment and variance"],
      evidence: "Failure and benchmark suites pass in the sandbox.", requirementIds: [],
    });
  }
  const testPlan = {
    unit: a.testPlan.unit, integration: a.testPlan.integration, e2e: a.testPlan.e2e, failure: a.testPlan.failure,
    performance: tier === "standard" ? [] : a.testPlan.performance, security: a.testPlan.security,
    fixtures: ["Deterministic, synthetic fixtures generated in tests; no network or personal data."],
    ci: ["GitHub Actions workflow running install, build and the full test suite on push."],
  };
  const cmds = COMMANDS[a.runtime];
  const needsRegistry = !!cmds.install && !(a.externalDeps.length === 1 && /standard library/i.test(a.externalDeps[0]));
  return {
    schemaVersion: 1, title: a.title, summary: `${a.pitch} ${a.problem}`, tier, runtime: a.runtime,
    architecture: {
      overview: `${a.title}. Components: ${a.components.map((c) => c.name).join(", ")}. ${a.dataFlow}`,
      components: a.components.map((c) => ({ ...c, interfaces: [`${c.name} public module API (typed, documented)`] })),
      dataFlow: a.dataFlow, dataModels: a.dataModels, apis: a.components.map((c) => `${c.name}: ${c.responsibility}`),
      persistence: a.dataModels.length ? `Data models: ${a.dataModels.join("; ")}.` : "In-memory only.",
      concurrency: a.concurrency, security: a.security, observability: a.observability, errorHandling: a.errorHandling,
      recovery: a.testPlan.failure.length ? `Recovery behaviour verified for: ${a.testPlan.failure.join(", ")}.` : "Not applicable.",
      performance: a.performance, deployment: a.deployment,
    },
    stack: [{ technology: a.runtime === "node" ? "TypeScript on Node.js 22" : a.runtime === "python" ? "Python 3.12" : a.runtime === "go" ? "Go 1.23" : "Rust (stable)", purpose: "Primary implementation language" },
      ...a.externalDeps.filter((d) => !/standard library/i.test(d)).map((d) => ({ technology: d, purpose: "Dependency" }))],
    decisions: a.decisions.map((d) => ({ ...d, constraints: "Runs locally with free tooling; no paid services." })),
    milestones,
    testPlan,
    deliverables: [...a.deliverables, "README with setup, usage and limitations", "ARCHITECTURE.md with decisions and tradeoffs", "CI workflow"],
    commands: { install: cmds.install, build: cmds.build, lint: cmds.lint, test: cmds.test },
    externalServices: a.paidServices,
    networkPermission: needsRegistry ? "registry" : "none",
    limitations: ["Generated with AI assistance; personal contribution must be reviewed before resume use.", ...a.risks.slice(0, 3)],
    requirementTrace: targets.map((r) => ({ requirementId: r.id, skill: r.name, milestoneKeys: milestones.filter((x) => x.requirementIds.includes(r.id)).map((x) => x.key) })),
  };
}

export interface BlueprintValidation { ok: boolean; errors: string[]; warnings: string[] }

export function validateBlueprint(input: unknown, targetRequirementIds: readonly string[] = []): BlueprintValidation & { blueprint?: Blueprint } {
  const parsed = blueprintSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join(".")}: ${i.message}`), warnings: [] };
  const b = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const ms of b.milestones) {
    if (seen.has(ms.key)) errors.push(`Duplicate milestone key ${ms.key}.`);
    for (const d of ms.dependsOn) if (!seen.has(d)) errors.push(`Milestone ${ms.key} depends on ${d}, which is not an earlier milestone (cycle or bad order).`);
    if (!ms.acceptance.length) errors.push(`Milestone ${ms.key} has no acceptance criteria.`);
    if (!ms.tests.length) errors.push(`Milestone ${ms.key} has no tests.`);
    seen.add(ms.key);
  }
  for (const id of targetRequirementIds) {
    const t = b.requirementTrace.find((x) => x.requirementId === id);
    if (!t || !t.milestoneKeys.length) warnings.push(`Requirement ${id} is targeted but no milestone implements it.`);
    else for (const k of t.milestoneKeys) if (!seen.has(k)) errors.push(`Trace for ${id} references unknown milestone ${k}.`);
  }
  if (!b.testPlan.unit.length || !b.testPlan.integration.length) errors.push("The test plan needs unit and integration tests.");
  if (b.tier !== "standard" && !b.testPlan.failure.length) errors.push("Advanced and flagship blueprints need failure-scenario tests.");
  // Executability: stored and viewable, but approval is blocked (approveBlueprint) while issues remain.
  warnings.push(...sandboxCompatibility(b));
  return { ok: errors.length === 0, errors, warnings, blueprint: b };
}

/** Toolchains each sandbox image actually provides (lib/projects/sandbox.ts RUNTIME_IMAGES). */
const FOREIGN_TOOLCHAINS: Record<Blueprint["runtime"], [string, RegExp][]> = {
  node: [["JDK/JVM", /\b(?:java|jdk|jvm|gradle|maven|scala|kotlin)\b/i], ["Python interpreter", /\bpython\b|\bpip\b|\bpytest\b/i], ["Go toolchain", /\bgo \d|\bgolang\b/i], ["Rust toolchain", /\brust\b|\bcargo\b/i]],
  python: [["JDK/JVM", /\b(?:java|jdk|jvm|gradle|maven|scala|kotlin)\b/i], ["Node.js", /\bnode(?:\.js)?\b|\bnpm\b/i], ["Go toolchain", /\bgo \d|\bgolang\b/i], ["Rust toolchain", /\brust\b|\bcargo\b/i]],
  go: [["JDK/JVM", /\b(?:java|jdk|jvm|gradle|maven|scala|kotlin)\b/i], ["Node.js", /\bnode(?:\.js)?\b|\bnpm\b/i], ["Python interpreter", /\bpython\b|\bpytest\b/i], ["Rust toolchain", /\brust\b|\bcargo\b/i]],
  rust: [["JDK/JVM", /\b(?:java|jdk|jvm|gradle|maven|scala|kotlin)\b/i], ["Node.js", /\bnode(?:\.js)?\b|\bnpm\b/i], ["Python interpreter", /\bpython\b|\bpytest\b/i], ["Go toolchain", /\bgo \d|\bgolang\b/i]],
};

/**
 * Issues that make a blueprint unbuildable in its single-runtime sandbox
 * (live test 2026-11-25: a `python` blueprint required Java 17, Gradle and Scala).
 */
export function sandboxCompatibility(b: Blueprint): string[] {
  const stack = [...b.stack.map((s) => s.technology), b.commands.install ?? "", b.commands.build ?? "", b.commands.test].join(" ");
  const foreign = FOREIGN_TOOLCHAINS[b.runtime].filter(([, re]) => re.test(stack)).map(([name]) => name);
  return foreign.length ? [`Not executable in the ${b.runtime} sandbox: the stack needs ${foreign.join(", ")}, which the ${b.runtime} image does not provide. Narrow the stack to one runtime before approval.`] : [];
}

export function blueprintHash(b: Blueprint): string {
  return createHash("sha256").update(JSON.stringify(b)).digest("hex");
}
