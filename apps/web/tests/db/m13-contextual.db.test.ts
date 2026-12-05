/**
 * M13 against a real PostgreSQL test database (fake models, real Chromium):
 *  A  contextual ATS: one interpretation call per job/evidence, cached, relationships-only
 *     refresh when the evidence changes, isolated per user, fallback on failure
 *  D  per-application format, template switching without content mutation or AI calls,
 *     approval snapshots reproduced by export, no silent compact fallback, explicit override
 *  E  batched pre-apply check: material regressions need explicit confirmation
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import { ensureSkillCatalog } from "@/lib/skills/catalog";
import { saveUserSkill } from "@/lib/skills/service";
import { importMasterResume, parseMasterMarkdown } from "@/lib/studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "@/lib/studio/providers";
import { approveVersion, enqueueTask, saveApplicationFormat, saveTemplatePreference, startWorkspace } from "@/lib/studio/service";
import { processNextStudioTask } from "@/lib/studio/worker";
import { loadWorkspace } from "@/lib/studio/load";
import { defaultFormat } from "@/lib/studio/format";
import { HIRING_CATEGORIES } from "@/lib/intelligence/config";
import { applyResumeRecommendationsAction } from "@/lib/intelligence/service";
import { createTestPrisma, truncateAll } from "./helpers";

process.env.PROREZ_STUDIO_SKIP_PROVIDER_CHECK = "1";
delete process.env.PROREZ_INTEL_CONTEXTUAL_ATS;
const db = createTestPrisma();
let storeDir = "";
beforeAll(async () => { storeDir = await mkdtemp(path.join(tmpdir(), "prorez-m13-store-")); });
afterAll(async () => { await db.$disconnect(); await rm(storeDir, { recursive: true, force: true }); });
beforeEach(() => truncateAll(db));
const log = () => undefined;

interface Fake { calls: string[]; prompts: string[]; failContext?: boolean }
function fakeModel(f: Fake): StudioProvider {
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 100, outputTokens: 50, costUsd: 0, costNote: "fake" };
      const a = (start: string) => new RegExp(`(A\\d+): ${start}`).exec(req.prompt)?.[1] ?? "A0";
      let out: unknown;
      if (req.system.startsWith("You interpret a job posting")) {
        f.calls.push(req.prompt.includes("<known_requirements>") ? "ats-relationships" : "ats-context");
        f.prompts.push(req.prompt);
        if (f.failContext) return { ok: false, error: "provider outage", usage };
        const req0 = (o: object) => ({ terms: [], alternatives: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, ...o });
        out = { roleSummary: "Data engineering intern", requirements: [
          req0({ id: "R1", text: "Experience with Python and PostgreSQL is required", importance: "mandatory", kind: "technology", terms: ["Python", "PostgreSQL"], matches: [{ evidence: a("Cut report"), level: "direct", explanation: "Python ETL", confidence: 0.9 }, { evidence: a("Built dashboards"), level: "direct", explanation: "PostgreSQL", confidence: 0.9 }] }),
          req0({ id: "R2", text: "Preferred: Kubernetes", importance: "preferred", kind: "technology", terms: ["Kubernetes"], gap: "No Kubernetes evidence" }),
          req0({ id: "R3", text: "Experience with Zorblax", importance: "preferred", kind: "technology", terms: ["Zorblax"], known: false, uncertainty: "invented" }),
        ] };
      } else if (req.system.startsWith("You are reviewing a résumé")) {
        f.calls.push("review");
        const loc = (start: string) => new RegExp(`\\[(X\\d+\\.\\d+)\\] ${start}`).exec(req.prompt)?.[1] ?? "X0.0";
        out = {
          categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: 3, rationale: "adequate", locators: [] }])),
          assessment: "ok", strengths: [], weaknesses: [], underrepresented: [], uncertainty: "Fake.",
          recommendations: [
            { title: "Name the dashboard users", issueType: "weak_bullet", priority: "medium", explanation: "Say who used it.", improves: ["impact"], action: null, tradeoffs: null, confirmations: [],
              operations: [{ op: "replace_bullet", target: loc("Built dashboards"), targets: [], text: "Built PostgreSQL-backed dashboards used by 3 teams", sources: [a("Built dashboards")], bullets: [], skills: [] }] },
            { title: "Cut the ETL bullet", issueType: "space_efficiency", priority: "low", explanation: "Make room.", improves: ["information_density"], action: null, tradeoffs: null, confirmations: [],
              operations: [{ op: "remove_bullet", target: loc("Cut report"), targets: [], text: null, sources: [], bullets: [], skills: [] }] },
          ],
        };
      } else {
        f.calls.push("other");
        out = {};
      }
      const parsed = req.schema.safeParse(out);
      return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: `schema: ${parsed.error.message.slice(0, 300)}`, usage };
    },
  };
}

const MD = (extra = "") => `# Sam Rivera\n\n+1 403 555 0100 | [sam@example.com](mailto:sam@example.com) | Calgary, AB\n\n## Education\n\n### Example University — Calgary, AB\n*BSc Software Engineering* | Sep. 2022 – May 2027 (expected)\n\n## Experience\n\n### Software Developer Intern — Northwind Energy\n*Python, PostgreSQL* | Calgary, AB | May 2025 – Aug. 2025\n\n- Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs\n- Built dashboards on PostgreSQL data used by 3 teams\n${extra}`;

async function seed() {
  const user = await db.appUser.create({ data: { authSubject: randomUUID(), role: "owner", email: `${randomUUID()}@t.test` } });
  await ensureSkillCatalog(db);
  for (const skillId of ["python", "postgresql"]) {
    const r = await saveUserSkill(db, user.id, { skillId, selfProficiency: "4", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    if (!r.ok) throw new Error(r.message);
  }
  await importMasterResume(db, user.id, parseMasterMarkdown(MD()));
  const job = await db.jobPosting.create({ data: {
    id: `job-${randomUUID()}`, dedupeKey: `t|${randomUUID()}`, company: "Acme Analytics", title: "Data Engineering Intern", jobType: "internship",
    firstDiscoveredAt: new Date(), primarySourceId: "src-company-site", postingUrl: "https://jobs.example.com/acme/123",
    description: ["Requirements:", "Experience with Python and PostgreSQL is required.", "Preferred: Kubernetes.", "Experience with Zorblax is a plus."].join("\n"),
  } });
  const ws = await startWorkspace(db, user.id, job.id, 1, { seedStarterDraft: true });
  if (!ws.ok) throw new Error(ws.message);
  const v1 = await db.resumeArtifact.findFirstOrThrow({ where: { applicationId: ws.value.applicationId } });
  return { user, job, applicationId: ws.value.applicationId, v1 };
}
const drain = async (f: Fake) => { while (await processNextStudioTask(db, "test-worker", log, { pollCancelMs: 50, provider: () => fakeModel(f), store: createLocalStore(storeDir) })) { /* drain */ } };
async function review(userId: string, applicationId: string, artifactId: string, f: Fake) {
  const t = await enqueueTask(db, userId, { applicationId, task: "alignment", provider: "codex", payload: { kind: "intel_review", artifactId, mode: "professional" }, dedupeKey: `intel_review:${artifactId}:professional` });
  if (!t.ok) throw new Error(t.message);
  await drain(f);
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}
async function exportRun(userId: string, applicationId: string, artifactId: string, f: Fake, extra: Record<string, unknown> = {}) {
  const t = await enqueueTask(db, userId, { applicationId, task: "export", payload: { artifactKind: "resume", artifactId, ...extra }, dedupeKey: `export:${artifactId}:${JSON.stringify(extra)}` });
  if (!t.ok) throw new Error(t.message);
  await drain(f);
  return db.workflowRun.findUniqueOrThrow({ where: { id: t.value.id } });
}

