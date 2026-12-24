"use client";

/**
 * M17 S6/S7 presentation for engine v3 (flag PROREZ_INTEL_REVIEW_ENGINE=v3).
 * Rendered only when the read model carries `intel.v3`; the default (v2) panel is unchanged.
 */
import { Badge } from "@/components/ui/badge";
import type { Recommendation, RecommendationClass } from "@/lib/intelligence/review";
import type { ResumeIntelView } from "@/lib/intelligence/service";

type V3 = NonNullable<ResumeIntelView["v3"]>;

const VERDICT_LABEL = { ready: "Ready to submit", ready_after_fixes: "Ready after fixes", not_ready: "Not ready" } as const;
const VERDICT_VARIANT = { ready: "success", ready_after_fixes: "warning", not_ready: "danger" } as const;
const EVIDENCE_LABEL = { on_page: "evidence already on the page", in_record_not_on_page: "evidence in your record, not on the page", none: "no supporting evidence in your record" } as const;

// Mirrors lib/intelligence (server-only modules): QUALIFICATION_UNAVAILABLE and CLASS_LABEL. intelligence-v3.test.ts keeps them in sync.
export const QUALIFICATION_UNAVAILABLE = "Qualification alignment could not be reliably assessed";
export const CLASS_LABEL: Record<RecommendationClass, string> = {
  unsupported_qualification: "Unsupported claim", missing_evidence: "Omitted evidence from your record", prioritization: "Selection and allocation",
  writing: "Writing", formatting: "Formatting", needs_clarification: "Needs your clarification", skill_gap: "Skill gap: not fixable by résumé wording",
};
/** The reason usually already starts with the not-assessed sentence; never print it twice. */
export function notAssessedText(reason: string | null | undefined): string {
  const r = (reason ?? "").trim();
  if (!r) return `${QUALIFICATION_UNAVAILABLE}.`;
  return r.toLowerCase().startsWith(QUALIFICATION_UNAVAILABLE.toLowerCase()) ? r : `${QUALIFICATION_UNAVAILABLE}: ${r}`;
}
const pct = (n: number | null) => (n === null ? "—" : `${n}%`);

/** Replaces the single "ATS Compatibility" line with qualification match + file compatibility. */
export function V3ScoreLines({ v3 }: { v3: V3 }) {
  const q = v3.qualification;
  return (
    <>
      {v3.deterministicAts ? (
        <div className="flex items-baseline justify-between gap-2" data-testid="v3-ats">
          <span className="font-medium">ATS (deterministic) <span className="text-muted-foreground">(parsing, structure, terminology)</span></span>
          <span className="font-mono font-semibold tabular-nums">{pct(v3.deterministicAts.score)}</span>
        </div>
      ) : null}
      <div className="flex items-baseline justify-between gap-2" data-testid="v3-qualification">
        <span className="font-medium">Qualification match <span className="text-muted-foreground">(provisional)</span></span>
        <span className="font-mono font-semibold tabular-nums">{q.status === "assessed" ? pct(q.score) : "not assessed"}</span>
      </div>
      {q.status !== "assessed" ? <p className="text-[11px] text-muted-foreground">{notAssessedText(q.reason)}</p> : <CoverageLines q={q} />}
      {v3.utilization && v3.utilization.utilizationRatio !== null ? (
        <p className="text-[11px] text-muted-foreground" data-testid="v3-utilization">
          Evidence utilization: <span className="font-mono tabular-nums text-foreground">{Math.round(v3.utilization.utilizationRatio * 100)}%</span> of estimated record ceiling
          {v3.utilization.omittedSupportedUnits.length ? <> · {v3.utilization.omittedSupportedUnits.length} supported unit(s) omitted</> : null}
        </p>
      ) : null}
      <div className="flex items-baseline justify-between gap-2" data-testid="v3-file">
        <span className="font-medium">File compatibility <span className="text-muted-foreground">(not part of suitability)</span></span>
        <span className={`font-mono tabular-nums ${v3.fileCompatibility.parsingFailure ? "text-rose-700 dark:text-rose-300" : ""}`}>{pct(v3.fileCompatibility.score)}</span>
      </div>
    </>
  );
}

/**
 * Record coverage, unknown evidence and the rubric, under the qualification line (qualification-v3). Tells the owner which
 * lever applies: the résumé (evidence in the record, not on the page), the record (no evidence anywhere), or neither.
 */
