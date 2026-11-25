/**
 * Milestone 5 end-to-end against real PostgreSQL, with real Docker sandbox
 * builds/tests of real generated files. The coding agent and GitHub are
 * deterministic fakes (no paid inference, no network publication); everything
 * else (planning, approvals, leases, recovery, QA gate, publication workflow,
 * portfolio and Telegram outbox) is the production code path.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestPrisma, truncateAll } from "./helpers";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { fixtureCodingAgent, type CodingAgent } from "@/lib/projects/agents";
import { projectConfigFromEnv } from "@/lib/projects/config";
import type { GitHub } from "@/lib/projects/github";
import { localPlanner } from "@/lib/projects/providers/planner";
import { acceptProject, approvePublication, preparePublication, runPublication } from "@/lib/projects/publish";
import { claimExecution, runExecution } from "@/lib/projects/runner";
import { dockerAvailable } from "@/lib/projects/sandbox";
import {
  approveBlueprint, cancelBuild, createBuildForJob, queueBuild, requestBlueprintApproval, runBlueprint, runIdeation, setProposalStatus, ownedBuild,
} from "@/lib/projects/service";
import type { Proposal } from "@/lib/projects/schemas";
import { git } from "@/lib/projects/workspace";

const db = createTestPrisma();
afterAll(() => db.$disconnect());
let DOCKER = false;
let root = "";
beforeAll(async () => { DOCKER = await dockerAvailable(); root = await mkdtemp(path.join(tmpdir(), "prorez-ws-")); });
beforeEach(() => truncateAll(db));

const config = () => ({ ...projectConfigFromEnv({ PROREZ_WORKSPACE_ROOT: root, PROREZ_PROJECT_MAX_REPAIRS: "2" }), heartbeatMs: 150, leaseMs: 60_000, memory: "512m", cpus: "1", pids: 256 });

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "c", "cpp", "embedded", "stm32", "freertos", "javascript", "react"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  await db.experience.create({ data: { userId: user.id, kind: "employment", title: "SOAR flight software", technologies: ["C++", "STM32", "FreeRTOS"], description: "Unscented Kalman filter and embedded drivers" } });
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Northwind", title: "Backend Developer Intern", jobType: "internship",
    firstDiscoveredAt: new Date(), primarySourceId: "src-company-site",
    description: [
      "Requirements:",
      "Experience building REST APIs with TypeScript and Node.js is required.",
      "Must understand networking and HTTP.",
      "Automated testing and continuous integration (CI/CD) required.",
      "Preferred: Docker and Kubernetes.",
      "Bachelor's degree in Computer Science required.",
    ].join("\n"),
  } });
  return { user, job };
}

/** Real files for any Node milestone: an implementation and a node:test suite. */
function nodeScript(keys: string[], opts: { failFirst?: string; onCall?: (key: string, attempt: number) => void } = {}) {
  const script: Record<string, (attempt: number) => Record<string, string>> = {};
  keys.forEach((key, i) => {
    const fn = `m${i + 1}`;
    script[key] = (attempt) => {
      opts.onCall?.(key, attempt);
      const broken = opts.failFirst === key && attempt === 1;
      return {
        "package.json": JSON.stringify({ name: "generated-project", version: "1.0.0", type: "module", private: true, scripts: { test: "node --test --test-reporter=tap" } }, null, 2),
        [`src/${fn}.js`]: `export function ${fn}(a, b) { return ${broken ? "a - b" : "a + b"}; }\n`,
        [`test/${fn}.test.js`]: `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { ${fn} } from "../src/${fn}.js";\ntest("${key} adds", () => assert.equal(${fn}(2, 3), 5));\ntest("${key} is pure", () => assert.equal(${fn}(1, 1), ${fn}(1, 1)));\n`,
        "README.md": `# Generated project\n\nMilestones so far: ${keys.slice(0, i + 1).join(", ")}.\n\n## Limitations\nAI-assisted test fixture.\n`,
        "ARCHITECTURE.md": "# Architecture\n\nModules per milestone; node:test suite.\n",
        ".github/workflows/ci.yml": "name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm test\n",
      };
    };
  });
  return script;
}