describe("M13A contextual ATS", () => {
  it("interprets once per job and evidence, caches, refreshes only relationships when evidence changes, and scores with the contextual rubric", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], prompts: [] };
    const first = await review(user.id, applicationId, v1.id, f);
    expect(first.status, first.errorMessage ?? "").toBe("succeeded");
    expect(f.calls).toEqual(["ats-context", "review"]);
    const ws = (await loadWorkspace(db, user.id, job.id))!;
    const ats = ws.resume!.intel.review!.ats as { rubric: { id: string }; contextual?: { unknownTechnologies: string[] }; mandatory: { status: string }[] };
    expect(ats.rubric.id).toBe("ats-context-v1");
    expect(ats.contextual?.unknownTechnologies).toContain("Zorblax");
    expect(ats.mandatory[0].status).toBe("satisfied");

    // Re-running the same review: everything cached (no model call at all).
    f.calls = [];
    await review(user.id, applicationId, v1.id, f);
    expect(f.calls).toEqual([]);

    // Evidence changes (a new master skill): the interpretation is reused, relationships refreshed (one smaller call).
    const r = await saveUserSkill(db, user.id, { skillId: "react", selfProficiency: "3", evidenceProficiency: "", years: "", firstUsed: "", lastUsed: "", verification: "user_confirmed", interest: 2, learningGoal: false, notes: "", version: 0 });
    expect(r.ok).toBe(true);
    f.calls = [];
    await review(user.id, applicationId, v1.id, f);
    expect(f.calls).toEqual(["ats-relationships", "review"]);
    expect(f.prompts.at(-1)).toContain('"id":"R1"');
  });

  it("never serves one user's interpretation to another, and falls back to ats-compat-v1 when the call fails", async () => {
    const a = await seed(), b = await seed();
    const f: Fake = { calls: [], prompts: [] };
    await review(a.user.id, a.applicationId, a.v1.id, f);
    f.calls = [];
    // Same posting text and evidence shape, different owner: a fresh interpretation (not a cache hit across users).
    await db.jobPosting.update({ where: { id: b.job.id }, data: { description: a.job.description } });
    await review(b.user.id, b.applicationId, b.v1.id, f);
    expect(f.calls[0]).toBe("ats-context");
    const rows = await db.documentCheck.findMany({ where: { provider: { startsWith: "intel:ats-context:" } }, select: { userId: true } });
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([a.user.id, b.user.id]));

    const c = await seed();
    const failing: Fake = { calls: [], prompts: [], failContext: true };
    const run = await review(c.user.id, c.applicationId, c.v1.id, failing);
    expect(run.status).toBe("succeeded");
    const check = await db.documentCheck.findFirstOrThrow({ where: { userId: c.user.id, provider: { startsWith: "intel:review:" } } });
    expect((check.result as { atsNote?: string; ats: { rubric: { id: string } } }).ats.rubric.id).toBe("ats-compat-v1");
    expect((check.result as { atsNote?: string }).atsNote).toContain("failed");
  });
});

