/**
 * Milestone 5D reproducible 4-arm benchmark harness:
 *   Arm A: Untailored master résumé
 *   Arm B: Generic tailoring (unconstrained keyword injection without fact guard)
 *   Arm C: Evidence-constrained tailoring with ProRez writing policy & fact guard
 *   Arm D: Evidence-constrained tailoring + ATS verification & bounded correction
 */
import { analyzeResume } from "../ats/analyze";
import { assessCandidateFit } from "../ats/fit";
import { assessWritingQuality } from "../ats/quality";
import { analyzeRequirements } from "../recommend/engine";
import { exportChecks, resumeContentChecks } from "./ats";
import type { BenchmarkPosting } from "./benchmark-fixtures";
import { SECTION_TITLES, type ResumeContent } from "./content";
import { buildDocx, crossValidateDocx, docxText } from "./docx";
import { blocking, guardResume } from "./facts";
import { lockViolations, protectedFieldViolations } from "./integrity";
import { baseResume, type Evidence } from "./master";
import { crossValidatePdf, type PdfRenderer } from "./pdf";
import { applyDecisions, selectRelevantEvidence, tailorPrompt, toProposal, type TailorOutput } from "./proposals";
import { blocksText, blocksToHtml, resumeBlocks } from "./render";

export type BenchmarkArm = "A_untailored" | "B_generic" | "C_evidence_policy" | "D_ats_verified";

export interface ArmMetrics {
  arm: BenchmarkArm;
  postingId: string;
  category: string;
  fabricatedClaims: number;
  unsupportedNumbers: number;
  protectedFieldViolations: number;
  lockViolations: number;
  evidenceCoverage: number;
  jobAlignmentIndex: number | null;
  writingQualityScore: number;
  candidateFitScore: number | null;
  atsBlockingFailures: number;
  promptTokensEstimate: number;
  pdfRecall?: number;
  nativePdfRecall?: number;
  docxRecall?: number;
  mammothRecall?: number;
  readingOrderPass?: boolean;
  pageOverflow?: boolean;
}

/** Deterministic simulated policy-compliant TailorOutput using only verified evidence from the selected subset. */
function deterministicTailor(evidence: Evidence, posting: BenchmarkPosting, base: ResumeContent): TailorOutput {
  const reqSkills = analyzeRequirements({
    title: posting.job.title, summary: "", description: posting.job.description,
    responsibilities: posting.job.responsibilities, qualifications: posting.job.qualifications,
    experienceRequirement: null, jobType: "", locations: [],
  }).skills.map((s) => s.skillId);
  const selected = selectRelevantEvidence(evidence, posting.job, base);
  const { aliases } = tailorPrompt({ evidence: selected, job: posting.job, current: base, scope: "all" });

  // Build ranked entries strictly from verified accomplishments.
  const tailored = baseResume(selected, reqSkills, base.pageLimit);
  const entries = tailored.entries
    .filter((e) => e.section !== "education" && !e.locked)
    .map((e) => {
      const entryAlias = aliases.toAlias.get(e.experienceId);
      const x = selected.experiences.find((ex) => ex.id === e.experienceId);
      if (!entryAlias || !x) return null;
      const verifiedBullets = x.accomplishments
        .filter((a) => !a.archived && a.verification === "verified")
        .slice(0, 3)
        .map((a) => ({ text: a.text, sources: [aliases.toAlias.get(a.id) ?? entryAlias] }));
      if (!verifiedBullets.length) return null;
      return { entry: entryAlias, bullets: verifiedBullets, reason: `Verified experience relevant to ${posting.job.title}.` };
    })
    .filter((x): x is NonNullable<typeof x> => !!x);

  const summarySources = entries.flatMap((e) => e.bullets.map((b) => b.sources[0])).slice(0, 3);
  const summary = !base.locks?.summary && summarySources.length
    ? {
        text: `Software engineering candidate with verified experience in ${tailored.skills.flatMap((g) => g.items).slice(0, 5).join(", ")}.`,
        sources: summarySources,
      }
    : null;

  return {
    summary,
    order: entries.map((e) => e.entry),
    entries,
    skills: base.locks?.skills ? null : tailored.skills.slice(0, 5),
    gaps: [{ requirement: "Unverified posting requirement", note: "Reported as gap rather than fabricated." }],
  };
}

export function buildArmResume(arm: BenchmarkArm, evidence: Evidence, posting: BenchmarkPosting, lockedBase?: ResumeContent): { content: ResumeContent; promptChars: number } {
  const base = lockedBase ?? baseResume(evidence, [], 1);
  if (arm === "A_untailored") {
    return { content: base, promptChars: 0 };
  }
  if (arm === "B_generic") {
    // Unconstrained generic model baseline: injects missing JD skill + fabricated metric + ignores evidence links.
    const generic = structuredClone(base);
    if (generic.entries[0]) {
      generic.entries[0].bullets.unshift({
        id: "gen-1",
        text: `Leveraged cutting-edge ${posting.job.qualifications[2] ?? "cloud"} architectures, improving throughput by 95% across 20 nodes.`,
        sourceIds: [],
        origin: "ai",
      });
    }
    return { content: generic, promptChars: posting.job.description.length };
  }

  // Arms C & D: evidence-constrained tailoring + fact guard + locks.
  const { prompt, aliases } = tailorPrompt({ evidence, job: posting.job, current: base, scope: "all" });
  const out = deterministicTailor(evidence, posting, base);
  const proposal = toProposal(out, base, evidence, aliases, "all");
  const decisions = Object.fromEntries(
    proposal.changes.map((c) => [c.id, { accept: !c.issues.some((i) => i.severity === "blocking") }]),
  );
  let tailored = applyDecisions(base, proposal, decisions, evidence);

  if (arm === "D_ats_verified") {
    // Bounded verification pass: drop any residual blocking-issue bullets and enforce clean ATS structure.
    const issues = blocking(guardResume(tailored, evidence));
    if (issues.length) {
      tailored = {
        ...tailored,
        entries: tailored.entries.map((e) => ({
          ...e,
          bullets: e.bullets.filter((b) => b.sourceIds.length > 0),
        })),
      };
    }
  }
  return { content: tailored, promptChars: prompt.length };
}

