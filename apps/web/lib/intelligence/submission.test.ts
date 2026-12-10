import { describe, expect, it } from "vitest";
import { readiness, submissionState, type AnalysisState, type ReadinessInput, type VerdictStatus } from "./scoring";
import { notAssessedText, QUALIFICATION_UNAVAILABLE } from "../../components/studio/intelligence-v3";

/** Technical checks for a document that has been reviewed (parsing measured); export optional. */
function technical(over: Partial<ReadinessInput> = {}) {
  return readiness({
    structureFailures: [], parsing: { status: "pass", detail: "" }, pages: { count: 1, target: 1, basis: "measured" },
    exportIntegrity: { status: "unavailable", detail: "" }, blockingClaims: 0, acknowledgedClaims: 0, contradictions: [], pendingConfirmations: [],
    analysis: { ats: "current", hiring: "current" }, mandatoryGaps: [], ...over,
  });
}
const exportedOk = { exportIntegrity: { status: "pass" as const, detail: "" } };

function state(o: { verdict?: VerdictStatus | null; assessment?: AnalysisState; hardBlockers?: number; risks?: number; approved?: boolean; exported?: boolean; tech?: Partial<ReadinessInput> }) {
  const exported = o.exported ?? false;
  return submissionState({
    technical: technical({ ...(exported ? exportedOk : {}), ...o.tech }), assessment: o.assessment ?? "current", verdict: o.verdict === undefined ? "ready" : o.verdict,
    hardBlockers: o.hardBlockers ?? 0, risks: o.risks ?? 0, approved: o.approved ?? false, exported,
  });
}

describe("submission state: independent dimensions, one honest headline", () => {
  it("ready: the reviewer's ready verdict with passing checks", () => {
    const s = state({ verdict: "ready", exported: true });
    expect(s).toMatchObject({ status: "ready", label: "Ready to submit", technical: "pass" });
    // Before export the export check is still open: still the reviewer's verdict, with the open check named.
    const pre = state({ verdict: "ready" });
    expect(pre).toMatchObject({ status: "ready", label: "Ready to submit once checks finish", technical: "pending" });
    expect(pre.detail).toMatch(/export integrity/i);
  });

  it("ready_after_fixes stays ready_after_fixes through approval and export (live-run defect)", () => {
    const before = state({ verdict: "ready_after_fixes", risks: 6 });
    const approved = state({ verdict: "ready_after_fixes", risks: 6, approved: true });
    const exported = state({ verdict: "ready_after_fixes", risks: 6, approved: true, exported: true });
    for (const s of [before, approved, exported]) {
      expect(s.status).toBe("ready_after_fixes");
      expect(s.label).toBe("Ready after fixes");
      expect(s.label).not.toMatch(/ready to submit/i);
    }
    expect(exported).toMatchObject({ approved: true, exported: true, technical: "pass", reviewer: "ready_after_fixes", hardBlockers: 0, risks: 6 });
  });

  it("not_ready: the reviewer's judgement stands with zero hard blockers, approved and exported", () => {
    const s = state({ verdict: "not_ready", approved: true, exported: true });
    expect(s).toMatchObject({ status: "not_ready", label: "Not ready", hardBlockers: 0 });
  });

  it("zero hard blockers never yields ready without a reviewer verdict", () => {
    const s = state({ verdict: null, approved: true, exported: true });
    expect(s.status).toBe("checks_only");
    expect(s.label).toBe("Technical checks pass");
    expect(s.label).not.toMatch(/ready/i);
    expect(s.detail).toMatch(/do not mean it is ready/);
  });

  it("stale: a review of another version or setup never gives this version a verdict", () => {
    const s = state({ verdict: "ready", assessment: "stale", approved: true, exported: true });
    expect(s).toMatchObject({ status: "stale", label: "Assessment out of date" });
  });

  it("unassessed: missing, failed and running reviews give no verdict", () => {
    expect(state({ verdict: null, assessment: "missing" })).toMatchObject({ status: "not_assessed", label: "Not assessed" });
    expect(state({ verdict: null, assessment: "failed" }).detail).toMatch(/failed; retry/);
    expect(state({ verdict: "ready", assessment: "running" })).toMatchObject({ status: "assessing", label: "Assessment running" });
  });

  it("hard-blocked: blockers and failed technical checks override every verdict, approval and export", () => {
    expect(state({ verdict: "ready", hardBlockers: 1, approved: true, exported: true })).toMatchObject({ status: "blocked", label: "Not ready: blocking issues" });
    const overLength = state({ verdict: "ready", exported: true, tech: { pages: { count: 2, target: 1, basis: "measured" } } });
    expect(overLength).toMatchObject({ status: "blocked", technical: "fail" });
    expect(overLength.detail).toMatch(/page count/i);
    // Blockers outrank staleness: a blocked document is never shown as merely out of date.
    expect(state({ verdict: null, assessment: "stale", hardBlockers: 2 }).status).toBe("blocked");
  });

  it("approval and export never change the status in any state", () => {
    const cases: { verdict: VerdictStatus | null; assessment: AnalysisState; hardBlockers: number }[] = [
      { verdict: "ready", assessment: "current", hardBlockers: 0 }, { verdict: "ready_after_fixes", assessment: "current", hardBlockers: 0 },
      { verdict: "not_ready", assessment: "current", hardBlockers: 0 }, { verdict: null, assessment: "stale", hardBlockers: 0 },
      { verdict: null, assessment: "missing", hardBlockers: 0 }, { verdict: "ready", assessment: "current", hardBlockers: 1 },
    ];
    for (const c of cases) {
      const plain = state({ ...c, exported: true }).status;
      expect(state({ ...c, approved: true, exported: true }).status).toBe(plain);
      expect(state({ ...c, approved: true, exported: false }).status).toBe(state({ ...c, exported: false }).status);
    }
  });

  it("technical validity stays separate: readiness.ready reports checks only", () => {
    const t = technical(exportedOk);
    expect(t.ready).toBe(true);
    expect(state({ verdict: "ready_after_fixes", exported: true }).status).not.toBe("ready");
  });
});

describe("not-assessed wording is never duplicated", () => {
  it("prints the sentence once whether or not the reason already starts with it", () => {
    const reason = `${QUALIFICATION_UNAVAILABLE}: no validated requirement interpretation for this posting.`;
    expect(notAssessedText(reason)).toBe(reason);
    expect(notAssessedText(reason).split(QUALIFICATION_UNAVAILABLE).length - 1).toBe(1);
    expect(notAssessedText("the interpretation failed validation.")).toBe(`${QUALIFICATION_UNAVAILABLE}: the interpretation failed validation.`);
    expect(notAssessedText(null)).toBe(`${QUALIFICATION_UNAVAILABLE}.`);
  });
});