describe("M13D formats, approval snapshots and export", () => {
  it("per-application template + density: no content change, no AI call, layout-dependent review goes stale", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], prompts: [] };
    await review(user.id, applicationId, v1.id, f);
    const before = await db.resumeArtifact.findMany({ where: { applicationId }, select: { id: true, contentHash: true } });
    f.calls = [];
    await saveApplicationFormat(db, user.id, applicationId, { ...defaultFormat("modern"), density: "compact" });
    const ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(f.calls).toEqual([]);
    expect(await db.resumeArtifact.findMany({ where: { applicationId }, select: { id: true, contentHash: true } })).toEqual(before);
    expect(ws.format!.application).toMatchObject({ template: "modern", density: "compact" });
    expect(ws.resume!.intel.state).toBe("stale");
    expect(ws.resume!.intel.stale?.reason).toContain("format changed");
    // The global default is untouched by an application choice.
    const prefs = (await db.masterResume.findUniqueOrThrow({ where: { userId: user.id } })).letterPreferences as { template?: string };
    expect(prefs.template ?? "jakes").toBe("jakes");
  });

  it("approval snapshots the format; export reproduces it, records it, and only uses another format when asked", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], prompts: [] };
    await saveApplicationFormat(db, user.id, applicationId, { ...defaultFormat("classic"), density: "compact" });
    const ok = await approveVersion(db, user.id, { kind: "resume", id: v1.id, acknowledged: [] });
    expect(ok.ok, ok.ok ? "" : ok.message).toBe(true);
    const approved = await db.resumeArtifact.findUniqueOrThrow({ where: { id: v1.id } });
    expect((approved.approval as { format: { template: string; density: string } }).format).toMatchObject({ template: "classic", density: "compact" });

    // The owner switches this application to Jake's after approving: the approved version keeps Classic/compact.
    await saveApplicationFormat(db, user.id, applicationId, defaultFormat("jakes"));
    const run = await exportRun(user.id, applicationId, v1.id, f);
    expect(run.status, run.errorMessage ?? "").toBe("succeeded");
    const files = await db.careerDocumentVersion.findMany({ where: { structuredContent: { path: ["artifactId"], equals: v1.id } }, select: { structuredContent: true } });
    expect(files.map((x) => (x.structuredContent as { formatKey: string }).formatKey)).toEqual(["classic|dense", "classic|dense"]);
    expect((run.result as { overridden: boolean }).overridden).toBe(false);

    // Explicit override: exported with the current format and recorded as such.
    const over = await exportRun(user.id, applicationId, v1.id, f, { useCurrentFormat: true });
    expect(over.status, over.errorMessage ?? "").toBe("succeeded");
    expect(over.result).toMatchObject({ formatKey: "jakes", overridden: true });
    const ws = (await loadWorkspace(db, user.id, job.id))!;
    expect(ws.format!.resume).toMatchObject({ template: "classic", density: "compact" });
    expect(f.calls).toEqual([]);
  });

  it("pre-M13 approvals (no snapshot) keep the legacy single-line technologies layout", async () => {
    const { user, applicationId, v1 } = await seed();
    await db.resumeArtifact.update({ where: { id: v1.id }, data: { approvedAt: new Date(), approval: { confirmed: [], warnings: 0, evidenceHash: "x", approvedAt: new Date().toISOString() } } });
    const run = await exportRun(user.id, applicationId, v1.id, { calls: [], prompts: [] });
    expect(run.status, run.errorMessage ?? "").toBe("succeeded");
    expect((run.result as { formatKey: string }).formatKey).toBe("jakes|tech=fit");
  });

  it("the global default applies to new applications only", async () => {
    const { user, job, applicationId } = await seed();
    await saveTemplatePreference(db, user.id, "minimal");
    expect((await loadWorkspace(db, user.id, job.id))!.format!.application.template).toBe("minimal");
    await saveApplicationFormat(db, user.id, applicationId, defaultFormat("compact"));
    expect((await loadWorkspace(db, user.id, job.id))!.format!.application.template).toBe("compact");
  });
});