async function planned(userId: string, jobId: string) {
  const build = await createBuildForJob(db, userId, jobId);
  if (!build.ok) throw new Error(build.message);
  const ideas = await runIdeation(db, userId, build.value.id, localPlanner, config());
  if (!ideas.ok) throw new Error(ideas.message);
  const proposals = await db.projectProposal.findMany({ where: { buildId: build.value.id }, orderBy: { rank: "asc" } });
  const node = proposals.find((p) => (p.content as unknown as Proposal).runtime === "node")!;
  expect(node, "a Node proposal for a TypeScript/Node job").toBeTruthy();
  expect(await setProposalStatus(db, userId, build.value.id, node.id, "selected")).toMatchObject({ ok: true });
  expect(await runBlueprint(db, userId, build.value.id, localPlanner)).toMatchObject({ ok: true });
  return { buildId: build.value.id, proposals, node };
}

async function approve(userId: string, buildId: string) {
  expect(await requestBlueprintApproval(db, userId, buildId)).toMatchObject({ ok: true });
  expect(await approveBlueprint(db, userId, buildId, { confirmScope: true, confirmTechnologies: true, confirmExternalServices: true, confirmExecution: true, repoOwner: "octo-owner", repoName: "gateway-project", visibility: "private", allowRegistryNetwork: true })).toMatchObject({ ok: true });
}

function fakeGitHub(opts: { exists?: boolean } = {}) {
  const calls: string[] = [];
  let exists = opts.exists ?? false;
  const gh: GitHub = {
    async whoami() { calls.push("whoami"); return "octo-owner"; },
    async canPublishTo(owner, login) { calls.push(`can:${owner}`); return owner === login; },
    async repoExists() { calls.push("exists"); return exists; },
    async createRepo(owner, name, visibility) { calls.push(`create:${owner}/${name}:${visibility}`); exists = true; return `https://github.com/${owner}/${name}`; },
    async push(_dir, owner, name, commit) { calls.push(`push:${owner}/${name}@${commit.slice(0, 7)}`); },
  };
  return { gh, calls };
}

describe("5A–5C planning", () => {
  it("analyses a real job, persists versioned results, generates distinct proposals and an approved immutable blueprint", async () => {
    const { user, job } = await seed();
    const first = await createBuildForJob(db, user.id, job.id);
    const again = await createBuildForJob(db, user.id, job.id);
    expect(first).toMatchObject({ ok: true, value: { created: true } });
    expect(again).toMatchObject({ ok: true, value: { id: first.ok ? first.value.id : "", created: false } });
    const analysis = await db.projectGapAnalysis.findFirstOrThrow({ where: { jobId: job.id } });
    const report = analysis.result as { requirements: { skillId: string; evidence: string }[]; nonProjectRemediable: { kind: string }[] };
    expect(report.requirements.find((r) => r.skillId === "typescript")?.evidence).toBe("partial"); // transfers from confirmed JavaScript
    expect(report.requirements.find((r) => r.skillId === "node")?.evidence).toBe("missing_evidence"); // not recorded, not asserted as a true gap
    expect(report.nonProjectRemediable.map((n) => n.kind)).toContain("degree");
    expect(analysis).toMatchObject({ profileVersion: expect.any(Number), analysisVersion: 1, jobVersion: 1 });

    const { buildId, proposals } = await planned(user.id, job.id);
    expect(proposals).toHaveLength(3);
    expect(new Set(proposals.map((p) => (p.content as unknown as Proposal).archetypeId)).size).toBe(3);
    const reqIds = new Set((analysis.result as { requirements: { id: string }[] }).requirements.map((r) => r.id));
    for (const p of proposals) for (const id of (p.content as unknown as Proposal).targetRequirementIds) expect(reqIds.has(id)).toBe(true);

    // Execution cannot be queued before approval.
    expect(await queueBuild(db, user.id, buildId)).toMatchObject({ ok: false });
    await approve(user.id, buildId);
    const bp = await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } });
    expect(bp.approval).toMatchObject({ repository: { owner: "octo-owner", visibility: "private" }, network: "registry-install-only" });
    await expect(db.projectBlueprint.update({ where: { id: bp.id }, data: { content: { tampered: true } } })).rejects.toThrow(/immutable/);
    // Notifications were queued once each (dedupe keys).
    const types = (await db.notificationOutbox.findMany({ where: { userId: user.id } })).map((n) => n.type).sort();
    expect(types).toEqual(["project_awaiting_approval", "project_proposed"]);
    // Owner isolation: another account sees nothing and cannot act.
    const other = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner" } });
    expect(await ownedBuild(db, other.id, buildId)).toBeNull();
    expect(await queueBuild(db, other.id, buildId)).toMatchObject({ ok: false });
  });
});

