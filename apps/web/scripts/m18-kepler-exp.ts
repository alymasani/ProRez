/**
 * Controlled Live M18 Experiment Runner (Kepler Communications — Systems Engineering Intern).
 * Read-only against production DB (loads Kepler job, cached ats-context-v2.1, Kepler V1, and owner Evidence).
 * Runs M18 Direct V2.1 + Pre-Gen ATS Guidance + Fact-Guarded Reserves + Compact Projects via Codex gpt-6.2-sol (medium),
 * renders real PDF via Playwright Chromium, computes qualification-v3, evidenceUtilization, atsReadinessPolicy,
 * compareResumeEvidence(V1, M18), and runs a blinded cross-family Claude Code (sonnet) comparison.
 *
 * Artifacts saved to gitignored `apps/web/docs/m16/m16j/private/m18/` (zero PII committed).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getPrisma } from "../lib/db/client";
const db = getPrisma();
import { loadEvidence } from "../lib/studio/master";
import { defaultMakeProvider } from "../lib/intelligence/pipeline";
import { directSwitches, runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { qualificationCoverage, evidenceUtilization } from "../lib/intelligence/coverage";
import { atsReadinessPolicy } from "../lib/intelligence/scoring";
import { compareResumeEvidence } from "../lib/intelligence/evidence-ledger";
import { createChromiumRenderer, inlineFonts } from "../lib/studio/pdf";
import { blocksText, blocksToHtml, resumeBlocks } from "../lib/studio/render";
import { defaultFormat } from "../lib/studio/format";
import { contentHash, resumeContentSchema } from "../lib/studio/content";
import type { AtsContext } from "../lib/intelligence/ats-context";
import type { JobContext } from "../lib/studio/proposals";

const OUT_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/m18/kepler-exp");
mkdirSync(OUT_DIR, { recursive: true });

async function main() {
  // 1. Read-only fetch of Kepler application, job, V1 artifact, cached ats-context-v2.1, and structured Evidence.
  const app = await db.application.findFirst({
    where: { job: { company: { contains: "Kepler", mode: "insensitive" } } },
    include: { job: { include: { locations: true, descriptionSnapshots: { orderBy: { capturedAt: "desc" }, take: 1 } } } },
  });
  if (!app) throw new Error("Kepler application not found");
  const userId = app.userId;
  if (!userId) throw new Error("Kepler application has no userId");
  const v1Row = await db.resumeArtifact.findFirst({ where: { applicationId: app.id, version: "1" } });
  if (!v1Row) throw new Error("Kepler V1 not found");
  const v1 = resumeContentSchema.parse(v1Row.content);

  const atsRows = await db.documentCheck.findMany({
    where: { applicationId: app.id, provider: { startsWith: "intel:ats-context:" } },
    orderBy: { createdAt: "desc" },
  });
  const atsRow = atsRows.find((r) => {
    const res = r.result as { version?: string; context?: { version?: string } } | null;
    return (res?.version ?? res?.context?.version) === "ats-context-v2.1";
  }) ?? atsRows[0];
  const cachedAts = (atsRow?.result as { context?: AtsContext } | null)?.context ?? (atsRow?.result as AtsContext | null);

  const evidence = await loadEvidence(db, userId);
  const snap = app.job.descriptionSnapshots[0];
  const job: JobContext = {
    id: app.job.id,
    postingUrl: "",
    hash: snap?.contentHash ?? contentHash({ title: app.job.title, company: app.job.company, desc: app.job.description }),
    title: app.job.title,
    company: app.job.company,
    locations: app.job.locations.map((l) => [l.city, l.province].filter(Boolean).join(", ")).join("; ") || "Toronto, ON",
    description: snap?.content ?? app.job.description ?? "",
    qualifications: [],
    responsibilities: [],
  };

  console.log(`Loaded Kepler job (${job.title}), evidence hash=${evidence.hash.slice(0, 12)}, cachedAts=${cachedAts ? "HIT" : "MISS"}`);

  // 2. Score V1 baseline under qualification-v3 + evidenceUtilization
  const v1Qual = cachedAts ? qualificationCoverage({ content: v1, documentHash: contentHash(v1), job, evidence, file: null }, cachedAts) : null;
  const v1Util = v1Qual?.coverage ? evidenceUtilization(v1Qual.coverage, { pageConstrained: true }) : null;

  // 3. Run M18 stabilized pipeline (Direct V2.1 + Pre-Gen ATS Guidance + Reserves + Compact Projects) via Codex gpt-6.2-sol medium
  const fmt = { ...defaultFormat("jakes"), compactProjects: true };
  const renderer = () => createChromiumRenderer();
  const choice = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "medium" as const, label: "Codex gpt-6.2-sol (medium)" };
  const t0 = Date.now();
  const makeProvider = defaultMakeProvider();
  const res = await runFreshGeneration({
    evidence,
    job,
    mode: "professional",
    choice,
    makeProvider,
    template: fmt,
    pageLimit: 1,
    renderer,
    fill: { id: "m18-exp", min: 0.88, max: 0.97, maxCorrectivePasses: 0 },
    atsContext: cachedAts,
    direct: directSwitches("v2", { atsGuidance: true }),
  });
  const genDurationMs = Date.now() - t0;
  if (!res.ok) throw new Error(`M18 generation failed: ${res.error}`);

  // 4. Score M18 under qualification-v3, evidenceUtilization, atsReadinessPolicy, compareResumeEvidence
  const m18Qual = cachedAts ? qualificationCoverage({ content: res.content, documentHash: contentHash(res.content), job, evidence, file: null }, cachedAts) : null;
  const m18Util = m18Qual?.coverage ? evidenceUtilization(m18Qual.coverage, { pageConstrained: true }) : null;
  const m18Policy = atsReadinessPolicy({
    machineReadable: res.extractionChecks.every((c) => c.status !== "fail"),
    eligibilityBlocked: false,
    requiredCoveragePct: m18Qual?.report.qualification.status === "assessed" ? m18Qual.report.qualification.score : null,
    preferredCoveragePct: null,
    supportedTerminologyPct: null,
    evidenceUtilizationRatio: m18Util?.utilizationRatio ?? null,
    hiringScore: null,
  });
  const ledger = compareResumeEvidence(v1, res.content);

  // 5. Render actual PDF for M18 (and V1 for side-by-side)
  const r = await createChromiumRenderer();
  try {
    const fonts = await inlineFonts("jakes");
    const m18Html = blocksToHtml(resumeBlocks(res.content, { technologies: fmt.technologies, compactSingleBulletProjects: true }), { title: "M18 Resume", kind: "resume", format: fmt, fonts });
    const m18Pdf = await r.render(m18Html);
    writeFileSync(path.join(OUT_DIR, "kepler-m18.pdf"), m18Pdf);
    const v1Html = blocksToHtml(resumeBlocks(v1), { title: "V1 Resume", kind: "resume", template: "jakes", fonts });
    const v1Pdf = await r.render(v1Html);
    writeFileSync(path.join(OUT_DIR, "kepler-v1.pdf"), v1Pdf);
  } finally {
    await r.close();
  }

  // 6. Blinded Cross-Family Evaluation via Claude Code (sonnet) — Document A = V1, Document B = M18 (blinded!)
  const claude = makeProvider({ provider: "claude-code", model: "sonnet", effort: "medium", label: "Claude Sonnet" });
  const judgeSchema = z.object({
    winner: z.enum(["A", "B", "tie"]),
    scoreA: z.number().min(0).max(100),
    scoreB: z.number().min(0).max(100),
    atsReadinessA: z.number().min(0).max(100),
    atsReadinessB: z.number().min(0).max(100),
    rationale: z.string().max(1000),
    strengthsB: z.array(z.string().max(200)).max(5),
    deficienciesB: z.array(z.string().max(200)).max(5),
  });
  const judgePrompt = `Compare two anonymized one-page résumés (Document A and Document B) for the role "${job.title}" at "${job.company}".
Evaluate both hiring-manager technical appeal AND ATS readiness/terminology alignment. Never reward fabricated claims.

<job_description>
${job.description.slice(0, 6000)}
</job_description>

<document_A>
${blocksText(resumeBlocks(v1))}
</document_A>

<document_B>
${blocksText(resumeBlocks(res.content, { compactSingleBulletProjects: true }))}
</document_B>

Return strict JSON matching the schema.`;
  const judge = await claude.generate({
    system: "You are an independent senior spacecraft systems engineering hiring manager conducting a blinded pairwise résumé evaluation.",
    prompt: judgePrompt,
    schema: judgeSchema,
  });

  const summary = {
    job: { company: job.company, title: job.title },
    v1: {
      pages: 1,
      hasSummary: Boolean(v1.summary.text.trim()),
      entries: v1.entries.map((e) => ({ section: e.section, title: e.title, bullets: e.bullets.length })),
      qualScore: v1Qual?.report.qualification.status === "assessed" ? v1Qual.report.qualification.score : null,
      recordCoverage: v1Util?.supportedRecordCoverage ?? null,
      utilizationRatio: v1Util?.utilizationRatio ?? null,
      omittedSupported: v1Util?.omittedSupportedUnits.length ?? null,
    },
    m18: {
      durationMs: genDurationMs,
      usage: res.usage,
      pages: res.pages,
      blockingGuardIssues: res.blockingIssues.length,
      correction: res.correction,
      hasSummary: Boolean(res.content.summary.text.trim()),
      entries: res.content.entries.map((e) => ({ section: e.section, title: e.title, bullets: e.bullets.length })),
      qualScore: m18Qual?.report.qualification.status === "assessed" ? m18Qual.report.qualification.score : null,
      recordCoverage: m18Util?.supportedRecordCoverage ?? null,
      utilizationRatio: m18Util?.utilizationRatio ?? null,
      omittedSupported: m18Util?.omittedSupportedUnits.length ?? null,
      readinessPolicy: m18Policy,
    },
    evidencePreservation: {
      materialLoss: ledger.materialLoss,
      addedSources: ledger.addedSources.length,
      removedSources: ledger.removedSources.length,
      mergedSources: ledger.mergedSources.length,
      highValueLosses: ledger.highValueLosses.length,
      summary: ledger.summary,
    },
    crossFamilyJudge: judge.ok ? { value: judge.value, usage: judge.usage } : { error: judge.error },
  };
  writeFileSync(path.join(OUT_DIR, "summary.json"), JSON.stringify(summary, null, 2));
  console.log("M18_LIVE_SUMMARY:", JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