describe("M13E pre-apply validation", () => {
  it("a selection that removes a measured result needs explicit confirmation; then applies once", async () => {
    const { user, job, applicationId, v1 } = await seed();
    const f: Fake = { calls: [], prompts: [] };
    await review(user.id, applicationId, v1.id, f);
    const intel = (await loadWorkspace(db, user.id, job.id))!.resume!.intel;
    const cut = intel.review!.recommendations.find((r) => r.title === "Cut the ETL bullet")!;
    const safe = intel.review!.recommendations.find((r) => r.title === "Name the dashboard users")!;
    expect(intel.review!.impacts?.[cut.id]?.regressions.some((r) => r.severity === "material")).toBe(true);

    const refused = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [cut.id] });
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.message).toContain("Predicted regressions");
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(1);

    const confirmed = await applyResumeRecommendationsAction(db, user.id, { checkId: intel.checkId!, recommendationIds: [cut.id], acceptRegressions: true });
    expect(confirmed.ok, confirmed.ok ? "" : confirmed.message).toBe(true);
    expect(await db.resumeArtifact.count({ where: { applicationId } })).toBe(2);

    // A harmless rewrite on its own needs no confirmation.
    const { user: u2, job: j2, applicationId: a2, v1: w1 } = await seed();
    await review(u2.id, a2, w1.id, f);
    const i2 = (await loadWorkspace(db, u2.id, j2.id))!.resume!.intel;
    const s2 = i2.review!.recommendations.find((r) => r.title === safe.title)!;
    const applied = await applyResumeRecommendationsAction(db, u2.id, { checkId: i2.checkId!, recommendationIds: [s2.id] });
    expect(applied.ok, applied.ok ? "" : applied.message).toBe(true);
  });
});
