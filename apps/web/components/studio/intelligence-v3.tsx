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