describe.runIf(process.env.PROREZ_SKIP_DOCKER_TESTS !== "1")("5D–5F execution (real Docker sandbox)", () => {
  it("builds milestones for real, recovers from a worker interruption, repairs a failing milestone, gates quality, and publishes only after approval", async (ctx) => {
    if (!DOCKER) ctx.skip();
    const { user, job } = await seed();
    const { buildId } = await planned(user.id, job.id);
    await approve(user.id, buildId);
    const bp = await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } });
    const keys = (bp.content as { milestones: { key: string }[] }).milestones.map((m) => m.key);
    const queued = await queueBuild(db, user.id, buildId, { agent: "fixture", milestoneLimit: 2 });
    if (!queued.ok) throw new Error(queued.message);

    // First worker: dies (shutdown) when the agent starts milestone 2.
    const shutdown = new AbortController();
    let m2Calls = 0;
    const script = nodeScript(keys, { failFirst: keys[1], onCall: (key) => { if (key === keys[1] && ++m2Calls === 1) shutdown.abort(); } });
    const agentFor = (): CodingAgent => fixtureCodingAgent(script, process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL);
    const claim1 = await claimExecution(db, "worker-a", config());
    expect(claim1).toMatchObject({ id: queued.value.executionId, recovered: false });
    expect(await claimExecution(db, "worker-b", config())).toBeNull(); // single concurrency
    expect(await runExecution({ db, owner: "worker-a", config: config(), agentFor, shutdown: shutdown.signal, knownSecrets: [] }, claim1!.id)).toBe("lost");
    const mid = await db.projectExecution.findUniqueOrThrow({ where: { id: claim1!.id } });
    expect(mid).toMatchObject({ status: "running", milestoneIndex: 1 });

    // Second worker recovers the expired lease and resumes from the verified commit.
    const claim2 = await claimExecution(db, "worker-b", config());
    expect(claim2).toMatchObject({ id: claim1!.id, recovered: true });
    expect(await runExecution({ db, owner: "worker-b", config: config(), agentFor, knownSecrets: [] }, claim2!.id, true)).toBe("succeeded");

    const exec = await db.projectExecution.findUniqueOrThrow({ where: { id: claim1!.id }, include: { events: true, testResults: true, reviews: true } });
    expect(exec).toMatchObject({ status: "succeeded", milestoneIndex: 2, repairs: 1 });
    const kinds = exec.events.map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["workspace_ready", "recovered", "tests_failed", "milestone_verified", "quality_gate"]));
    expect(kinds.filter((k) => k === "milestone_verified")).toHaveLength(2);
    const m2Tests = exec.testResults.filter((t) => t.milestoneKey === keys[1] && t.step === "test").sort((a, b) => a.attempt - b.attempt);
    expect(m2Tests[0]).toMatchObject({ attempt: 1, failed: 1, passed: 3 }); // m1's 2 + m2's passing test; m2 "adds" fails
    expect(m2Tests.at(-1)).toMatchObject({ exitCode: 0, failed: 0, passed: 4 });
    const final = exec.testResults.find((t) => t.milestoneKey === "final" && t.step === "test")!;
    expect(final).toMatchObject({ exitCode: 0, passed: 4, failed: 0 });
    expect(exec.reviews[0].outcome).toMatch(/^passed/);
    expect(existsSync(path.join(exec.workspacePath!, "src/m2.js"))).toBe(true);
    expect(await git(exec.workspacePath!, ["rev-parse", "HEAD"])).toBe(exec.verifiedCommit);
    expect((await ownedBuild(db, user.id, buildId))!.status).toBe("awaiting_review");

    const outbox = (await db.notificationOutbox.findMany({ where: { userId: user.id } })).map((n) => n.type);
    expect(outbox).toEqual(expect.arrayContaining(["project_implementation_started", "project_milestone_completed", "project_tests_failed", "project_tests_passed"]));
    expect(outbox.filter((t) => t === "project_milestone_completed")).toHaveLength(2);

    // 5F: publication requires explicit approval bound to the reviewed commit.
    expect(await preparePublication(db, user.id, buildId, { owner: "octo-owner", repoName: "gateway-project", visibility: "private" })).toMatchObject({ ok: true });
    const { gh, calls } = fakeGitHub();
    const pub = await db.projectPublication.findFirstOrThrow({ where: { buildId } });
    expect(await runPublication(db, pub.id, gh, [])).toMatchObject({ ok: false }); // not approved: nothing happens
    expect(calls).toEqual([]);
    expect(await approvePublication(db, user.id, buildId, { typedName: "wrong/name", confirmPublic: false })).toMatchObject({ ok: false, code: "validation" });
    const approved = await approvePublication(db, user.id, buildId, { typedName: "octo-owner/gateway-project", confirmPublic: false });
    expect(approved).toMatchObject({ ok: true });
    const published = await runPublication(db, pub.id, gh, []);
    expect(published).toMatchObject({ ok: true, value: { url: "https://github.com/octo-owner/gateway-project" } });
    expect(calls).toEqual(["whoami", "can:octo-owner", "exists", "create:octo-owner/gateway-project:private", `push:octo-owner/gateway-project@${exec.verifiedCommit!.slice(0, 7)}`]);
    expect(await runPublication(db, pub.id, gh, [])).toMatchObject({ ok: true }); // idempotent: no second create/push
    expect(calls.filter((c) => c.startsWith("create"))).toHaveLength(1);
    expect(await approvePublication(db, user.id, buildId, { typedName: "octo-owner/gateway-project", confirmPublic: false })).toMatchObject({ ok: false });

    // Portfolio: AI-assisted, unverified evidence; proficiency untouched.
    const xp = await db.experience.findFirstOrThrow({ where: { userId: user.id, sourceRef: `project-build:${buildId}` }, include: { evidence: true } });
    expect(xp).toMatchObject({ url: "https://github.com/octo-owner/gateway-project", source: "project_builder" });
    expect(xp.description).toMatch(/AI-assisted/);
    expect(xp.evidence.length).toBeGreaterThan(0);
    expect(xp.evidence.every((e) => e.verification === "unverified")).toBe(true);
    expect((await db.userSkill.findFirstOrThrow({ where: { userId: user.id, skillId: "javascript" } })).selfProficiency).toBe(4);
    expect(await acceptProject(db, user.id, buildId)).toMatchObject({ ok: true });
    expect((await ownedBuild(db, user.id, buildId))!.status).toBe("completed");
    expect((await db.notificationOutbox.findMany({ where: { userId: user.id, type: "project_published" } }))).toHaveLength(1);
  }, 240_000);

  it("refuses to publish over an existing repository or a workspace changed after approval", async (ctx) => {
    if (!DOCKER) ctx.skip();
    const { user, job } = await seed();
    const { buildId } = await planned(user.id, job.id);
    await approve(user.id, buildId);
    const keys = ((await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } })).content as { milestones: { key: string }[] }).milestones.map((m) => m.key);
    const q = await queueBuild(db, user.id, buildId, { agent: "fixture", milestoneLimit: 1 });
    if (!q.ok) throw new Error(q.message);
    const claim = await claimExecution(db, "w", config());
    const o = await runExecution({ db, owner: "w", config: config(), agentFor: () => fixtureCodingAgent(nodeScript(keys), process.env.TEST_DATABASE_URL), knownSecrets: [] }, claim!.id);
    expect(o).toBe("succeeded");
    await preparePublication(db, user.id, buildId, { owner: "octo-owner", repoName: "taken", visibility: "private" });
    await approvePublication(db, user.id, buildId, { typedName: "octo-owner/taken", confirmPublic: false });
    const pub = await db.projectPublication.findFirstOrThrow({ where: { buildId } });
    const existing = fakeGitHub({ exists: true });
    expect(await runPublication(db, pub.id, existing.gh, [])).toMatchObject({ ok: false, message: expect.stringMatching(/already exists/) });
    expect(existing.calls.some((c) => c.startsWith("create") || c.startsWith("push"))).toBe(false);
    // Tampering after approval blocks publication.
    await db.projectPublication.update({ where: { id: pub.id }, data: { status: "approved", error: null } });
    const exec = await db.projectExecution.findUniqueOrThrow({ where: { id: claim!.id } });
    await writeFile(path.join(exec.workspacePath!, "src/injected.js"), "export const x = 1;\n");
    const fresh = fakeGitHub();
    expect(await runPublication(db, pub.id, fresh.gh, [])).toMatchObject({ ok: false, message: expect.stringMatching(/changed after approval/) });
    expect(fresh.calls).toEqual([]);
  }, 180_000);

  it("continues a bounded build without regenerating verified milestones and discards a stale publication review", async (ctx) => {
    if (!DOCKER) ctx.skip();
    const { continueBuild } = await import("@/lib/projects/service");
    const { user, job } = await seed();
    const { buildId } = await planned(user.id, job.id);
    await approve(user.id, buildId);
    const keys = ((await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } })).content as { milestones: { key: string }[] }).milestones.map((m) => m.key);
    const calls: string[] = [];
    const script = nodeScript(keys, { onCall: (key, attempt) => calls.push(`${key}#${attempt}`) });
    const agentFor = () => fixtureCodingAgent(script, process.env.TEST_DATABASE_URL);
    const q = await queueBuild(db, user.id, buildId, { agent: "fixture", milestoneLimit: 1 });
    if (!q.ok) throw new Error(q.message);
    const c1 = await claimExecution(db, "w", config());
    expect(await runExecution({ db, owner: "w", config: config(), agentFor, knownSecrets: [] }, c1!.id)).toBe("succeeded");
    const first = await db.projectExecution.findUniqueOrThrow({ where: { id: c1!.id } });
    expect(await preparePublication(db, user.id, buildId, { owner: "octo-owner", repoName: "partial", visibility: "private" })).toMatchObject({ ok: true });

    const cont = await continueBuild(db, user.id, buildId);
    expect(cont).toMatchObject({ ok: true, value: { from: 1 } });
    expect(await db.projectPublication.findUnique({ where: { buildId } })).toBeNull(); // bound to the old commit: discarded
    expect(await continueBuild(db, user.id, buildId)).toMatchObject({ ok: false }); // already queued
    const c2 = await claimExecution(db, "w", config());
    expect(c2).toMatchObject({ id: cont.ok ? cont.value.executionId : "", recovered: false });
    expect(await runExecution({ db, owner: "w", config: config(), agentFor, knownSecrets: [] }, c2!.id)).toBe("succeeded");
    expect(calls.filter((c) => c.startsWith(`${keys[0]}#`))).toHaveLength(1); // m1 was NOT regenerated
    const second = await db.projectExecution.findUniqueOrThrow({ where: { id: c2!.id }, include: { events: true, reviews: true } });
    expect(second).toMatchObject({ milestoneIndex: keys.length, workspacePath: first.workspacePath });
    expect(second.events.map((e) => e.kind)).toContain("resumed");
    expect(second.events.map((e) => e.kind)).not.toContain("recovered");
    expect((second.reviews[0].checks as { partialRun: boolean }).partialRun).toBe(false);
    expect(await git(first.workspacePath!, ["merge-base", "--is-ancestor", first.verifiedCommit!, second.verifiedCommit!]).then(() => true, () => false)).toBe(true);
    const started = await db.notificationOutbox.findMany({ where: { userId: user.id, type: "project_implementation_started" }, orderBy: { createdAt: "asc" } });
    expect((started.at(-1)!.payload as { text: string }).text).toMatch(/resumed .* at milestone 2 of \d+; 1 already verified/);
    expect(await continueBuild(db, user.id, buildId)).toMatchObject({ ok: false, message: expect.stringMatching(/already built/) });

    // An approved publication blocks continuation.
    await preparePublication(db, user.id, buildId, { owner: "octo-owner", repoName: "full", visibility: "private" });
    await approvePublication(db, user.id, buildId, { typedName: "octo-owner/full", confirmPublic: false });
    await db.projectExecution.update({ where: { id: c2!.id }, data: { milestoneIndex: 1 } }); // pretend partial to reach the check
    expect(await continueBuild(db, user.id, buildId)).toMatchObject({ ok: false, message: expect.stringMatching(/publication is approved/) });
  }, 240_000);

  it("repairs a final-gate failure (credential-shaped fixture) within the bound and re-verifies", async (ctx) => {
    if (!DOCKER) ctx.skip();
    const { user, job } = await seed();
    const { buildId } = await planned(user.id, job.id);
    await approve(user.id, buildId);
    const keys = ((await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } })).content as { milestones: { key: string }[] }).milestones.map((m) => m.key);
    const base = nodeScript(keys);
    const fakeKey = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");
    const script: Record<string, (attempt: number) => Record<string, string>> = {
      ...base,
      [keys[0]]: (a) => ({ ...base[keys[0]](a), "test/fixtures/leak.txt": `aws_key=${fakeKey}\n` }),
      final: () => ({ "test/fixtures/leak.txt": "aws_key=<built at runtime in tests>\n" }),
    };
    const q = await queueBuild(db, user.id, buildId, { agent: "fixture", milestoneLimit: 1 });
    if (!q.ok) throw new Error(q.message);
    const c = await claimExecution(db, "w", config());
    expect(await runExecution({ db, owner: "w", config: config(), agentFor: () => fixtureCodingAgent(script, process.env.TEST_DATABASE_URL), knownSecrets: [] }, c!.id)).toBe("succeeded");
    const exec = await db.projectExecution.findUniqueOrThrow({ where: { id: c!.id }, include: { events: true, reviews: true, testResults: true } });
    expect(exec.events.map((e) => e.kind)).toContain("final_repair");
    expect(exec.reviews[0].outcome).toMatch(/^passed/);
    expect(exec.testResults.some((t) => t.milestoneKey === "final-repair" && t.step === "test" && t.exitCode === 0)).toBe(true);
    expect(await git(exec.workspacePath!, ["show", `${exec.verifiedCommit}:test/fixtures/leak.txt`])).not.toContain(fakeKey);
    expect((await ownedBuild(db, user.id, buildId))!.status).toBe("awaiting_review");

    // Retrying when every milestone is verified re-runs only the final gate and lands in awaiting_review (live defect 2026-11-25).
    const { retryBuild } = await import("@/lib/projects/service");
    await db.projectBuild.update({ where: { id: buildId }, data: { status: "failed" } });
    const again = await retryBuild(db, user.id, buildId);
    if (!again.ok) throw new Error(again.message);
    const c2 = await claimExecution(db, "w", config());
    let calls = 0;
    expect(await runExecution({ db, owner: "w", config: config(), agentFor: () => ({ name: "fixture", model: null, run: async () => { calls++; throw new Error("no agent needed"); } }), knownSecrets: [] }, c2!.id)).toBe("succeeded");
    expect(calls).toBe(0);
    expect((await ownedBuild(db, user.id, buildId))!.status).toBe("awaiting_review");
    const msg = await db.notificationOutbox.findFirstOrThrow({ where: { userId: user.id, type: "project_implementation_started" }, orderBy: { createdAt: "desc" } });
    expect((msg.payload as { text: string }).text).toMatch(/Re-running the final quality gate .* all \d+ milestones are already verified/);
  }, 300_000);

  it("Cancel stops a running agent; without Docker nothing runs", async (ctx) => {
    if (!DOCKER) ctx.skip();
    const { user, job } = await seed();
    const { buildId } = await planned(user.id, job.id);
    await approve(user.id, buildId);
    const q = await queueBuild(db, user.id, buildId, { agent: "fixture" });
    if (!q.ok) throw new Error(q.message);
    let agentStopped = false;
    const hanging: CodingAgent = { name: "fixture", model: "fixture", run: (t) => new Promise((resolve) => {
      t.signal?.addEventListener("abort", () => { agentStopped = true; resolve({ ok: false, summary: "", costUsd: 0, inputTokens: 0, outputTokens: 0, error: "aborted", denials: [] }); });
    }) };
    const claim = await claimExecution(db, "w", config());
    const running = runExecution({ db, owner: "w", config: config(), agentFor: () => hanging, knownSecrets: [] }, claim!.id);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await cancelBuild(db, user.id, buildId)).toMatchObject({ ok: true });
    expect(await running).toBe("cancelled");
    expect(agentStopped).toBe(true);
    expect(await db.projectExecution.findUniqueOrThrow({ where: { id: claim!.id } })).toMatchObject({ status: "cancelled", leaseOwner: null });
    expect((await ownedBuild(db, user.id, buildId))!.status).toBe("cancelled");

    // Fail closed when Docker is unavailable: the agent is never invoked.
    const { retryBuild } = await import("@/lib/projects/service");
    const retry = await retryBuild(db, user.id, buildId);
    if (!retry.ok) throw new Error(retry.message);
    let invoked = false;
    const c2 = await claimExecution(db, "w", config());
    const outcome = await runExecution({ db, owner: "w", config: config(), docker: async () => false, agentFor: () => ({ name: "fixture", model: null, run: async () => { invoked = true; throw new Error("must not run"); } }), knownSecrets: [] }, c2!.id);
    expect(outcome).toBe("failed");
    expect(invoked).toBe(false);
    expect((await db.projectExecution.findUniqueOrThrow({ where: { id: c2!.id } })).error).toMatch(/never on the host/);
    // Failures outside the repair loop are reported on Telegram too.
    const failed = await db.notificationOutbox.findFirstOrThrow({ where: { userId: user.id, type: "project_manual_review_required" } });
    expect((failed.payload as { text: string }).text).toMatch(/Build failed: Docker is not available/);
  }, 120_000);
});

