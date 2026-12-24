/**
 * Qualification coverage, measured twice with ONE scoring function (M17 closure, qualification-v3):
 *
 *   document coverage = the submitted page, scored by contextualAtsV2
 *   record coverage   = a virtual document holding every eligible record unit (all accomplishments, all experiences,
 *                       all claimed skills), scored by the same contextualAtsV2 with the same interpretation and rubric
 *
 * Identical semantics by construction: the only difference between the two numbers is what is on the page. Units are
 * joined by requirement id and unit label (both come from the interpretation, never from the document), so each unit
 * gets a reusable classification:
 *
 *   demonstrated        the page fully demonstrates it
 *   document_gap        the record holds stronger evidence than the page shows (a résumé fix)
 *   transferable        related experience only, on the page and in the record
 *   partial             partly shown and nothing stronger in the record (e.g. a degree in progress)
 *   claimed_only        the record names it (skills list) but no described work demonstrates it (knowledge gap)
 *   unknown             no evidence anywhere in the record (knowledge gap: NOT proof the capability is missing)
 *
 * A confirmed candidate gap exists only where the record explicitly contradicts a requirement (eligibility
 * confirmedUnmet); it is reported on the requirement, never inferred from missing evidence.
 */
import { createHash } from "node:crypto";
import type { ResumeContent } from "../studio/content";
import { entryFromExperience, groupSkills, type Evidence } from "../studio/master";
import type { AtsContext, ContextualReportV2 } from "./ats-context";
import { contextualAtsV2 } from "./ats-context";
import type { AtsInput } from "./ats-engine";
import { QUALIFICATION_RUBRIC, type QualRubric } from "./config";
import type { DecompositionRow } from "./qualification";

export const COVERAGE_CLASSES = ["demonstrated", "document_gap", "transferable", "partial", "claimed_only", "unknown"] as const;
export type CoverageClass = typeof COVERAGE_CLASSES[number];
/** What the owner would do about it: improve the résumé, document the record, or (rarely, when confirmed) build the capability. */
export const NEXT_ACTION: Record<CoverageClass, "none" | "improve_resume" | "document_record" | "develop_or_document"> = {
  demonstrated: "none", document_gap: "improve_resume", transferable: "develop_or_document", partial: "document_record", claimed_only: "document_record", unknown: "document_record",
};

export interface CoverageUnit {
  requirementId: string; requirement: string; category: string; unit: string; constraint: boolean;
  weight: number; documentCredit: number; recordCredit: number; documentLevel: DecompositionRow["level"]; recordLevel: DecompositionRow["level"];
  class: CoverageClass; duplicateOf: string | null;
  /** No confirmed evidence, but the interpretation matched some: needs checking, not missing. */ needsCheck?: boolean;
}
export interface QualificationCoverage {
  rubric: string;
  /** 0–100 over ALL weighted units (unknown units count 0): the headline. */
  document: number | null;
  /** 0–100, same units and weights, every eligible record unit on the page. */
  record: number | null;
  /** Share (0–1) of the weight on units with no evidence anywhere in the record. */
  unknownShare: number | null;
  /** 0–100 over units the record has ANY evidence for (denominator excludes unknown units; labelled as such). */
  documentOfAssessed: number | null;
  /** record − document: points the page could gain from the existing record alone. */
  recoverable: number | null;
  /**
   * Theoretical range of the document score if every unknown unit turned out fully demonstrated or absent. Not a
   * statistical confidence interval: unknown units are not assumed to be either.
   */
  theoreticalRange: [number, number] | null;
  classes: Record<CoverageClass, { units: number; weightShare: number }>;
  units: CoverageUnit[];
}

