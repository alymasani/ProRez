/**
 * Résumé quality gate: offline benchmark over previously generated, already reviewed résumés. Read-only, 0 model calls.
 *
 * For each résumé's newest v3 review it re-scores the page with the stored job interpretation (deterministic), assesses it
 * against the thresholds (resume-quality-v2: ATS = deterministic ats-compat-v1; qualification match and utilization
 * reported separately) and runs the deterministic correction planner. It measures what the planner can reach with
 * verified evidence; the hiring-manager side of the acceptance gate needs a live review and is NOT measured here.
 *
 * With --proposals <manifest>, it also simulates the owner approving the non-teammate evidence proposals (in memory only,
 * never written) and reports the record ceiling that the deterministic backstop alone would reach. The stored
 * interpretation does not know the new evidence, so this is a lower bound until the job is re-interpreted.
 *
 *   npx tsx --env-file=<env> scripts/resume/quality-gate-benchmark.ts [--limit 40] [--proposals docs/m22/private/evidence-proposals.json] [--out ../../benchmarks/resume-quality/results/<date>.json]
 *
 * With --skills <id,id>, it simulates the owner claiming those canonical skills (skills list only, in memory) and reports
 * the record ceiling that would result (e.g. coursework proposals before approval).
 *
 * The console shows aggregates only. The optional --out file holds per-résumé rows (titles, gaps): keep it under
 * benchmarks/*\/results (git-ignored).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { atsReportV3, type AtsContext, type ContextualReportV2 } from "../../lib/intelligence/ats-context";
import { providerTag } from "../../lib/intelligence/cache";
import { INTEL_SCHEMA_VERSION, QUALIFICATION_RUBRIC_V3 } from "../../lib/intelligence/config";
import { qualificationCoverage } from "../../lib/intelligence/coverage";
import { assessQuality, DEFAULT_THRESHOLDS, planCorrections, planHelps, reviewView, structuredAts, type ChangeKind } from "../../lib/intelligence/resume-quality";
import { manifestSchema } from "../../lib/profile/evidence-proposals";
import type { Evidence } from "../../lib/studio/master";
import { conceptName } from "../../lib/ats/taxonomy";
import { contentHash, resumeContentSchema } from "../../lib/studio/content";
import { applicationFormat, type FormatPreferences } from "../../lib/studio/format";
import { CLAIMED_SKILL_STATES, loadEvidence } from "../../lib/studio/master";
import { loadJobContext } from "../../lib/studio/service";

const family = (title: string) =>
  /machine learning|\bml\b|\bai\b|deep learning|computer vision/i.test(title) ? "machine_learning"
    : /embedded|firmware|robot|hardware|fpga|controls?/i.test(title) ? "embedded"
      : /data (?:science|scientist|analyst|engineer)|analytics/i.test(title) ? "data"
        : /software|developer|engineer|full[- ]?stack|backend|frontend|web/i.test(title) ? "software"
          : "other";
const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
const share = (xs: boolean[]) => (xs.length ? Math.round((100 * xs.filter(Boolean).length) / xs.length) : null);

async function main() {
  const args = process.argv.slice(2);
  const limit = Math.min(200, Number(args[args.indexOf("--limit") + 1]) || 40);
  const outIdx = args.indexOf("--out");
  const propIdx = args.indexOf("--proposals");
  const manifest = propIdx >= 0 ? manifestSchema.parse(JSON.parse(readFileSync(args[propIdx + 1], "utf8"))) : null;
  /** The record as if the owner approved every non-teammate proposal with an entry (in memory; never written). */
  const withProposals = (e: Evidence): Evidence => {
    if (!manifest) return e;
    const add = manifest.proposals.filter((p) => p.attribution !== "teammate_authored" && p.experienceId);
    return { ...e, hash: `${e.hash}+proposals`, experiences: e.experiences.map((x) => ({ ...x, accomplishments: [...x.accomplishments, ...add.filter((p) => p.experienceId === x.id).map((p, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(4, "0")}${Buffer.from(p.key).toString("hex").slice(0, 8)}`, text: p.title, verification: "verified" as const, note: "", archived: false, position: 100 + i }))] })) };
  };
  const skillIdx = args.indexOf("--skills");
  const extraSkills = skillIdx >= 0 ? (args[skillIdx + 1] ?? "").split(",").filter(Boolean) : [];
  const withSkills = (e: Evidence): Evidence => ({ ...e, hash: `${e.hash}+skills`, skills: [...e.skills, ...extraSkills.filter((id) => !e.skills.some((s) => s.skillId === id && CLAIMED_SKILL_STATES.includes(s.verification))).map((id) => ({ skillId: id, name: conceptName(id), category: "Coursework", verification: "user_confirmed" }))] });
  const db = getPrisma();
  const checks = await db.documentCheck.findMany({
    where: { kind: "alignment", artifactKind: "resume", provider: { startsWith: "intel:review:" }, schemaVersion: INTEL_SCHEMA_VERSION },
    orderBy: { createdAt: "desc" }, take: limit * 4, select: { artifactId: true, userId: true, applicationId: true, result: true, createdAt: true },
  });
  const seen = new Set<string>();
  const rows: Record<string, unknown>[] = [];
  const evidenceCache = new Map<string, Awaited<ReturnType<typeof loadEvidence>>>();
  for (const c of checks) {
    if (rows.length >= limit || seen.has(c.artifactId)) continue;
    const r = c.result as { engine?: string; atsContextKey?: string | null; hiring?: { score?: number | null }; qualification?: { score?: number | null } };
    if (r.engine !== "v3" || !r.atsContextKey || !c.userId || !c.applicationId) continue;
    seen.add(c.artifactId);
    const art = await db.resumeArtifact.findUnique({ where: { id: c.artifactId }, select: { content: true, jobId: true, source: true, baseTemplate: true } });
    const parsed = art?.content ? resumeContentSchema.safeParse(art.content) : null;
    if (!art?.jobId || !parsed?.success) continue;
    const ctxRow = await db.documentCheck.findFirst({ where: { userId: c.userId, provider: providerTag("ats-context", r.atsContextKey) }, select: { result: true } });
    const context = ctxRow?.result as unknown as AtsContext | undefined;
    const job = await loadJobContext(db, art.jobId);
    if (!context || !job) continue;
    let evidence = evidenceCache.get(c.userId);
    if (!evidence) { evidence = await loadEvidence(db, c.userId); evidenceCache.set(c.userId, evidence); }
    const content = parsed.data;
    const layout = applicationFormat(evidence.letterPreferences as FormatPreferences, c.applicationId);
    const atsInput = { content, documentHash: contentHash(content), job, evidence, file: null };
    const report = atsReportV3(atsInput, context) as ContextualReportV2;
    const v3 = atsReportV3(atsInput, context, QUALIFICATION_RUBRIC_V3) as ContextualReportV2;
    const stored = (c.result as { deterministicAts?: { score: number | null } }).deterministicAts?.score;
    const detAts = typeof stored === "number" ? stored : structuredAts(content, evidence, job);
    const view = reviewView({ ats: report, qualification: report.qualification, hiring: { score: r.hiring?.score ?? null }, deterministicAts: { score: detAts } });
    if (!view) continue;
    const t0 = performance.now();
    const plan = await planCorrections({ content, evidence, job, context, layout, recommendations: [], thresholds: DEFAULT_THRESHOLDS });
    const ms = performance.now() - t0;
    const q = view.qualification.score ?? 0;
    const gain = plan ? plan.predicted.after - plan.predicted.before : 0;
    const a = assessQuality(view, DEFAULT_THRESHOLDS, { estimatedAchievable: q + Math.max(0, Math.round(gain)), improvable: planHelps(plan, DEFAULT_THRESHOLDS) });
    // What the gate would attempt: a gated threshold unmet and a plan that helps (≤ 2 HM calls each).
    const wouldOptimize = a.status !== "target_achieved" && planHelps(plan, DEFAULT_THRESHOLDS) && !a.mandatoryMissing.some((m) => m.reason === "confirmed_unmet");
    const ceilingAfterProposals = manifest ? qualificationCoverage({ ...atsInput, evidence: withProposals(evidence) }, context).coverage?.record ?? null : null;
    const ceilingAfterSkills = extraSkills.length ? qualificationCoverage({ ...atsInput, evidence: withSkills(evidence) }, context).coverage?.record ?? null : null;
    rows.push({
      artifactId: c.artifactId, family: family(job.title), title: job.title, company: job.company, source: art.source, reviewedAt: c.createdAt,
      storedQualification: r.qualification?.score ?? null, hm: r.hiring?.score ?? null, ats: detAts, atsBasis: typeof stored === "number" ? "review" : "structured",
      qualificationV3: v3.qualification.score ?? null, qualification: q, recordCeiling: a.recordCeiling, recordCeilingV3: v3.qualification.coverage?.record ?? null,
      ceilingAfterProposals, ceilingAfterSkills, utilization: a.utilization, omittedMandatory: a.omittedMandatory.length, omissions: a.omissions.length,
      predictedAfter: plan ? Math.round(q + gain) : q, gain: Math.round(gain * 10) / 10,
      omittedMandatoryAfter: plan ? plan.omittedMandatory.after : a.omittedMandatory.length, wouldOptimize,
      status: a.status, evidenceLimited: a.evidenceLimited, framework: a.framework.score, changes: plan?.changes.map((x) => x.kind) ?? [], plannerMs: Math.round(ms),
      compositionGaps: a.compositionGaps.length, candidateGaps: a.candidateGaps.length, mandatoryMissing: a.mandatoryMissing.length,
      pagesEstimate: plan?.pagesEstimate ?? null, pageLimit: content.pageLimit,
    });
  }
  const by = (f?: string) => rows.filter((x) => !f || x.family === f);
  const agg = (xs: Record<string, unknown>[]) => ({
    n: xs.length,
    atsMean: mean(xs.map((x) => x.ats as number).filter((v) => typeof v === "number")), atsAtLeast75: share(xs.map((x) => (x.ats as number) >= 75)), atsAtLeast80: share(xs.map((x) => (x.ats as number) >= 80)),
    qualificationV3Mean: mean(xs.map((x) => x.qualificationV3 as number).filter((v) => typeof v === "number")),
    qualificationMean: mean(xs.map((x) => x.qualification as number)),
    predictedMean: mean(xs.map((x) => x.predictedAfter as number)),
    recordCeilingV3Mean: mean(xs.map((x) => x.recordCeilingV3 as number).filter((v) => typeof v === "number")),
    recordCeilingMean: mean(xs.map((x) => x.recordCeiling as number).filter((v) => typeof v === "number")),
    ceilingAfterProposalsMean: mean(xs.map((x) => x.ceilingAfterProposals as number).filter((v) => typeof v === "number")),
    ceilingAfterSkillsMean: mean(xs.map((x) => x.ceilingAfterSkills as number).filter((v) => typeof v === "number")),
    utilizationAtLeast90: share(xs.map((x) => typeof x.utilization === "number" && (x.utilization as number) >= 0.9)),
    omittedMandatoryMean: mean(xs.map((x) => x.omittedMandatory as number)), omittedMandatoryAfterMean: mean(xs.map((x) => x.omittedMandatoryAfter as number)),
    utilizationMean: mean(xs.map((x) => x.utilization as number).filter((v) => typeof v === "number").map((v) => v * 100)),
    hmMean: mean(xs.map((x) => x.hm as number).filter((v) => typeof v === "number")),
    frameworkMean: mean(xs.map((x) => x.framework as number).filter((v) => typeof v === "number")),
    wouldOptimize: xs.filter((x) => x.wouldOptimize).length,
    statuses: Object.fromEntries(["target_achieved", "minimum_achieved", "improvement_required", "evidence_limited", "mandatory_unconfirmed", "mandatory_missing"].map((s) => [s, xs.filter((x) => x.status === s).length])),
    changes: Object.fromEntries((["rewrite", "add_bullet", "include_project", "swap_project", "remove_bullet"] as ChangeKind[]).map((k) => [k, xs.reduce((s, x) => s + (x.changes as string[]).filter((c) => c === k).length, 0)])),
    plannerMsMedian: xs.length ? [...xs.map((x) => x.plannerMs as number)].sort((p, q) => p - q)[Math.floor(xs.length / 2)] : null,
  });
  const metrics = { generatedAt: new Date().toISOString(), modelCalls: 0, thresholds: DEFAULT_THRESHOLDS, all: agg(by()), families: Object.fromEntries(["software", "machine_learning", "embedded", "data", "other"].map((f) => [f, agg(by(f))])) };
  console.log(JSON.stringify(metrics, null, 2));
  if (outIdx >= 0 && args[outIdx + 1]) {
    const out = args[outIdx + 1];
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ metrics, rows }, null, 2));
  }
  await db.$disconnect();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