it("the independent review is stored beside the gate and can only lower confidence", async () => {
  const { runIndependentReview } = await import("@/lib/projects/review");
  const { user, job } = await seed();
  const { buildId } = await planned(user.id, job.id);
  await approve(user.id, buildId);
  const bp = await db.projectBlueprint.findFirstOrThrow({ where: { buildId, status: "approved" } });
  const exec = await db.projectExecution.create({ data: { buildId, blueprintId: bp.id, userId: user.id, agentProvider: "fixture", status: "succeeded", workspacePath: root, verifiedCommit: "a".repeat(40) } });
  await db.projectQualityReview.create({ data: { executionId: exec.id, outcome: "passed", checks: { verifiedMilestones: ["m1-proxy"] }, trace: [], findings: { reasons: [], warnings: [] } } });
  const prompts: string[] = [];
  const fakeRun = async (call: { prompt: string; tools: string[] }) => {
    prompts.push(call.prompt);
    expect(call.tools).toEqual(["Read", "Glob", "Grep"]); // read-only
    return { ok: true, result: "", costUsd: 0.12, inputTokens: 10, outputTokens: 5, turns: 2, denials: [], error: null, timedOut: false, aborted: false, model: "sonnet",
      structured: { criteria: [{ milestone: "m1-proxy", criterion: "x", status: "not_met", evidence: "no test for 504" }], weakTests: ["proxy test only checks status"], architectureIssues: [], securityConcerns: [], limitations: [], summary: "One criterion unmet." } };
  };
  const r = await runIndependentReview(db, exec.id, config(), { run: fakeRun as never });
  expect(r).toMatchObject({ ok: true });
  const rows = await db.projectQualityReview.findMany({ where: { executionId: exec.id }, orderBy: { createdAt: "asc" } });
  expect(rows.map((x) => [x.reviewProvider, x.outcome])).toEqual([[null, "passed"], ["claude-code", "awaiting_human_review"]]);
  expect(rows[1].findings).toMatchObject({ deterministicOutcome: "passed", independent: { weakTests: ["proxy test only checks status"] } });
  expect(await db.projectAiUsage.count({ where: { buildId, purpose: "independent-review" } })).toBe(1);
});

it("the fixture agent refuses production databases", async () => {
  const r = await fixtureCodingAgent({}, "postgresql://u:p@db.supabase.com:5432/postgres").run({ workspace: tmpdir(), prompt: "", timeoutMs: 1, budgetUsd: 0, milestone: "m1", attempt: 1 });
  expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/only runs against test databases/) });
});