function CoverageLines({ q }: { q: V3["qualification"] }) {
  const c = q.coverage;
  const n = (k: "document_gap" | "unknown" | "transferable" | "claimed_only") => c?.classes[k]?.units ?? 0;
  return (
    <div className="space-y-0.5 text-[11px] text-muted-foreground" data-testid="v3-coverage">
      {c && c.record !== null ? (
        <p>
          Your whole record: <span className="font-mono tabular-nums text-foreground">{pct(c.record)}</span>
          {c.unknownShare ? <> · no evidence found for {Math.round(c.unknownShare * 100)}% of the weight (unknown, not missing)</> : null}
        </p>
      ) : null}
      {c && (n("document_gap") || n("unknown") || n("transferable") || n("claimed_only")) ? (
        <p>
          {n("document_gap") ? <>{n("document_gap")} in your record but not shown here (a résumé fix). </> : null}
          {n("unknown") + n("claimed_only") ? <>{n("unknown") + n("claimed_only")} with no described work in your record (add it if you have it). </> : null}
          {n("transferable") ? <>{n("transferable")} shown only through related work.</> : null}
        </p>
      ) : null}
      <p>
        Scored with {q.rubric ?? "an earlier rubric"}{q.calibration === "provisional" ? ", provisional: checked for consistent behaviour, not against hiring outcomes" : ""}.
        {q.rescoredFrom ? <> The review stored {q.rescoredFrom.score === null ? "no score" : `${q.rescoredFrom.score}%`} under {q.rescoredFrom.rubric}; the two rubrics are not directly comparable.</> : null}
      </p>
    </div>
  );
}

// Mirrors lib/intelligence/resume-quality.ts (server-only): QUALITY_STATUS_LABEL and STOP_REASON_LABEL.
export const GATE_STATUS_LABEL = {
  target_achieved: "Target achieved", minimum_achieved: "Minimum achieved", improvement_required: "Improvement required",
  evidence_limited: "Evidence limited", mandatory_unconfirmed: "Mandatory requirement not confirmed", mandatory_missing: "Mandatory qualification missing",
} as const;
const GATE_STATUS_VARIANT = { target_achieved: "success", minimum_achieved: "success", improvement_required: "warning", evidence_limited: "warning", mandatory_unconfirmed: "warning", mandatory_missing: "danger" } as const;
export const GATE_STOP_LABEL: Record<string, string> = {
  target_reached: "ATS, hiring-manager and evidence-utilization targets reached; no optimization needed.",
  minimum_reached_no_meaningful_gain: "Minimum reached; no meaningful improvement is available without risking quality.",
  no_supported_improvement: "No further improvement is supported by your verified evidence.",
  mandatory_missing: "A mandatory qualification is missing; optimization cannot fix it.",
  candidate_rejected: "The optimized candidate failed the quality gate; the original was kept.",
  pass_limit: "Stopped after the maximum number of corrective passes.",
  report_only: "Report mode: assessed only, no corrective pass.",
  review_unavailable: "The qualification match was unavailable, so the gate could not assess this version.",
  page_overflow: "The candidate did not fit the page target when rendered; the original was kept.",
  candidate_review_failed: "The independent review of the candidate failed; the original was kept.",
};