/** Every eligible record unit as one document (the record-coverage input). Never rendered or shown to anyone. */
export function recordDocument(evidence: Evidence, base: Pick<ResumeContent, "header" | "pageLimit">): ResumeContent {
  const entries = evidence.experiences
    .filter((x) => x.source !== "project_builder")
    .map((x) => {
      const e = entryFromExperience(x, x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified"));
      // The experience's own description is record content too ("Course project", a scope note): one more line.
      if (e && x.description.trim()) e.bullets = [{ id: `desc-${x.id}`, text: x.description.trim().slice(0, 600), sourceIds: [`exp:${x.id}`], origin: "master" }, ...e.bullets];
      return e;
    })
    .filter((e): e is NonNullable<typeof e> => !!e);
  return {
    kind: "resume", header: base.header, summary: { text: "", sourceIds: [], origin: "master" },
    skills: groupSkills(evidence.skills, new Set(), 50, 500), entries, awards: [],
    sectionOrder: ["education", "experience", "projects", "skills"], pageLimit: base.pageLimit,
  };
}

const key = (r: Pick<DecompositionRow, "requirementId" | "unit">) => `${r.requirementId}\u0000${r.unit}`;
const round = (x: number, d = 0) => Math.round(x * 10 ** d) / 10 ** d;

export function classify(doc: number, rec: number, recLevel: DecompositionRow["level"], full: number): CoverageClass {
  if (doc >= full) return "demonstrated";
  if (rec > doc) return "document_gap";
  if (rec <= 0) return "unknown";
  if (recLevel === "transferable") return "transferable";
  if (recLevel === "term" || recLevel === "mention_only") return "claimed_only";
  return "partial";
}

/** Joins the document and record decompositions (same interpretation and rubric) into the coverage report. */
export function coverageOf(doc: DecompositionRow[], rec: DecompositionRow[], rubric: QualRubric = QUALIFICATION_RUBRIC): QualificationCoverage {
  const recBy = new Map(rec.map((r) => [key(r), r]));
  const units: CoverageUnit[] = doc.map((d) => {
    const r = recBy.get(key(d));
    const rc = Math.max(r?.credit ?? 0, d.credit); // the page is part of the record: record credit is never below it
    return {
      requirementId: d.requirementId, requirement: d.requirement, category: d.category, unit: d.unit, constraint: d.constraint,
      weight: d.weight, documentCredit: d.credit, recordCredit: rc, documentLevel: d.level, recordLevel: (r && r.credit >= d.credit ? r.level : d.level) ?? null,
      class: classify(d.credit, rc, (r && r.credit >= d.credit ? r.level : d.level) ?? null, rubric.credit.direct), duplicateOf: d.duplicateOf,
      ...(rc <= 0 && (d.unverified?.length || r?.unverified?.length) ? { needsCheck: true } : {}),
    };
  });
  const counted = units.filter((u) => !u.duplicateOf && u.weight > 0);
  const W = counted.reduce((s, u) => s + u.weight, 0);
  if (!W) return { rubric: rubric.id, document: null, record: null, unknownShare: null, documentOfAssessed: null, recoverable: null, theoreticalRange: null, classes: Object.fromEntries(COVERAGE_CLASSES.map((c) => [c, { units: 0, weightShare: 0 }])) as QualificationCoverage["classes"], units };
  const sum = (f: (u: CoverageUnit) => number, xs = counted) => xs.reduce((s, u) => s + u.weight * f(u), 0);
  const unknownW = counted.filter((u) => u.recordCredit <= 0).reduce((s, u) => s + u.weight, 0);
  const document = (100 * sum((u) => u.documentCredit)) / W;
  const record = (100 * sum((u) => u.recordCredit)) / W;
  const assessedW = W - unknownW;
  return {
    rubric: rubric.id,
    document: round(document), record: round(record), unknownShare: round(unknownW / W, 2),
    documentOfAssessed: assessedW > 0 ? round((100 * sum((u) => u.documentCredit)) / assessedW) : null,
    recoverable: round(record - document),
    theoreticalRange: [round(document), round(document + (100 * unknownW) / W)],
    classes: Object.fromEntries(COVERAGE_CLASSES.map((c) => { const xs = counted.filter((u) => u.class === c); return [c, { units: xs.length, weightShare: round(xs.reduce((s, u) => s + u.weight, 0) / W, 3) }]; })) as QualificationCoverage["classes"],
    units,
  };
}

/**
 * The record side depends only on the interpretation, the evidence, the rubric and the header, never on the page: memoized
 * per process so a view or a reassessment pays for it once (it scores the whole record, the slow half).
 */
const recordMemo = new Map<string, DecompositionRow[]>();
const RECORD_MEMO_MAX = 32;
function recordDecomposition(input: AtsInput & { evidence: Evidence }, context: AtsContext, rubric: QualRubric): DecompositionRow[] {
  // The interpretation's requirements are part of the key: two contexts sharing a key but not requirements (synthetic
  // fixtures, an interpretation re-validated in place) must never share a record decomposition.
  const reqs = createHash("sha256").update(JSON.stringify(context.requirements)).digest("hex").slice(0, 16);
  const k = JSON.stringify([context.key, context.createdAt, reqs, input.evidence.hash, rubric.id, input.job.hash, input.content.header, input.content.pageLimit]);
  const hit = recordMemo.get(k);
  if (hit) return hit;
  const r = contextualAtsV2({ ...input, content: recordDocument(input.evidence, input.content), file: null }, context, rubric);
  const dec = r.qualification.status === "assessed" ? r.qualification.decomposition ?? [] : [];
  if (recordMemo.size >= RECORD_MEMO_MAX) recordMemo.delete(recordMemo.keys().next().value!);
  recordMemo.set(k, dec);
  return dec;
}

/** Document report (unchanged contract) plus the record coverage, from one interpretation and one rubric. */
export function qualificationCoverage(input: AtsInput, context: AtsContext, rubric: QualRubric = QUALIFICATION_RUBRIC): { report: ContextualReportV2; coverage: QualificationCoverage | null } {
  const report = contextualAtsV2(input, context, rubric);
  if (!input.evidence || report.qualification.status !== "assessed") return { report, coverage: null };
  const dec = report.qualification.decomposition ?? [];
  const recDec = recordDecomposition(input as AtsInput & { evidence: Evidence }, context, rubric);
  return { report, coverage: coverageOf(dec, recDec, rubric) };
}

// ---------------------------------------------------------------------------
// M18C.3 — Evidence Utilization Diagnostic (reuses QualificationCoverage)
// ---------------------------------------------------------------------------

export interface EvidenceUtilizationDiagnostic {
  /** Supported coverage in the master record (0-100); estimated ceiling, not proven 1-page maximum. */
  supportedRecordCoverage: number | null;
  /** Coverage demonstrated by the actual résumé (0-100). */
  demonstratedDocumentCoverage: number | null;
  /**
   * Document / Record utilization ratio (0-1), or null when supportedRecordCoverage is 0 or unavailable.
   * Under one-page constraints, values < 1.0 can be legitimate when low-value evidence is intentionally omitted.
   */
  utilizationRatio: number | null;
  ceilingKind: "estimated_record_ceiling";
  pageConstrained: boolean;
  /** Supported units completely absent from the résumé (documentCredit === 0, recordCredit > 0). */
  omittedSupportedUnits: CoverageUnit[];
  /** Units present on the résumé but weaker than the record or only claimed/partial. */
  weaklyExpressedUnits: CoverageUnit[];
  /** Units with no evidence anywhere in the record (knowledge gap, not proof of absence). */
  genuineOrUnverifiedGaps: CoverageUnit[];
  note: string;
}

/**
 * Derives the M18C.3 evidence utilization diagnostic directly from `QualificationCoverage`
 * without introducing a separate scoring engine.
 */
export function evidenceUtilization(
  coverage: QualificationCoverage,
  opts: { pageConstrained?: boolean } = {},
): EvidenceUtilizationDiagnostic {
  const pageConstrained = opts.pageConstrained ?? true;
  const active = coverage.units.filter((u) => !u.duplicateOf && u.weight > 0);
  const omittedSupportedUnits = active.filter((u) => u.class === "document_gap" && u.documentCredit <= 0);
  const weaklyExpressedUnits = active.filter(
    (u) => (u.class === "document_gap" && u.documentCredit > 0) || u.class === "claimed_only" || u.class === "partial",
  );
  const genuineOrUnverifiedGaps = active.filter((u) => u.class === "unknown");
  const rec = coverage.record;
  const doc = coverage.document;
  const utilizationRatio = rec !== null && doc !== null && rec > 0 ? Math.min(1, Math.round((doc / rec) * 1000) / 1000) : null;
  const note = rec === null || rec <= 0
    ? "No supported record coverage was measured for this posting; utilization ratio is not applicable."
    : pageConstrained
      ? "Record coverage is an estimated theoretical ceiling across all eligible evidence, not a proven one-page maximum; omitting low-value evidence is legitimate."
      : "Compares demonstrated document coverage against estimated record coverage across all eligible evidence.";
  return {
    supportedRecordCoverage: rec,
    demonstratedDocumentCoverage: doc,
    utilizationRatio,
    ceilingKind: "estimated_record_ceiling",
    pageConstrained,
    omittedSupportedUnits,
    weaklyExpressedUnits,
    genuineOrUnverifiedGaps,
    note,
  };
}
