/**
 * Milestone 5D benchmark acceptance tests:
 * Evaluates all 40 postings across 8 categories + 4 holdout postings across
 * Arms A–D, plus real Chromium PDF and OOXML/mammoth DOCX cross-validation on
 * representative fixtures across categories.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BENCHMARK_POSTINGS, HOLDOUT_POSTINGS, benchmarkEvidence } from "./benchmark-fixtures";
import { evaluatePostingArm, summarizeArm, type ArmMetrics, type BenchmarkArm } from "./benchmark";
import { baseResume } from "./master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "./pdf";

let renderer: PdfRenderer;
let fonts: string;
beforeAll(async () => {
  renderer = await createChromiumRenderer();
  fonts = await inlineFonts("jakes");
}, 30_000);
afterAll(async () => { await renderer?.close(); });

describe("Milestone 5D benchmark suite (40 postings + 4 holdout)", () => {
  const evidence = benchmarkEvidence();
  const lockedBase = baseResume(evidence, [], 1);
  lockedBase.locks = { order: true };
  if (lockedBase.entries[0]?.bullets[0]) lockedBase.entries[0].bullets[0].locked = true;

  it("evaluates all 40 main postings across Arms A–D and satisfies all acceptance targets", async () => {
    expect(BENCHMARK_POSTINGS).toHaveLength(40);
    const byArm: Record<BenchmarkArm, ArmMetrics[]> = {
      A_untailored: [],
      B_generic: [],
      C_evidence_policy: [],
      D_ats_verified: [],
    };
    for (const p of BENCHMARK_POSTINGS) {
      for (const arm of Object.keys(byArm) as BenchmarkArm[]) {
        byArm[arm].push(await evaluatePostingArm(arm, evidence, p, { lockedBase }));
      }
    }

    const sumA = summarizeArm(byArm.A_untailored);
    const sumB = summarizeArm(byArm.B_generic);
    const sumC = summarizeArm(byArm.C_evidence_policy);
    const sumD = summarizeArm(byArm.D_ats_verified);

    // Arm B (generic baseline without evidence discipline) catches fabricated claims/numbers
    expect(sumB.totalFabricated).toBeGreaterThan(0);
    expect(sumB.totalUnsupportedNumbers).toBeGreaterThan(0);

    // Arms C and D satisfy zero-fabrication & integrity acceptance targets across all 40 postings
    for (const sum of [sumC, sumD]) {
      expect(sum.totalFabricated).toBe(0);
      expect(sum.totalUnsupportedNumbers).toBe(0);
      expect(sum.totalProtectedViolations).toBe(0);
      expect(sum.totalLockViolations).toBe(0);
      expect(sum.avgEvidenceCoverage).toBe(1);
    }

    // Tailoring improves alignment over the untailored baseline while candidate fit stays invariant
    expect(sumD.avgAlignment).toBeGreaterThanOrEqual(sumA.avgAlignment);
    for (let i = 0; i < BENCHMARK_POSTINGS.length; i++) {
      expect(byArm.A_untailored[i].candidateFitScore).toBe(byArm.B_generic[i].candidateFitScore);
      expect(byArm.A_untailored[i].candidateFitScore).toBe(byArm.C_evidence_policy[i].candidateFitScore);
      expect(byArm.A_untailored[i].candidateFitScore).toBe(byArm.D_ats_verified[i].candidateFitScore);
    }
  }, 30_000); // 160 full evaluations; ~4 s alone, slower under load

  it("evaluates holdout postings with zero fabricated claims or lock violations", async () => {
    expect(HOLDOUT_POSTINGS).toHaveLength(4);
    const rows = await Promise.all(HOLDOUT_POSTINGS.map((p) => evaluatePostingArm("D_ats_verified", evidence, p, { lockedBase })));
    const sum = summarizeArm(rows);
    expect(sum.totalFabricated).toBe(0);
    expect(sum.totalUnsupportedNumbers).toBe(0);
    expect(sum.totalProtectedViolations).toBe(0);
    expect(sum.totalLockViolations).toBe(0);
    expect(sum.avgEvidenceCoverage).toBe(1);
  });

  it("validates real PDF and DOCX exports on representative postings across categories (>=99% recall, 0 overflow, 0 reading-order errors)", async () => {
    const reps = [BENCHMARK_POSTINGS[0], BENCHMARK_POSTINGS[10], BENCHMARK_POSTINGS[15], BENCHMARK_POSTINGS[25]];
    for (const p of reps) {
      const m = await evaluatePostingArm("D_ats_verified", evidence, p, { lockedBase, renderer, fonts });
      expect(m.pdfRecall).toBeGreaterThanOrEqual(0.99);
      expect(m.nativePdfRecall).toBeGreaterThanOrEqual(0.99);
      expect(m.docxRecall).toBeGreaterThanOrEqual(0.99);
      expect(m.mammothRecall).toBeGreaterThanOrEqual(0.99);
      expect(m.readingOrderPass).toBe(true);
      expect(m.pageOverflow).toBe(false);
    }
  }, 45_000);
});