/** Résumé quality gate (PROREZ_RESUME_QUALITY_GATE): status, scores against thresholds, gaps and why optimization stopped. */
export function V3QualityGate({ gate, atsNow }: { gate: NonNullable<V3["qualityGate"]>; atsNow?: V3["deterministicAts"] }) {
  const f = gate.final, t = gate.thresholds;
  // resume-quality-v1 reports stored the qualification match under "ats"; v2 keeps ATS (deterministic) and the qualification match apart.
  const v2 = gate.version === "resume-quality-v2";
  // Older reports called a requirement with no evidence "missing"; only one the record contradicts is.
  const status = f.status === "mandatory_missing" && !f.mandatoryMissing.some((m) => m.reason === "confirmed_unmet") ? "mandatory_unconfirmed" : f.status;
  const row = (label: string, value: string, note?: string) => (
    <div className="flex items-baseline justify-between gap-2"><span>{label}{note ? <span className="text-muted-foreground"> ({note})</span> : null}</span><span className="font-mono tabular-nums">{value}</span></div>
  );
  return (
    <div className="space-y-1 rounded border border-border/70 p-2 text-xs" data-testid="v3-quality-gate">
      <p className="flex items-center gap-2 font-medium">Quality gate <Badge variant={GATE_STATUS_VARIANT[status]}>{GATE_STATUS_LABEL[status]}</Badge></p>
      {v2 ? row("ATS (deterministic)", pct(f.ats), `minimum ${t.atsMin}, target ${t.atsTarget}`) : null}
      {v2 && typeof atsNow?.rescoredFrom === "number" ? <p className="text-muted-foreground">The ATS score at review time counted exact words only. Matched by meaning, this version scores {pct(atsNow.score)}.</p> : null}
      {row("Hiring manager", pct(f.hm), `minimum ${t.hmMin}, target ${t.hmTarget}`)}
      {row("Qualification match (full posting)", pct(v2 ? f.qualification ?? null : f.ats), "reported, not gated")}
      {row("Estimated achievable qualification match", pct(f.estimatedAchievable), "one page, your verified evidence")}
      {row("Record ceiling", pct(f.recordCeiling), "every eligible record item")}
      {row("Evidence utilization", f.utilization === null ? "—" : `${Math.round(f.utilization * 100)}%`, `target ${Math.round(t.utilizationTarget * 100)}%`)}
      {v2 && f.evidenceLimited ? <p className="text-muted-foreground">Your record supports at most {pct(f.recordCeiling)} of this posting: adding real evidence is the only honest way up.</p> : null}
      {gate.kept === "optimized" && gate.optimizedFrom ? <p className="text-muted-foreground">Optimized from v{gate.optimizedFrom.version ?? "?"}: {v2 ? `qualification match ${pct(gate.initial.qualification ?? null)} → ${pct(f.qualification ?? null)}, ATS ${pct(gate.initial.ats)} → ${pct(f.ats)}` : `qualification match ${pct(gate.initial.ats)} → ${pct(f.ats)}`}, hiring manager {pct(gate.initial.hm)} → {pct(f.hm)}. The original version is unchanged.</p> : null}
      {v2 && f.omittedMandatory?.length ? <p className="text-amber-800 dark:text-amber-300">Mandatory requirements your record supports but the page under-shows: {f.omittedMandatory.map((g) => g.unit).join("; ")}</p> : null}
      {v2 && gate.unavoidableOmissions?.length ? <details><summary className="cursor-pointer">Left off the page ({gate.unavoidableOmissions.length})</summary><p className="text-muted-foreground">Supported by your record but not shown: the page limit or no stronger honest wording.</p><ul className="list-disc pl-4">{gate.unavoidableOmissions.map((g, i) => <li key={`${g.requirementId}-${i}`}>{g.unit}</li>)}</ul></details> : null}
      <p className="text-muted-foreground">{GATE_STOP_LABEL[gate.stopReason] ?? gate.stopReason}{gate.modelCalls ? ` (${gate.modelCalls} extra review call${gate.modelCalls === 1 ? "" : "s"})` : ""}</p>
      {f.mandatoryMissing.length ? <p className="text-rose-800 dark:text-rose-300">Mandatory: {f.mandatoryMissing.map((m) => `${m.text} (${m.reason === "confirmed_unmet" ? "your record contradicts it" : m.reason === "needs_check" ? "related evidence found, check it yourself" : "no evidence in your record; not proof you lack it"})`).join("; ")}</p> : null}
      {f.compositionGaps.length ? <details><summary className="cursor-pointer">Composition gaps: in your record, not on the page ({f.compositionGaps.length})</summary><ul className="list-disc pl-4">{f.compositionGaps.slice(0, 8).map((g, i) => <li key={`${g.requirementId}-${i}`}>{g.unit}</li>)}</ul></details> : null}
      {f.needsChecking?.length ? <details><summary className="cursor-pointer">Needs checking: related evidence found, not confirmed ({f.needsChecking.length})</summary><ul className="list-disc pl-4">{f.needsChecking.slice(0, 8).map((g, i) => <li key={`${g.requirementId}-${i}`}>{g.unit}</li>)}</ul></details> : null}
      {f.candidateGaps.length ? <details><summary className="cursor-pointer">Skill gaps: no evidence in your record ({f.candidateGaps.length})</summary><p className="text-muted-foreground">Never added to the résumé. Add real evidence to your master record if you have it.</p><ul className="list-disc pl-4">{f.candidateGaps.slice(0, 8).map((g, i) => <li key={`${g.requirementId}-${i}`}>{g.unit}</li>)}</ul></details> : null}
      {gate.passes.length ? <details><summary className="cursor-pointer">Corrective passes ({gate.passes.length})</summary><ul className="list-disc pl-4">{gate.passes.map((p) => <li key={p.pass}>Pass {p.pass}: {p.accepted ? "accepted" : "rejected"}{p.measured ? ` (${v2 ? `ATS ${pct(p.measured.ats)}, qualification ${pct(p.measured.qualification ?? null)}` : `qualification ${pct(p.measured.ats)}`}, hiring manager ${pct(p.measured.hm)})` : ""}{p.reasons.length ? `: ${p.reasons.join(" ")}` : ""}<ul className="list-[circle] pl-4">{p.changes.map((c, i) => <li key={i}>{c.label}</li>)}</ul></li>)}</ul></details> : null}
    </div>
  );
}