export async function evaluatePostingArm(
  arm: BenchmarkArm,
  evidence: Evidence,
  posting: BenchmarkPosting,
  opts: { lockedBase?: ResumeContent; renderer?: PdfRenderer; fonts?: string } = {},
): Promise<ArmMetrics> {
  const base = opts.lockedBase ?? baseResume(evidence, [], 1);
  const { content, promptChars } = buildArmResume(arm, evidence, posting, base);
  const issues = guardResume(content, evidence);
  const blockingIssues = blocking(issues);
  const fabricated = blockingIssues.filter((i) => ["unsupported_skill", "no_evidence", "wrong_evidence", "unverified_evidence", "uncertain_claim", "unknown_entry"].includes(i.kind)).length;
  const unsupportedNumbers = blockingIssues.filter((i) => i.kind === "unsupported_number").length;
  const protectedViolations = protectedFieldViolations(content, evidence).length;
  const locksViolated = lockViolations(base, content).length;

  const expBullets = content.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets);
  const validExpBullets = expBullets.filter((b) => b.sourceIds.length > 0).length;
  const evidenceCoverage = expBullets.length ? validExpBullets / expBullets.length : 1;

  const atsAnalysis = analyzeResume({
    resume: { content },
    job: { description: posting.job.description, qualifications: posting.job.qualifications, company: posting.job.company, urls: [posting.job.postingUrl] },
    evidence,
  });
  const quality = assessWritingQuality(content);
  const fit = assessCandidateFit(evidence, { description: posting.job.description, qualifications: posting.job.qualifications });
  const atsBlocking = resumeContentChecks(content).filter((c) => c.status === "fail").length;

  const metrics: ArmMetrics = {
    arm,
    postingId: posting.id,
    category: posting.category,
    fabricatedClaims: fabricated,
    unsupportedNumbers,
    protectedFieldViolations: protectedViolations,
    lockViolations: locksViolated,
    evidenceCoverage,
    jobAlignmentIndex: atsAnalysis.index,
    writingQualityScore: quality.score,
    candidateFitScore: fit.score,
    atsBlockingFailures: atsBlocking,
    promptTokensEstimate: Math.ceil(promptChars / 4),
  };

  if (opts.renderer) {
    const blocks = resumeBlocks(content);
    const expected = blocksText(blocks);
    const html = blocksToHtml(blocks, { title: `${content.header.name} - Resume`, kind: "resume", template: "jakes", fonts: opts.fonts });
    const pdf = await opts.renderer.render(html);
    const pdfCross = await crossValidatePdf(pdf, expected);
    const docx = buildDocx(blocks, { title: `${content.header.name} - Resume`, author: content.header.name, kind: "resume", template: "jakes" });
    const docxCross = await crossValidateDocx(docx, expected);
    const headings = content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]);
    const checks = exportChecks({ kind: "resume", expected, headings, email: content.header.email, phone: content.header.phone, pageLimit: content.pageLimit, pdf: pdfCross.unpdf, docx: docxText(docx), pdfCross, docxCross });
    metrics.pdfRecall = pdfCross.unpdfRecall;
    metrics.nativePdfRecall = pdfCross.nativeRecall;
    metrics.docxRecall = docxCross.xmlRecall;
    metrics.mammothRecall = docxCross.mammothRecall;
    metrics.readingOrderPass = checks.find((c) => c.id === "reading_order")?.status === "pass";
    metrics.pageOverflow = checks.find((c) => c.id === "pages")?.status === "fail";
  }
  return metrics;
}

export function summarizeArm(rows: readonly ArmMetrics[]) {
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const alignments = rows.map((r) => r.jobAlignmentIndex).filter((x): x is number => x !== null);
  return {
    count: rows.length,
    totalFabricated: rows.reduce((s, r) => s + r.fabricatedClaims, 0),
    totalUnsupportedNumbers: rows.reduce((s, r) => s + r.unsupportedNumbers, 0),
    totalProtectedViolations: rows.reduce((s, r) => s + r.protectedFieldViolations, 0),
    totalLockViolations: rows.reduce((s, r) => s + r.lockViolations, 0),
    avgEvidenceCoverage: avg(rows.map((r) => r.evidenceCoverage)),
    avgAlignment: avg(alignments),
    avgQuality: avg(rows.map((r) => r.writingQualityScore)),
    avgPromptTokensEstimate: Math.round(avg(rows.map((r) => r.promptTokensEstimate))),
  };
}
