/**
 * M16F extraction contract. The model returns ONLY these shapes; everything it returns is untrusted until
 * `validate.ts` has checked it against the exact source set that was sent. The schema deliberately has no
 * ownership, involvement or approval fields: extraction never decides who did the work (that is M16G).
 */
import { z } from "zod";
import { competencyIds } from "../profile/competencies";

/** Bump when the prompt wording or the output schema changes: both are part of every cache key. */
export const PROMPT_VERSION = 1;
export const SCHEMA_VERSION = 1;

export const Ref = z.object({
  path: z.string().min(1).max(400),
  lineStart: z.number().int().min(1).max(1_000_000).optional(),
  lineEnd: z.number().int().min(1).max(1_000_000).optional(),
  /** Short verbatim excerpt; when present it must occur in the cited file. */
  quote: z.string().max(240).optional(),
});
export type Ref = z.infer<typeof Ref>;

/** observed = visible in the cited code/config; documented = stated in docs/comments; inferred = the model's own conclusion. */
export const FactBasis = z.enum(["observed", "documented", "inferred"]);
export const Fact = z.object({ statement: z.string().min(3).max(300), basis: FactBasis, refs: z.array(Ref).max(4) });
export type Fact = z.infer<typeof Fact>;

export const Technology = z.object({ name: z.string().min(1).max(60), role: z.enum(["language", "framework", "library", "tool", "hardware", "platform", "protocol"]), refs: z.array(Ref).max(3) });
export const CompetencyClaim = z.object({ id: z.string().max(60), rationale: z.string().max(200) });
export const MetricClaim = z.object({
  name: z.string().min(1).max(80), unit: z.string().max(24),
  /** Exactly as written in the source, e.g. "~2-3 GB to 600 MB". */
  originalText: z.string().min(1).max(120),
  context: z.string().max(200).optional(),
  ref: Ref,
});
export const ValidationClaim = z.object({
  method: z.string().min(3).max(240),
  /** recorded = a result artefact is cited; present = test/benchmark code exists; none = nothing runs it. */
  executed: z.enum(["recorded", "present", "none"]),
  refs: z.array(Ref).max(4),
});

export const IMPLEMENTATION = ["implemented", "experimental", "planned", "documented_only"] as const;
export const Proposal = z.object({
  title: z.string().min(5).max(120),
  problem: z.string().max(400).nullable(),
  implementation: z.string().min(20).max(500),
  decisions: z.array(z.string().max(200)).max(4),
  technologies: z.array(Technology).max(12),
  competencies: z.array(CompetencyClaim).max(5),
  outcome: z.string().max(300).nullable(),
  validation: ValidationClaim.nullable(),
  metrics: z.array(MetricClaim).max(4),
  status: z.enum(IMPLEMENTATION),
  facts: z.array(Fact).max(10),
  refs: z.array(Ref).min(1).max(8),
  limitations: z.array(z.string().max(200)).max(5),
  confidence: z.number().min(0).max(1),
});
export type Proposal = z.infer<typeof Proposal>;

const Item = z.object({ text: z.string().min(3).max(240), refs: z.array(Ref).max(3) });
export const SubsystemOutput = z.object({
  understanding: z.object({
    summary: z.string().max(500),
    responsibilities: z.array(Item).max(6),
    interfaces: z.array(Item).max(6),
    mechanisms: z.array(Item).max(6),
    dependencies: z.array(z.string().max(120)).max(10),
  }),
  contributions: z.array(Proposal).max(5),
});
export type SubsystemOutput = z.infer<typeof SubsystemOutput>;

export const OverviewOutput = z.object({
  purpose: z.string().max(400),
  architecture: z.string().max(600),
  components: z.array(z.object({ name: z.string().max(80), role: z.string().max(240), subsystem: z.string().max(120).nullable(), refs: z.array(Ref).max(3) })).max(12),
  limitations: z.array(z.string().max(200)).max(5),
});
export type OverviewOutput = z.infer<typeof OverviewOutput>;

export { competencyIds };

/** Why something the model said was not accepted. Counted in the benchmark report. */
export type RejectionCode =
  | "ref_path_unknown" | "ref_lines_out_of_range" | "quote_not_found" | "no_valid_refs" | "metric_unsupported" | "technology_not_in_source"
  | "competency_unknown" | "competency_dependency_only" | "inference_separated" | "implementation_not_evidenced" | "validation_not_recorded"
  | "trivial" | "duplicate_merged" | "over_cap";
export interface Rejection { code: RejectionCode; where: string; detail: string }

export type EvidenceClass = "implementation" | "test" | "benchmark" | "documentation" | "manifest" | "build" | "result" | "other";
export interface ValidRef { path: string; blobSha: string; lineStart: number | null; lineEnd: number | null; evidence: EvidenceClass }

export interface ValidMetric {
  name: string; unit: string; originalText: string; context: string | null; qualifier: "exact" | "approx" | "at_least" | "at_most" | "range";
  low: number | null; high: number | null;
  /** recorded = cited file is a result artefact; documented = stated in prose (README, comments); neither is independent verification. */
  provenance: "recorded" | "documented"; ref: ValidRef;
}
export interface ValidTechnology { name: string; role: string; /** used_in_source = named in implementation code; otherwise only declared or documented (never skill evidence). */ evidence: "used_in_source" | "declared_only" | "documented_only"; refs: ValidRef[] }

export interface ValidProposal {
  title: string; problem: string | null; implementation: string; decisions: string[]; technologies: ValidTechnology[];
  competencies: { id: string; rationale: string }[]; outcome: string | null;
  validation: { method: string; executed: "recorded" | "present" | "none"; refs: ValidRef[] } | null;
  metrics: ValidMetric[]; status: (typeof IMPLEMENTATION)[number];
  /** Facts the cited source supports (observed or documented). */
  facts: { statement: string; basis: "observed" | "documented"; refs: ValidRef[] }[];
  /** Model conclusions and anything unsupported. NEVER résumé-eligible; shown to the owner as context only. */
  inferences: string[];
  refs: ValidRef[]; limitations: string[]; confidence: number;
  subsystem: string; proposalKey: string;
}