/** Verdict, blocking conditions (always before recommendations) and skill gaps. */
export function V3Verdict({ v3 }: { v3: V3 }) {
  return (
    <div className="space-y-1.5 text-xs" data-testid="v3-verdict">
      {v3.blocking.length ? (
        <div role="alert" className="rounded border border-rose-500/40 bg-rose-500/10 p-2 text-rose-900 dark:text-rose-200">
          <p className="font-medium">Blocking: not ready to submit</p>
          <ul className="list-disc pl-4">{v3.blocking.map((b) => <li key={b.id}>{b.label}</li>)}</ul>
        </div>
      ) : null}
      {v3.readinessPolicy?.warnings?.length ? (
        <div role="status" className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-900 dark:text-amber-200" data-testid="v3-ats-policy-warning">
          <p className="font-medium">{v3.readinessPolicy.concealedAtsWeakness ? "ATS coverage warning" : "Readiness notice"}</p>
          <p>{v3.readinessPolicy.warnings.join(" ")}</p>
        </div>
      ) : null}
      {v3.risks?.length ? (
        <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-900 dark:text-amber-200" data-testid="v3-risks">
          <p className="font-medium">Qualification risks (not blocking)</p>
          <ul className="list-disc pl-4">{v3.risks.map((r) => <li key={r.id}>{r.label}</li>)}</ul>
        </div>
      ) : null}
      {v3.verdict ? (
        <p>
          <Badge variant={VERDICT_VARIANT[v3.verdict.status]}>{VERDICT_LABEL[v3.verdict.status]}</Badge>{" "}
          <span className="text-muted-foreground">{v3.verdict.reason}</span>
          {v3.verdict.reviewerStatus !== v3.verdict.status ? <span className="block text-[10.5px] text-muted-foreground">The reviewer said “{VERDICT_LABEL[v3.verdict.reviewerStatus]}”; the blocking conditions above override it.</span> : null}
        </p>
      ) : null}
      {v3.gaps.length ? (
        <details className="rounded border border-border/70 p-2" data-testid="v3-gaps">
          <summary className="cursor-pointer font-medium">Requirements your record does not support ({v3.gaps.length})</summary>
          <p className="mt-1 text-muted-foreground">No supporting evidence in your record is not proof you lack the skill. Add real evidence to your master record if you have it; these never become résumé claims automatically.</p>
          <ul className="mt-1 space-y-0.5">{v3.gaps.map((g, i) => (
            <li key={`${g.requirementId ?? g.text}-${i}`}><Badge variant="outline">{g.importance}</Badge> {g.text} <span className="text-muted-foreground">({g.status === "unresolved" ? "unresolved: check this yourself" : "no supporting evidence in your record"})</span></li>
          ))}</ul>
        </details>
      ) : null}
      <p className="text-[10.5px] text-muted-foreground">Critique: {v3.critique === "combined" ? "combined (one call, two independent assessments)" : "separate ATS and hiring-manager assessments"}.</p>
    </div>
  );
}

/** Extra recommendation details for v3 (class, location, problem/why, evidence status, safe to apply). */
export function V3RecBadges({ rec, blocking }: { rec: Recommendation; blocking: boolean }) {
  return (
    <>
      {rec.class ? <Badge variant="outline">{CLASS_LABEL[rec.class]}</Badge> : null}
      {blocking ? <Badge variant="danger">blocks submission</Badge> : null}
      <Badge variant={rec.autoApplicable ? "success" : "outline"}>{rec.autoApplicable ? "safe to apply" : "not auto-applicable"}</Badge>
    </>
  );
}

export function V3RecDetail({ rec }: { rec: Recommendation }) {
  if (!rec.problem && !rec.locations?.length && !rec.evidenceStatus) return null;
  return (
    <div className="space-y-0.5">
      {rec.problem ? <p><span className="font-medium">Problem:</span> {rec.problem}</p> : null}
      {rec.locations?.length ? <p className="text-muted-foreground"><span className="font-medium text-foreground">Where:</span> {rec.locations.join("; ")}</p> : null}
      {rec.why ? <p><span className="font-medium">Why it matters for this role:</span> {rec.why}</p> : null}
      {rec.evidenceStatus ? <p className="text-muted-foreground">Evidence: {EVIDENCE_LABEL[rec.evidenceStatus]}.</p> : null}
    </div>
  );
}
