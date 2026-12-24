/**
 * Contextual ATS (M13A): hybrid interpretation and deterministic scoring.
 *
 * One model call interprets the posting (requirements, importance, alternatives,
 * unknown or emerging technologies, years, seniority) and relates each requirement
 * to the candidate's verified evidence (direct / contextual / transferable /
 * mention-only). Code then validates every claim the model made and does all the
 * scoring:
 *  - evidence aliases must exist; requirement text and terms must be grounded in the posting;
 *  - a "direct" match must contain a posting term literally, otherwise it is downgraded;
 *  - a claimed skill alone is a mention, never proficiency;
 *  - transferable experience never satisfies a credential or a mandatory requirement.
 *
 * Evidence boundary for credit: (1) master records → recommendations only;
 * (2) structured résumé content → evidence is "in the document"; (3) rendered,
 * extractable text → only this earns credit when a rendered file is available.
 *
 * Caching (document_checks, kind "alignment", provider intel:ats-context:<key>):
 * the interpretation is keyed by (user, job, model, prompt version) and the evidence
 * relationships by (interpretation, evidence hash). When only the evidence changed,
 * the stored requirements are reused and the model is asked for relationships only.
 * The document assessment is deterministic and recomputed (cheap) for every version.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import { z } from "zod";
import { resumeText, type ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import type { StudioProvider, Usage } from "../studio/providers";
import { structuredText } from "../profile/types";
import { atsCompatibility, type AtsCompatibilityReport, type AtsFinding, type AtsInput, type CategoryScore, type QualificationAssessment, type QualificationStatus } from "./ats-engine";
import { providerTag } from "./cache";
import { ATS_CATEGORIES, ATS_CONTEXT_RUBRIC, ATS_CONTEXT_RUBRIC_V2, INTEL_SCHEMA_VERSION, PROMPT_VERSIONS, PROMPT_VERSIONS_V3, QUALIFICATION_RUBRIC, type AtsCategory, type QualRubric, type ModelChoice, type ReviewEngine } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { classifyTerm, mentionsTerm, requirementConstraints, showsConstraint, substantiveTerms } from "./requirement-terms";
import { conceptIds, conceptName, isGeneralConcept, relatedTo, satisfiers, transfers } from "../ats/taxonomy";
import { standings, studyAsk, type EducationRecord, type Standing } from "../profile/standing";
import { isNamedTerm, requirementParts } from "./requirement-structure";
import { aggregateQualification, discoverability, shareEvidence, type DecompositionRow, type Discoverability, type QualGroup, type QualUnit, type UnitLevel } from "./qualification";
import { qualificationCoverage, type QualificationCoverage } from "./coverage";
import { TRUTH_RULES } from "./prompts";

// ---------------------------------------------------------------------------
// Model output
// ---------------------------------------------------------------------------

export const MATCH_LEVELS = ["direct", "contextual", "transferable", "mention_only"] as const;
export type MatchLevel = typeof MATCH_LEVELS[number];
export const REQ_KINDS = ["technology", "domain", "responsibility", "experience_years", "education", "certification", "seniority", "soft_skill", "eligibility", "other"] as const;
const CREDENTIAL_KINDS = new Set(["education", "certification", "experience_years", "eligibility"]);

export const atsContextSchema = z.object({
  roleSummary: z.string().max(400),
  requirements: z.array(z.object({
    id: z.string().max(8).describe("R1, R2, …"),
    text: z.string().max(300).describe("The requirement in the posting's own words (short quote or close paraphrase)"),
    importance: z.enum(["mandatory", "preferred", "context"]),
    kind: z.enum(REQ_KINDS),
    terms: z.array(z.string().max(60)).max(8).describe("Exact terms from the posting that a keyword search would use"),
    alternatives: z.array(z.array(z.string().max(60)).max(6)).max(4).describe('Groups where any one term satisfies the requirement, e.g. [["AWS","GCP","Azure"]]; [] if none'),
    years: z.number().min(0).max(40).nullable(),
    known: z.boolean().describe("false for a technology you do not recognize, an emerging tool or an employer-internal system"),
    matches: z.array(z.object({
      evidence: z.string().max(80).describe("An alias from <evidence>: A#, E#, or S:<claimed skill name>"),
      level: z.enum(MATCH_LEVELS),
      explanation: z.string().max(240),
      confidence: z.number().min(0).max(1),
    })).max(6),
    gap: z.string().max(240).nullable(),
    uncertainty: z.string().max(240).nullable(),
    action: z.string().max(240).nullable(),
  })).max(30),
});
export type AtsContextOutput = z.infer<typeof atsContextSchema>;

const ALT_GROUP_MAX = 6, ALT_GROUPS_MAX = 4;
/**
 * Lossless repair for the one limit Codex structured output cannot enforce here (`strictSchema` drops maxItems): an
 * `alternatives` group longer than 6 terms is split into consecutive groups of at most 6, keeping every term and its order.
 * Safe because every consumer reads alternatives as one flat union (`validateContext`, `qualify`, `matrixFromContext`).
 * When the split would exceed 4 groups the output is returned unchanged and fails validation as before (never truncated).
 * Affirm run 1, `ats:B`: `requirements.19.alternatives.0: Too big: expected array to have <=6 items`.
 */
export function normalizeAtsContextOutput(json: unknown): unknown {
  if (!json || typeof json !== "object" || !Array.isArray((json as { requirements?: unknown }).requirements)) return json;
  const out = json as { requirements: unknown[] };
  out.requirements = out.requirements.map((r) => {
    const alts = (r as { alternatives?: unknown })?.alternatives;
    if (!Array.isArray(alts) || !alts.every((g) => Array.isArray(g)) || !alts.some((g) => (g as unknown[]).length > ALT_GROUP_MAX)) return r;
    const groups = (alts as unknown[][]).flatMap((g) => Array.from({ length: Math.max(1, Math.ceil(g.length / ALT_GROUP_MAX)) }, (_, i) => g.slice(i * ALT_GROUP_MAX, (i + 1) * ALT_GROUP_MAX)));
    return groups.length <= ALT_GROUPS_MAX ? { ...(r as object), alternatives: groups } : r;
  });
  return out;
}

export const ATS_CONTEXT_SYSTEM = `You interpret a job posting for applicant-tracking (ATS) compatibility and relate each requirement to a candidate's verified evidence. Code validates and scores your output; be precise, not generous.
Requirements:
- List each distinct qualification once (R1, R2, …). importance: "mandatory" when stated as required / must / minimum; "preferred" for nice-to-have / bonus / plus / preferred; "context" for responsibilities that describe the work but are not qualifications. When unclear, choose "preferred" and say why in uncertainty.
- Do not limit yourself to well-known technologies: include unknown, emerging or employer-internal tools and set known=false. Never guess what an unknown tool is; say so in uncertainty.
- terms: the exact words from the posting a keyword search would use. "X or Y", "one of", "such as" lists are ONE requirement with alternatives, never separate requirements.
- years: the stated minimum years, else null. Seniority and education are requirements of their own kind.
Matches (cite only aliases that appear in <evidence>):
- direct: the evidence explicitly shows this exact technology, credential or activity.
- contextual: the evidence shows the same capability in substance without the exact term.
- transferable: a related but different skill or domain that would plausibly transfer. Never for credentials (degree, certification, years, work authorization).
- mention_only: only a claimed skill (S:) or a name in a technology list, with no accomplishment demonstrating it.
- Similar names are not matches (Java ≠ JavaScript, React ≠ React Native, C ≠ C#, "AI" in a course title ≠ ML engineering). Years come only from dated evidence; show the arithmetic.
- gap: what is missing when nothing supports the requirement, else null. action: one evidence-backed step (which alias to show, and where), else null. Never suggest claiming anything the evidence does not support.
${TRUTH_RULES}`;

export function atsContextPrompt(input: { evidenceText: string; posting: string; known?: KnownRequirement[] }): string {
  const known = input.known?.length
    ? `\n\n<known_requirements>\n${JSON.stringify(input.known)}\n</known_requirements>\n\nThe requirements were already interpreted: return exactly these requirements (same id, text, importance, kind, terms, alternatives, years, known) and produce only the matches, gap, uncertainty and action against the evidence above.`
    : "";
  return `<evidence>\n${input.evidenceText}\n</evidence>\n\n<job_posting>\n${input.posting.slice(0, 14000)}\n</job_posting>${known}\n\nRespond only with JSON matching the schema.`;
}

// ---------------------------------------------------------------------------
// Validated context (stored)
// ---------------------------------------------------------------------------

export type EvidenceRef = { type: "accomplishment" | "experience" | "skill"; id: string; label: string; text: string };
export interface ValidatedMatch {
  ref: EvidenceRef; level: MatchLevel; explanation: string; confidence: number; downgraded?: string;
  /** v2: which parts (facets) of a compound requirement this unit shows, each with a quote grounded in the unit's own text. */
  support?: { facet: number; quote: string }[];
}
export interface ValidatedRequirement {
  id: string; text: string; importance: "mandatory" | "preferred" | "context"; kind: typeof REQ_KINDS[number];
  terms: string[]; alternatives: string[][]; years: number | null; known: boolean;
  /** False when the requirement text could not be found in the posting (kept for display, never scored). */
  grounded: boolean;
  matches: ValidatedMatch[]; gap: string | null; uncertainty: string | null; action: string | null;
  /** v2: parts that must ALL be shown by one unit ("backend services", "in production", "at large scale"); [] = atomic. */
  facets?: string[];
  /** v2: where the requirement comes from (a stated qualification, a responsibility the hire must perform, background text). */
  derivedFrom?: "qualification" | "responsibility" | "background";
  /** v2.1: what kind of requirement this is for readiness (only a confirmed unmet eligibility requirement can block). */
  category?: ReqCategory;
  /** v2.1, eligibility only: the record explicitly contradicts it (a grounded quote from a resolved unit), else null = unknown. */
  confirmedUnmet?: { label: string; quote: string } | null;
}
export type KnownRequirement = Pick<ValidatedRequirement, "id" | "text" | "importance" | "kind" | "terms" | "alternatives" | "years" | "known" | "facets" | "derivedFrom" | "category">;
export interface AtsContext {
  version: string; interpretationKey: string; key: string;
  model: { provider: string; model: string; effort: string | null; label: string };
  roleSummary: string; requirements: ValidatedRequirement[];
  validation: { droppedMatches: number; downgraded: number; ungrounded: number; droppedTerms: number; droppedTitle?: number; droppedInference?: number };
  reusedInterpretation: boolean;
  createdAt: string;
}

// Keeps "+", "#" and inner dots (C++, C#, Node.js); a sentence-ending dot is punctuation.
const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}+#.]+/gu, " ").replace(/\.(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\./gu, " ").replace(/\s+/g, " ").trim()} `;
/** Word-bounded literal containment on normalized text ("c++", "node.js" survive). */
export const containsTerm = (haystack: string, term: string) => { const t = norm(term).trim(); return t.length > 0 && norm(haystack).includes(` ${t} `); };
const STOP = new Set(["and", "the", "with", "for", "you", "our", "are", "will", "have", "has", "from", "that", "this", "your", "experience", "years", "year", "or", "of", "in", "to", "a", "an", "on", "as", "be", "is", "at", "by", "using", "such", "strong", "ability", "knowledge", "plus", "preferred", "required"]);
const words = (s: string) => norm(s).trim().split(" ").filter((w) => w.length >= 3 && !STOP.has(w));

/** Contextual ATS version: v1 (ats-context-v1, review engine v2) or v2 (ats-context-v2, review engine v3). */
export type AtsContextVersion = "v1" | "v2";
export const atsVersionFor = (engine: ReviewEngine): AtsContextVersion => (engine === "v3" ? "v2" : "v1");
const PROMPT_OF: Record<AtsContextVersion, string> = { v1: PROMPT_VERSIONS.atsContext, v2: PROMPT_VERSIONS_V3.atsContext };
const RUBRIC_OF: Record<AtsContextVersion, string> = { v1: ATS_CONTEXT_RUBRIC.id, v2: ATS_CONTEXT_RUBRIC_V2.id };
export const isV2Context = (c: Pick<AtsContext, "version">) => c.version === PROMPT_VERSIONS_V3.atsContext;

export function interpretationKey(i: { userId: string; jobHash: string; model: Pick<ModelChoice, "provider" | "model" | "effort">; ats?: AtsContextVersion }): string {
  const v = i.ats ?? "v1";
  return createHash("sha256").update(JSON.stringify(["ats-interp", INTEL_SCHEMA_VERSION, i.userId, i.jobHash, i.model.provider, i.model.model, i.model.effort, PROMPT_OF[v], RUBRIC_OF[v]])).digest("hex").slice(0, 32);
}
export const contextKey = (interpKey: string, evidenceHash: string) => createHash("sha256").update(JSON.stringify(["ats-rel", interpKey, evidenceHash])).digest("hex").slice(0, 32);

function resolveRef(alias: string, toId: Map<string, string>, evidence: Evidence): EvidenceRef | null {
  const a = alias.trim();
  if (/^S:/i.test(a)) {
    const name = a.slice(2).trim().toLowerCase();
    const s = evidence.skills.find((x) => x.name.toLowerCase() === name && ["user_confirmed", "document_supported", "project_supported"].includes(x.verification));
    return s ? { type: "skill", id: s.skillId, label: s.name, text: s.name } : null;
  }
  const id = toId.get(a.toUpperCase());
  if (!id) return null;
  for (const x of evidence.experiences) {
    if (x.id === id) return { type: "experience", id, label: x.role || x.title, text: [x.role, x.title, x.organization, x.description, x.technologies.join(", "), ...x.accomplishments.filter((y) => !y.archived).map((y) => y.text)].join(" ") };
    const acc = x.accomplishments.find((y) => y.id === id);
    if (acc) return { type: "accomplishment", id, label: `${acc.text.slice(0, 90)} (${x.role || x.title})`, text: `${acc.text} ${x.technologies.join(", ")}${acc.structured ? ` ${structuredText(acc.structured)}` : ""}` };
  }
  return null;
}

/** Deterministic validation of the model's interpretation against the posting and the evidence. */
export function validateContext(raw: AtsContextOutput, opts: { posting: string; toId: Map<string, string>; evidence: Evidence; known?: KnownRequirement[] }): Omit<AtsContext, "version" | "interpretationKey" | "key" | "model" | "createdAt" | "reusedInterpretation"> {
  const posting = norm(opts.posting);
  const postingWords = new Set(words(opts.posting));
  const v = { droppedMatches: 0, downgraded: 0, ungrounded: 0, droppedTerms: 0 };
  const knownById = new Map((opts.known ?? []).map((k) => [k.id, k]));
  const seen = new Set<string>();
  const requirements: ValidatedRequirement[] = [];
  for (const r0 of raw.requirements) {
    const fixed = knownById.get(r0.id);
    if (opts.known && !fixed) continue; // relationships-only call: no new requirements
    const r = fixed ? { ...r0, ...fixed } : r0;
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const inPosting = (t: string) => posting.includes(` ${norm(t).trim()} `);
    const terms = r.terms.filter((t) => { const ok = inPosting(t); if (!ok) v.droppedTerms++; return ok; });
    const alternatives = r.alternatives.map((g) => g.filter((t) => { const ok = inPosting(t); if (!ok) v.droppedTerms++; return ok; })).filter((g) => g.length);
    const w = words(r.text);
    const grounded = terms.length > 0 || alternatives.length > 0 || (w.length > 0 && w.filter((x) => postingWords.has(x)).length / w.length >= 0.5);
    if (!grounded) v.ungrounded++;
    // Only substantive terms can prove a literal match ("developing" or "at scale" alone never does; lib/intelligence/requirement-terms.ts).
    const literal = substantiveTerms([...terms, ...alternatives.flat()]);
    const matches: ValidatedMatch[] = [];
    for (const m of r.matches) {
      const ref = resolveRef(m.evidence, opts.toId, opts.evidence);
      if (!ref) { v.droppedMatches++; continue; }
      let level: MatchLevel = m.level;
      let downgraded: string | undefined;
      if (level === "transferable" && (CREDENTIAL_KINDS.has(r.kind))) { v.droppedMatches++; continue; }
      if (ref.type === "skill" && level !== "mention_only") { level = "mention_only"; downgraded = "a claimed skill alone is a mention, not demonstrated proficiency"; v.downgraded++; }
      else if (level === "direct" && literal.length && !literal.some((t) => mentionsTerm(ref.text, t))) { level = "contextual"; downgraded = "the evidence does not contain the posting's term literally"; v.downgraded++; }
      matches.push({ ref, level, explanation: m.explanation, confidence: Math.max(0, Math.min(1, m.confidence)), ...(downgraded ? { downgraded } : {}) });
    }
    requirements.push({ id: r.id, text: r.text, importance: r.importance, kind: r.kind, terms, alternatives, years: r.years, known: r.known, grounded, matches, gap: r.gap, uncertainty: r.uncertainty, action: r.action });
  }
  return { roleSummary: raw.roleSummary, requirements, validation: v };
}

export const knownRequirements = (c: AtsContext): KnownRequirement[] =>
  c.requirements.map(({ id, text, importance, kind, terms, alternatives, years, known, facets, derivedFrom, category }) => ({ id, text, importance, kind, terms, alternatives, years, known, ...(facets ? { facets } : {}), ...(derivedFrom ? { derivedFrom } : {}), ...(category ? { category } : {}) }));

// ---------------------------------------------------------------------------
// Running and caching
// ---------------------------------------------------------------------------

export const postingText = (job: Pick<JobContext, "title" | "description" | "qualifications" | "responsibilities">) =>
  [job.title, job.description, ...(job.responsibilities ?? []).map((x) => `- ${x}`), ...job.qualifications.map((q) => `- ${q}`)].join("\n");

/** The evidence pack the contextual ATS reads (the same aliases the combined critique uses for its ATS block). */
/**
 * Evaluation time of the ATS evidence pack: the start of the UTC month. Recency only orders and labels the pack, so a
 * day-level clock made the request (and its hash) change every day with no material input change; a month bucket keeps
 * requests reproducible and still lets recency move as records age. The context's cache key never depended on it.
 */
export const atsEvaluationTime = (now: Date = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export const atsEvidencePack = (evidence: Evidence, job: JobContext, now?: Date) => evidencePack(evidence, interpretJob(job), postingText(job), { maxProjects: 40, now: atsEvaluationTime(now) });

export async function runAtsContext(input: {
  provider: StudioProvider; choice: ModelChoice; userId: string; evidence: Evidence; job: JobContext;
  reuse?: AtsContext | null; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; now?: Date;
  /** Default v1 (unchanged). */ ats?: AtsContextVersion;
}): Promise<{ ok: true; context: AtsContext; usage: Usage } | { ok: false; error: string; usage: Usage | null; cancelled?: boolean }> {
  const v = input.ats ?? "v1";
  const posting = postingText(input.job);
  const pack = atsEvidencePack(input.evidence, input.job, input.now);
  const known = input.reuse ? knownRequirements(input.reuse) : undefined;
  const r = v === "v2"
    ? await input.provider.generate({ system: ATS_CONTEXT_SYSTEM_V2, prompt: atsContextPrompt({ evidenceText: pack.text, posting, known }), schema: atsContextSchemaV2, normalize: normalizeAtsContextOutput, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined })
    : await input.provider.generate({ system: ATS_CONTEXT_SYSTEM, prompt: atsContextPrompt({ evidenceText: pack.text, posting, known }), schema: atsContextSchema, normalize: normalizeAtsContextOutput, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  if (!r.ok) return { ok: false, error: r.error, usage: r.usage, cancelled: r.cancelled };
  return { ok: true, usage: r.usage, context: buildContext(r.value as AtsContextOutput | AtsContextOutputV2, { userId: input.userId, job: input.job, evidence: input.evidence, choice: input.choice, toId: pack.aliases.toId, known, ats: v, now: input.now }) };
}

/** Validated, keyed context from a model output (separate ATS call, or the combined critique's ATS block). */
export function buildContext(raw: AtsContextOutput | AtsContextOutputV2, o: { userId: string; job: JobContext; evidence: Evidence; choice: ModelChoice; toId: Map<string, string>; known?: KnownRequirement[]; ats: AtsContextVersion; now?: Date }): AtsContext {
  const posting = postingText(o.job);
  const ik = interpretationKey({ userId: o.userId, jobHash: o.job.hash, model: o.choice, ats: o.ats });
  const validated = o.ats === "v2"
    ? validateContextV2(raw as AtsContextOutputV2, { posting, toId: o.toId, evidence: o.evidence, known: o.known, jobTitle: o.job.title })
    : validateContext(raw as AtsContextOutput, { posting, toId: o.toId, evidence: o.evidence, known: o.known });
  return { version: PROMPT_OF[o.ats], interpretationKey: ik, key: contextKey(ik, o.evidence.hash), model: { provider: o.choice.provider, model: o.choice.model, effort: o.choice.effort, label: o.choice.label }, ...validated, reusedInterpretation: !!o.known, createdAt: (o.now ?? new Date()).toISOString() };
}

type Db = Pick<PrismaClient, "documentCheck">;
// artifact_kind is CHECK-constrained to resume|cover_letter (no migration): the interpretation scores résumés.
// artifact_id "job:<jobId>" keeps it apart from any version's own rows.
const ROW = { kind: "alignment", artifactKind: "resume" } as const;

/** The stored context for these inputs, and (when only the evidence changed) a reusable interpretation. */
export async function findAtsContext(db: Db, i: { userId: string; jobHash: string; evidenceHash: string; model: Pick<ModelChoice, "provider" | "model" | "effort">; ats?: AtsContextVersion }): Promise<{ exact: AtsContext | null; interpretation: AtsContext | null }> {
  const ik = interpretationKey(i);
  const key = contextKey(ik, i.evidenceHash);
  const rows = await db.documentCheck.findMany({ where: { userId: i.userId, kind: ROW.kind, jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, take: 20, select: { provider: true, result: true } });
  const all = rows.map((r) => r.result as unknown as AtsContext).filter((c) => c?.interpretationKey === ik);
  return { exact: all.find((c) => c.key === key) ?? null, interpretation: all[0] ?? null };
}

/** The newest stored interpretation of this exact posting, whatever model or evidence it was made with. Its requirements hold; its links may not. */
export async function newestInterpretation(db: Db, i: { userId: string; jobHash: string }): Promise<AtsContext | null> {
  const row = await db.documentCheck.findFirst({ where: { userId: i.userId, kind: ROW.kind, jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, select: { result: true } });
  const c = row?.result as unknown as AtsContext | undefined;
  return c?.requirements?.length ? c : null;
}

/** The newest validated context for this job and evidence (any model): what the Studio view scores with. */
export async function latestAtsContext(db: Db, i: { userId: string; jobHash: string; evidenceHash: string; ats?: AtsContextVersion }): Promise<AtsContext | null> {
  const rows = await db.documentCheck.findMany({ where: { userId: i.userId, kind: ROW.kind, jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, take: 20, select: { result: true } });
  // Only contexts of the requested version (an engine never scores with the other engine's interpretation).
  const want = PROMPT_OF[i.ats ?? "v1"];
  const all = rows.map((r) => r.result as unknown as AtsContext).filter((c) => (c?.version ?? PROMPT_VERSIONS.atsContext) === want);
  // The key binds the evidence hash; recompute it rather than trusting a stored field.
  return all.find((c) => c?.interpretationKey && contextKey(c.interpretationKey, i.evidenceHash) === c.key) ?? null;
}

export async function saveAtsContext(db: Db, i: { userId: string; applicationId: string; jobId: string; jobHash: string; context: AtsContext }) {
  const where = { artifactId: `job:${i.jobId}`, kind: ROW.kind, provider: providerTag("ats-context", i.context.key), jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION };
  await db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: i.userId, applicationId: i.applicationId, artifactKind: ROW.artifactKind, result: i.context as unknown as object }, update: {} });
}

// ---------------------------------------------------------------------------
// Deterministic document assessment
// ---------------------------------------------------------------------------

export const ATS_CONTEXT_NOTE = "Contextual ATS compatibility: requirements interpreted by AI and validated by code, scored only on evidence that is in this résumé and readable in its file. A local assessment, not any employer's ATS result; not comparable with earlier (ats-compat-v1) scores.";

export interface ContextualQualification extends QualificationAssessment {
  level: MatchLevel | null; known: boolean; uncertainty: string | null; action: string | null; terms: string[]; alternatives: string[][];
  /** Matched evidence in the résumé data but not in the rendered file's text (no credit). */
  hidden: string[];
}
export interface ContextualReport extends AtsCompatibilityReport {
  contextual: {
    key: string; model: string; roleSummary: string; reusedInterpretation: boolean;
    validation: AtsContext["validation"]; requirements: ContextualQualification[];
    unknownTechnologies: string[]; ungrounded: string[];
  };
}

const C = ATS_CONTEXT_RUBRIC.credit;
const pct = (n: number) => Math.round(n * 100);
const tokenCoverage = (text: string, visible: Set<string>) => { const w = words(text); return w.length ? w.filter((x) => visible.has(x)).length / w.length : 1; };

export function contextualAts(input: AtsInput, context: AtsContext): ContextualReport {
  // A v2 interpretation is always scored by the v2 rules (facets, clause retention), whoever asks.
  if (isV2Context(context)) return contextualAtsV2(input, context);
  const base = atsCompatibility(input);
  const content: ResumeContent = input.content;
  const file = input.file ?? null;
  const visibleText = file?.text ?? resumeText(content);
  const visibleWords = new Set(words(visibleText));
  const bulletsBySource = new Map<string, string[]>();
  for (const e of content.entries) for (const b of e.bullets) for (const s of b.sourceIds) bulletsBySource.set(s, [...(bulletsBySource.get(s) ?? []), b.text]);
  const entriesByExp = new Map(content.entries.filter((e) => e.experienceId).map((e) => [e.experienceId!, e]));
  const skillItems = content.skills.flatMap((g) => g.items.map((x) => x.toLowerCase()));

  /** Where a matched piece of evidence is: in the document's data, and readable in its file. */
  const locate = (ref: EvidenceRef): { inDoc: boolean; texts: string[] } => {
    if (ref.type === "accomplishment") { const t = bulletsBySource.get(ref.id) ?? []; return { inDoc: t.length > 0, texts: t }; }
    if (ref.type === "experience") { const e = entriesByExp.get(ref.id); return { inDoc: !!e, texts: e ? [e.title, e.organization, e.technologies ?? "", ...e.bullets.map((b) => b.text)].filter(Boolean) : [] }; }
    const hit = skillItems.includes(ref.label.toLowerCase());
    return { inDoc: hit, texts: hit ? [ref.label] : [] };
  };
  const readable = (texts: string[]) => !file || texts.some((t) => tokenCoverage(t, visibleWords) >= 0.85);

  const meta = new Map<string, { credit: number; grounded: boolean }>();
  const requirements: ContextualQualification[] = context.requirements.map((r) => {
    const literal = substantiveTerms([...r.terms, ...r.alternatives.flat()]);
    let credit = 0; let level: MatchLevel | null = null; const shown: string[] = []; const master: string[] = []; const hidden: string[] = []; let conf = 0;
    for (const m of r.matches) {
      const where = locate(m.ref);
      if (!where.inDoc) { if (m.level !== "mention_only") master.push(m.ref.label); continue; }
      if (!readable(where.texts)) { hidden.push(m.ref.label); continue; }
      // In the document: a "direct" match whose term was rewritten away counts as contextual.
      let lv = m.level;
      if (lv === "direct" && literal.length && !where.texts.some((t) => literal.some((x) => mentionsTerm(t, x)))) lv = "contextual";
      const c = lv === "transferable" && r.importance === "mandatory" ? 0 : C[lv];
      shown.push(`${m.ref.label} — ${lv.replace("_", " ")}`);
      if (c > credit) { credit = c; level = lv; conf = m.confidence; }
    }
    const transferableOnly = credit === 0 && r.matches.some((m) => m.level === "transferable");
    const status: QualificationStatus = credit >= 0.75 ? "satisfied" : credit > 0 ? "partially_satisfied" : master.length ? "not_demonstrated" : "unsupported";
    const explanation = [
      r.matches.find((m) => m.level === level)?.explanation ?? "",
      transferableOnly && r.importance === "mandatory" ? "Transferable experience does not satisfy a mandatory requirement." : "",
      r.gap && status === "unsupported" ? `Gap: ${r.gap}` : "",
      hidden.length ? `In the résumé data but not readable in the rendered file: ${hidden.join("; ")}.` : "",
    ].filter(Boolean).join(" ");
    meta.set(r.id, { credit, grounded: r.grounded });
    return {
      id: r.id, text: r.text, importance: r.importance === "mandatory" ? "required" : r.importance === "preferred" ? "preferred" : "context",
      kind: r.kind, status, claimedWithoutEvidence: false, resumeEvidence: shown, masterEvidence: master,
      explanation: explanation || (r.uncertainty ?? ""), confidence: conf || (r.matches.length ? 0.5 : 0.7),
      level, known: r.known, uncertainty: r.uncertainty, action: r.action, terms: r.terms, alternatives: r.alternatives, hidden,
    };
  });
  const creditOf = (q: ContextualQualification) => meta.get(q.id)?.credit ?? 0;
  const groundedOf = (q: ContextualQualification) => meta.get(q.id)?.grounded ?? false;

  const scored = (pred: (q: ContextualQualification) => boolean) => requirements.filter((q) => groundedOf(q) && q.kind !== "eligibility" && pred(q));
  const avgCredit = (xs: ContextualQualification[]) => (xs.length ? pct(xs.reduce((s, q) => s + creditOf(q), 0) / xs.length) : null);
  const mand = scored((q) => q.importance === "required");
  const tech = scored((q) => q.importance === "preferred" && q.kind === "technology");
  const pref = scored((q) => q.importance === "preferred" && q.kind !== "technology");
  // Terminology counts only searchable substantive terms (a posting's "developing" or "at scale" is not a keyword anyone searches for alone).
  const searchable = (q: ContextualQualification) => substantiveTerms([...q.terms, ...q.alternatives.flat()]);
  const termReqs = scored((q) => q.importance !== "context" && searchable(q).length > 0);
  const termHit = (q: ContextualQualification) => searchable(q).some((t) => containsTerm(visibleText, t));
  const W = ATS_CONTEXT_RUBRIC.weights, L = ATS_CONTEXT_RUBRIC.labels;
  const structureScore = (() => { const xs = [base.categories.structure.score, base.categories.experienceEducation.score].filter((x): x is number => x !== null); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null; })();
  const cat = (k: AtsCategory, score: number | null, detail: string, basis?: string): CategoryScore => ({ score, weight: W[k], label: L[k], detail, ...(basis ? { basis } : {}) });
  const count = (xs: { status: QualificationStatus }[], s: QualificationStatus) => xs.filter((q) => q.status === s).length;
  const where = file ? "readable in the rendered file" : "in the structured résumé content (no rendered file yet)";
  const categories: Record<AtsCategory, CategoryScore> = {
    mandatory: cat("mandatory", avgCredit(mand), mand.length ? `${count(mand, "satisfied")} of ${mand.length} shown ${where}, ${count(mand, "partially_satisfied")} partly; transferable experience earns no credit here.` : "No mandatory requirements identified."),
    skills: cat("skills", avgCredit(tech), tech.length ? `${count(tech, "satisfied")} of ${tech.length} preferred technologies demonstrated (direct or equivalent work); listing a skill without evidence is a mention only.` : "No non-mandatory technology requirements identified."),
    preferred: cat("preferred", avgCredit(pref), pref.length ? `${count(pref, "satisfied")} of ${pref.length} satisfied, ${count(pref, "partially_satisfied")} partly (transferable experience counts partly).` : "No other preferred qualifications identified."),
    parsing: { ...base.categories.parsing, weight: W.parsing, label: L.parsing },
    terminology: cat("terminology", termReqs.length ? pct(termReqs.filter(termHit).length / termReqs.length) : null, termReqs.length ? `${termReqs.filter(termHit).length} of ${termReqs.length} requirements use the posting's exact wording somewhere ${file ? "in the file's text" : "in the résumé"} (alternatives count once; repetition adds nothing).` : "The posting names no searchable terms."),
    structure: cat("structure", structureScore, `Section structure plus recognition of titles, employers, dates and education (${base.categories.structure.detail})`),
    experienceEducation: cat("experienceEducation", null, "Folded into Structure and recognition in this rubric."),
  };
  const live = ATS_CATEGORIES.filter((k) => categories[k].score !== null && categories[k].weight > 0);
  const known = categories.mandatory.score !== null || categories.skills.score !== null || categories.preferred.score !== null;
  const score = live.length && known ? Math.round(live.reduce((s, k) => s + categories[k].score! * categories[k].weight, 0) / live.reduce((s, k) => s + categories[k].weight, 0)) : null;

  const pub = requirements;
  const mandatory = pub.filter((q) => q.importance === "required" && q.kind !== "eligibility");
  const preferred = pub.filter((q) => q.importance === "preferred" && q.kind !== "eligibility");
  const eligibility = pub.filter((q) => q.kind === "eligibility");
  const missingSupported = pub.filter((q) => q.status === "not_demonstrated" && q.importance !== "context");
  const genuineGaps = pub.filter((q) => q.status === "unsupported" && q.importance !== "context" && q.kind !== "eligibility");

  const fid = (s: string) => `atsx-${s.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 48)}`;
  const findings: AtsFinding[] = base.findings.filter((f) => f.area === "parsing" || f.area === "integrity" || f.area === "structure" || f.area === "experienceEducation").map((f) => (f.area === "experienceEducation" ? { ...f, area: "structure" as const } : f));
  for (const q of pub.filter((x) => x.hidden.length)) findings.push({ id: fid(`hidden-${q.id}`), severity: "high", area: "parsing", title: "In your résumé data but not in the rendered file", detail: `${q.text}: ${q.hidden.join("; ")}`, action: "Check the template and format settings (for example, truncated technology lines); only text an ATS can read earns credit.", requirementId: q.id });
  for (const q of genuineGaps.filter((x) => x.importance === "required")) findings.push({ id: fid(`gap-${q.id}`), severity: "high", area: "mandatory", title: "Mandatory requirement your records do not support", detail: `${q.text}${q.explanation ? ` — ${q.explanation}` : ""}`, action: "Address it honestly elsewhere (for example, in the cover letter) or add real evidence to your master résumé; never claim it.", requirementId: q.id });
  for (const q of missingSupported) findings.push({ id: fid(`missing-${q.id}`), severity: q.importance === "required" ? "high" : "low", area: q.importance === "required" ? "mandatory" : "preferred", title: `${q.importance === "required" ? "Mandatory" : "Preferred"} qualification you have but do not show`, detail: q.text, action: q.action ?? `Show it where your records support it: ${q.masterEvidence.slice(0, 2).join(" / ")}`, requirementId: q.id, evidence: q.masterEvidence });
  for (const q of mandatory.filter((x) => x.status === "partially_satisfied")) findings.push({ id: fid(`partial-${q.id}`), severity: "medium", area: "mandatory", title: "Mandatory qualification only partly shown", detail: `${q.text} — ${q.explanation}`, action: q.action, requirementId: q.id });
  const missingTerms = requirements.filter((q) => groundedOf(q) && q.importance !== "context" && q.status !== "unsupported" && searchable(q).length && !termHit(q));
  if (missingTerms.length) findings.push({ id: fid("terms"), severity: "low", area: "terminology", title: "Posting terms not used", detail: missingTerms.slice(0, 6).map((q) => searchable(q)[0]).join(", "), action: "Where your evidence supports it, use the posting's exact term once in the bullet that demonstrates it; repetition adds nothing." });
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);

  const visibleTerms = [...new Set(termReqs.flatMap((q) => searchable(q).filter((t) => containsTerm(visibleText, t))))];
  const missingTermList = [...new Set(missingTerms.map((q) => searchable(q)[0]).filter(Boolean))] as string[];
  const unavailable = [...ATS_CATEGORIES.filter((k) => categories[k].score === null && categories[k].weight > 0).map((k) => L[k]), ...base.checks.filter((c) => c.status === "unavailable").map((c) => c.label)];
  return {
    ...base,
    rubric: { id: ATS_CONTEXT_RUBRIC.id, version: ATS_CONTEXT_RUBRIC.version }, score, categories,
    mandatory, preferred, eligibility, missingSupported, genuineGaps,
    keywords: { matched: visibleTerms, missing: missingTermList, unsupported: base.keywords.unsupported },
    findings: findings.slice(0, 30), unavailable,
    confidence: !mand.length && !tech.length && !pref.length ? "low" : file && context.validation.ungrounded === 0 ? "high" : "medium",
    versions: { ...base.versions, rubric: ATS_CONTEXT_RUBRIC.id, engine: `${base.versions.engine}+ctx:${context.key.slice(0, 8)}` },
    note: ATS_CONTEXT_NOTE,
    contextual: {
      key: context.key, model: context.model.label, roleSummary: context.roleSummary, reusedInterpretation: context.reusedInterpretation, validation: context.validation,
      requirements: pub, unknownTechnologies: context.requirements.filter((r) => !r.known).map((r) => r.terms[0] ?? r.text.slice(0, 40)),
      ungrounded: context.requirements.filter((r) => !r.grounded).map((r) => r.text),
    },
  };
}

// ---------------------------------------------------------------------------
// ats-context-v2 (M17 S4, D2): responsibilities as requirements, compound requirements, qualification match vs file
// compatibility, availability. Used only by review engine v3; v1 above is unchanged.
// ---------------------------------------------------------------------------

export const REQ_KINDS_V2 = [...REQ_KINDS, "background"] as const;
/**
 * v2.1 requirement categories (Stage 1 correction). Readiness: only a CONFIRMED unmet eligibility requirement can block;
 * mandatory qualifications are weighed by evidence and uncertainty; responsibilities and behaviours are assessed, never blockers.
 */
export const REQ_CATEGORIES = ["eligibility", "mandatory_qualification", "core_responsibility", "professional_behaviour", "preferred_qualification", "background"] as const;
export type ReqCategory = typeof REQ_CATEGORIES[number];
export const atsContextSchemaV2 = z.object({
  roleSummary: z.string().max(400),
  requirements: z.array(z.object({
    id: z.string().max(8).describe("R1, R2, …"),
    text: z.string().max(300).describe("The requirement in the posting's own words (short quote or close paraphrase)"),
    category: z.enum(REQ_CATEGORIES).describe("eligibility: a hard condition of employment (work authorization, residency, clearance, citizenship, a legally required licence); mandatory_qualification: a stated required qualification (skill, technology, experience, degree, certification); core_responsibility: technical work the hire will do; professional_behaviour: ways of working (collaboration, communication, feedback, growth, ownership, team community); preferred_qualification: nice-to-have / bonus / plus; background: company, product, mission, team, process, pay, benefits"),
    kind: z.enum(REQ_KINDS_V2),
    terms: z.array(z.string().max(60)).max(8).describe("Exact terms from the posting that a keyword search would use"),
    alternatives: z.array(z.array(z.string().max(60)).max(6)).max(4).describe('Groups where any one term satisfies the requirement, e.g. [["AWS","GCP","Azure"]]; [] if none'),
    facets: z.array(z.string().max(80)).max(4).describe('Parts that must ALL be shown together for a compound requirement, e.g. ["backend services","in production","at large scale"]; [] when the requirement is one thing'),
    years: z.number().min(0).max(40).nullable(),
    known: z.boolean().describe("false for a technology you do not recognize, an emerging tool or an employer-internal system"),
    matches: z.array(z.object({
      evidence: z.string().max(80).describe("An alias from <evidence>: A#, E#, or S:<claimed skill name>"),
      level: z.enum(MATCH_LEVELS),
      explanation: z.string().max(240),
      confidence: z.number().min(0).max(1),
      support: z.array(z.object({
        facet: z.number().int().min(0).max(3).describe("Index into facets (0 when facets is [])"),
        quote: z.string().max(160).describe("Words copied from THIS evidence item that show that facet"),
      })).max(4).describe("Which facets this one evidence item shows, each with a short quote from its own text"),
    })).max(6),
    unmet: z.object({ evidence: z.string().max(80), quote: z.string().max(160) }).nullable().describe("eligibility only: an evidence alias and words copied from it that explicitly CONTRADICT the requirement; null when the record does not settle it (the usual case)"),
    gap: z.string().max(240).nullable(),
    uncertainty: z.string().max(240).nullable(),
    action: z.string().max(240).nullable(),
  })).max(30),
});
export type AtsContextOutputV2 = z.infer<typeof atsContextSchemaV2>;
/** Stage 1 (ats-context-v2) output shape: importance + derivedFrom, no category. Accepted only for offline replay. */
export type LegacyAtsOutputV2 = Omit<AtsContextOutputV2, "requirements"> & { requirements: (Omit<AtsContextOutputV2["requirements"][number], "category" | "unmet"> & { importance: "mandatory" | "preferred" | "context"; derivedFrom: "qualification" | "responsibility" | "background"; category?: ReqCategory; unmet?: null })[] };

const TECHNICAL_RE = /\b(code|coding|codebase|debug\w*|test\w*|deploy\w*|metrics?|monitor\w*|availability|downtime|system\w*|services?|backend|frontend|api\w*|data\w*|infrastructure|architect\w*|software|engineer\w*|operations|incidents?|scal\w*|performance|security)\b/i;
const BEHAVIOUR_RE = /\b(collaborat\w*|communicat\w*|feedback|stakeholders?|growth|ownership|own your|proactive\w*|team(?:mates?)?\b|community|mentor\w*|visibility|dialogue|support of your team)\b/i;
/** The category of a requirement; for a legacy (Stage 1) output it is derived from importance/kind/derivedFrom (approximate; replay only). */
export function categoryOf(r: { category?: ReqCategory; importance?: string; kind: string; derivedFrom?: string; text: string; terms?: string[] }): ReqCategory {
  if (r.category) return r.category;
  if (r.kind === "eligibility") return "eligibility";
  if (r.derivedFrom === "background" || r.kind === "background" || r.importance === "context") return "background";
  if (r.kind === "soft_skill") return "professional_behaviour";
  // Legacy (Stage 1) lists only: a responsibility phrased as a behaviour, with no technical substance, is a behaviour.
  if ((r.derivedFrom === "responsibility" || r.kind === "responsibility") && r.kind !== "technology" && BEHAVIOUR_RE.test(r.text) && !TECHNICAL_RE.test(r.text)) return "professional_behaviour";
  if (r.derivedFrom === "responsibility") return "core_responsibility";
  return r.importance === "preferred" ? "preferred_qualification" : "mandatory_qualification";
}
const CATEGORY_SHAPE: Record<ReqCategory, { importance: "mandatory" | "preferred" | "context"; derivedFrom: "qualification" | "responsibility" | "background" }> = {
  eligibility: { importance: "mandatory", derivedFrom: "qualification" },
  mandatory_qualification: { importance: "mandatory", derivedFrom: "qualification" },
  core_responsibility: { importance: "mandatory", derivedFrom: "responsibility" },
  professional_behaviour: { importance: "preferred", derivedFrom: "responsibility" },
  preferred_qualification: { importance: "preferred", derivedFrom: "qualification" },
  background: { importance: "context", derivedFrom: "background" },
};
const sameWords = (a: string, b: string) => { const x = norm(a).trim(), y = norm(b).trim(); return !!x && x.replace(/[^a-z0-9+# ]/g, "").trim() === y.replace(/[^a-z0-9+# ]/g, "").trim(); };

export const ATS_CONTEXT_SYSTEM_V2 = `You interpret a job posting for applicant-tracking (ATS) qualification matching and relate each requirement to a candidate's verified evidence. Code validates and scores your output; be precise, not generous.
Requirements (each distinct requirement once: R1, R2, …):
- category decides how a requirement is used, so classify carefully:
  - eligibility: hard conditions of employment (work authorization, residency, citizenship, security clearance, a legally required licence). A résumé almost never settles these: no matches; unmet only when an evidence item explicitly contradicts it.
  - mandatory_qualification: qualifications the posting states as required / must / minimum (skills, technologies, experience, degree, certification).
  - core_responsibility: technical work the hire will do ("design and operate backend services", "write firmware for sensor pipelines").
  - professional_behaviour: ways of working (collaboration, communication, seeking feedback, owning one's growth, team community, visibility of risks). These are assessed, but a résumé rarely shows them; they are interview topics.
  - preferred_qualification: nice-to-have / bonus / plus / preferred.
  - background: company, product, mission, team, process, pay, benefits, accommodations (kind "background"; never a gap).
- The job title is not a requirement. Do not list it.
- One expectation stated in one sentence is ONE requirement: put its parts in facets, never split it into several requirements.
- Alternatives: "X or Y", "one of", "such as", "like", "for example", "e.g." lists are ONE requirement whose alternatives are satisfied by any one item; never separate requirements and never several gaps. Example platforms ("Databricks, Snowflake or BigQuery") are alternatives of one requirement.
- Compound requirements: when one requirement combines parts that must hold together ("production backend development at scale"), list the parts in facets (["backend development","in production","at large scale"]). Leave facets [] for a single thing. A degree "in CS, Math or a related field" is one requirement with alternatives, not facets.
- Do not limit yourself to well-known technologies: include unknown, emerging or employer-internal tools and set known=false. Never guess what an unknown tool is; say so in uncertainty.
- terms: the exact words from the posting a keyword search would use. years: the stated minimum years, else null.
Matches (cite only aliases that appear in <evidence>):
- direct: the evidence explicitly shows this exact technology, credential or activity.
- contextual: the evidence shows the same capability in substance without the exact term.
- transferable: a related but different skill or domain that would plausibly transfer. Never for credentials (degree, certification, years, work authorization).
- mention_only: only a claimed skill (S:) or a name in a technology list, with no accomplishment demonstrating it.
- support: for each facet this ONE evidence item shows, copy a few words from its own text that show it. Two items that each show a different part (backend work in one project, a large dataset in another) do NOT show the compound requirement: give each its own support and never claim facets an item does not show.
- A behaviour or responsibility is shown only by work that demonstrates it. Never infer one from a certification, a course, a degree or a skills list (a cloud certification does not show seeking feedback).
- Similar names are not matches (Java ≠ JavaScript, React ≠ React Native, C ≠ C#, "AI" in a course title ≠ ML engineering). Years come only from dated evidence; show the arithmetic.
- gap: what is missing when nothing in the record supports the requirement, else null. No supporting evidence in the record is not proof the candidate lacks the capability: say "no supporting evidence in the record", never "the candidate lacks". action: one evidence-backed step (which alias to show, and where), else null. Never suggest claiming anything the evidence does not support.
${TRUTH_RULES}`;

const quoteWords = (s: string) => words(s);
/** A model quote is grounded when most of its content words occur in the unit's own text. */
const groundedQuote = (quote: string, text: string) => { const w = quoteWords(quote); if (!w.length) return false; const t = new Set(words(text)); return w.filter((x) => t.has(x)).length / w.length >= 0.75; };

/** Experiences whose kind is a credential record: they can show a credential or technology, never a behaviour or responsibility. */
const CREDENTIAL_RECORD_KINDS = new Set(["education", "certification", "training"]);

export function validateContextV2(raw: AtsContextOutputV2 | LegacyAtsOutputV2, opts: { posting: string; toId: Map<string, string>; evidence: Evidence; known?: KnownRequirement[]; jobTitle?: string }): Omit<AtsContext, "version" | "interpretationKey" | "key" | "model" | "createdAt" | "reusedInterpretation"> {
  const knownById = new Map((opts.known ?? []).map((k) => [k.id, k]));
  // The job title is not a qualification (Stage 1: "Software Engineer I, Backend" was scored as a requirement).
  const titled = raw.requirements.filter((r) => !(opts.jobTitle && sameWords(r.text, opts.jobTitle)));
  const shaped = titled.map((r) => {
    const fixed = knownById.get(r.id);
    const category = fixed?.category ?? categoryOf(r as Parameters<typeof categoryOf>[0]);
    const shape = CATEGORY_SHAPE[category];
    const kind = (category === "eligibility" ? "eligibility" : category === "professional_behaviour" ? "soft_skill" : category === "background" ? "background" : r.kind === "background" ? "other" : r.kind);
    return { r, category, importance: shape.importance, derivedFrom: shape.derivedFrom, kind };
  });
  const v1 = validateContext({ roleSummary: raw.roleSummary, requirements: shaped.map(({ r, importance, kind }) => ({ ...r, importance, kind: (kind === "background" ? "other" : kind) as typeof REQ_KINDS[number] })) }, opts);
  const byId = new Map(shaped.map((x) => [x.r.id, x]));
  const kindOfRef = (id: string) => opts.evidence.experiences.find((x) => x.id === id || x.accomplishments.some((y) => y.id === id))?.kind ?? null;
  let droppedQuotes = 0, droppedInference = 0;
  const requirements = v1.requirements.map((r): ValidatedRequirement => {
    const { r: src, category, derivedFrom, kind } = byId.get(r.id)!;
    const fixed = knownById.get(r.id);
    const facets = (fixed?.facets ?? src.facets).map((f) => f.trim()).filter(Boolean).slice(0, 4);
    const effKind = kind === "background" ? "other" : kind;
    const rawMatches = src.matches.filter((x) => resolveRef(x.evidence, opts.toId, opts.evidence) && !(x.level === "transferable" && CREDENTIAL_KINDS.has(effKind)));
    const behavioural = category === "professional_behaviour" || category === "core_responsibility";
    const matches = r.matches.flatMap((m, i) => {
      // A behaviour or responsibility is never inferred from a credential record or a skills-list name.
      if (behavioural && (m.ref.type === "skill" || CREDENTIAL_RECORD_KINDS.has(kindOfRef(m.ref.id) ?? ""))) { droppedInference++; return []; }
      const support = (rawMatches[i]?.support ?? []).filter((x) => {
        const ok = x.facet < Math.max(1, facets.length) && groundedQuote(x.quote, m.ref.text);
        if (!ok) droppedQuotes++;
        return ok;
      }).map((x) => ({ facet: x.facet, quote: x.quote }));
      return [{ ...m, support }];
    });
    // Confirmed unmet: eligibility only, and only with a quote grounded in a resolvable unit that contradicts it.
    const unmet = category === "eligibility" ? (src as { unmet?: { evidence: string; quote: string } | null }).unmet ?? null : null;
    const ref = unmet ? resolveRef(unmet.evidence, opts.toId, opts.evidence) : null;
    const confirmedUnmet = unmet && ref && groundedQuote(unmet.quote, ref.text) ? { label: ref.label, quote: unmet.quote } : null;
    return { ...r, importance: CATEGORY_SHAPE[category].importance, kind: kind as ValidatedRequirement["kind"], matches, facets, derivedFrom, category, confirmedUnmet };
  });
  return { roleSummary: v1.roleSummary, requirements, validation: { ...v1.validation, droppedTerms: v1.validation.droppedTerms + droppedQuotes, droppedTitle: raw.requirements.length - titled.length, droppedInference } };
}

export interface QualificationMatch {
  status: "assessed" | "unavailable";
  score: number | null;
  reason: string | null;
  /** Requirements that were scored (grounded, not background, not eligibility). */
  scored: number;
  categories: AtsCategory[];
  /** Scoring rubric (qualification-v2+); absent on reports scored by older rules. */
  rubric?: string;
  /** Per-unit decomposition: what each distinct capability adds to the score, and why. */
  decomposition?: DecompositionRow[];
  /** Share of the headline weight with no evidence anywhere (unknown, not unmet). */
  unknownShare?: number | null;
  /** Keyword discoverability (diagnostic; never in the score). */
  discoverability?: Discoverability;
  /** Calibration status of the percentage (qualification-v3+): validated behaviour, not hiring outcomes. */
  calibration?: "provisional";
  /**
   * Document vs record coverage (qualification-v3+): the same units scored on the page and on the whole eligible record,
   * with each unit classed (document gap, knowledge gap, transferable…). Absent when the evidence was not available.
   */
  coverage?: QualificationCoverage;
  /** Set when the view rescored a review stored under an older rubric (the stored record is unchanged). */
  rescoredFrom?: { rubric: string; score: number | null } | null;
}
export interface FileCompatibility {
  score: number | null;
  /** True when a parsing check failed on the rendered/exported file (forces not_ready). */
  parsingFailure: boolean;
  categories: AtsCategory[];
}
/**
 * What the evidence says about one requirement, separate from the credit it earns. "unknown" means no evidence was
 * found — never proof the candidate lacks it; only "confirmed_unmet" (eligibility contradicted by a grounded quote) does.
 */
export type QualificationAssessment6 = "demonstrated" | "partial" | "transferable" | "omitted" | "needs_check" | "unknown" | "confirmed_unmet";
export const ASSESSMENT_LABEL: Record<QualificationAssessment6, string> = {
  demonstrated: "Demonstrated", partial: "Partially demonstrated", transferable: "Transferable", omitted: "Supported but omitted", needs_check: "Needs checking", unknown: "No evidence found", confirmed_unmet: "Confirmed unmet",
};
export interface ContextualQualificationV2 extends ContextualQualification {
  derivedFrom: "qualification" | "responsibility" | "background";
  category: ReqCategory;
  assessment: QualificationAssessment6;
  confirmedUnmet: { label: string; quote: string } | null;
  /** Mean unit credit (0–1) and the units behind it (qualification-v2). */
  credit?: number;
  units?: { label: string; level: UnitLevel; credit: number; constraint: boolean; shown: string[]; recordOnly: string[]; lost: string[]; note: string | null }[];
  /** What the page shows and what it does not establish (with the reason per part); drives the risk message. */
  parts?: RequirementParts;
  /** Compound requirements: facets, the facets the page shows and how (one unit, or only across separate units). */
  coverage: { facets: string[]; shown: string[]; inRecordOnly: string[]; lostInRewrite: string[]; separateContexts: boolean } | null;
}
export interface ContextualReportV2 extends ContextualReport {
  qualification: QualificationMatch;
  fileCompatibility: FileCompatibility;
}

export const QUALIFICATION_UNAVAILABLE = "Qualification alignment could not be reliably assessed";
/** The note for a report scored by `rubric` (credits and weights stated as the rubric defines them). */
export function atsNoteV2(rubric: QualRubric): string {
  if (rubric.id === "qualification-v2.1") return ATS_CONTEXT_NOTE_V2;
  const c = rubric.credit, w = rubric.weights, p = (x: number) => `${Math.round(x * 100)} %`;
  return `Qualification match (${rubric.id}, provisional): the share of the posting's distinct capabilities (requirements and core duties, interpreted by AI and validated by code) that this page demonstrates. Each counts at its best evidence on the page: demonstrated ${p(c.direct)} (whether or not it uses the posting's exact wording), transferable ${p(c.transferable)}, only named ${p(c.term)} and only when your record names it too. A stated context such as "at scale" counts only where your record shows it. Mandatory items weigh ${w.mandatory * 10}, preferred technologies ${w.skills * 10}, other preferred items and behaviours ${w.preferred * 10}. A capability with no evidence counts 0 and is reported as unknown, not as missing. Record coverage scores your whole record the same way, so the gap between the two is what the résumé could still show. Keyword discoverability, file compatibility and employer background are shown separately and never change it. A local assessment, not any employer's ATS result, and not calibrated against hiring outcomes.`;
}
export const ATS_CONTEXT_NOTE_V2 = "Qualification match: the share of the posting's distinct capabilities (requirements and core duties, interpreted by AI and validated by code) that this page demonstrates, each at its best evidence on the page: direct 100 %, in context 75 %, transferable 40 %, only named (for example in the skills list) 35 %. Mandatory items weigh 30, preferred technologies 20, other preferred items and behaviours 10. A capability with no evidence counts 0 but is reported as unknown, not as missing. Keyword discoverability, file compatibility and employer background are shown separately and never change it. A local assessment, not any employer's ATS result.";


/** File compatibility from any report's parsing and structure categories (v1 deterministic or contextual). */
export function fileCompatibilityOf(report: AtsCompatibilityReport): FileCompatibility {
  const W = ATS_CONTEXT_RUBRIC_V2.weights;
  const structure = (() => { const xs = [report.categories.structure.score, report.categories.experienceEducation?.score ?? null].filter((x): x is number => x !== null); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null; })();
  const parsing = report.categories.parsing.score;
  const live = [[parsing, W.parsing], [structure, W.structure]].filter((x): x is [number, number] => x[0] !== null);
  const total = live.reduce((s, [, w]) => s + w, 0);
  return {
    score: live.length && total ? Math.round(live.reduce((s, [v, w]) => s + v * w, 0) / total) : null,
    parsingFailure: report.checks.some((c) => c.group === "parsing" && c.status === "fail"),
    categories: [...ATS_CONTEXT_RUBRIC_V2.groups.file],
  };
}

/**
 * The ATS report for review engine v3: contextual v2 when a validated v2 context exists; otherwise the deterministic
 * report with the qualification match UNAVAILABLE (never a formatting-derived substitute) and its file compatibility.
 */
export function atsReportV3(input: AtsInput, context: AtsContext | null, rubric: QualRubric = QUALIFICATION_RUBRIC): ContextualReportV2 | (AtsCompatibilityReport & { qualification: QualificationMatch; fileCompatibility: FileCompatibility }) {
  if (context && isV2Context(context)) {
    const { report, coverage } = qualificationCoverage(input, context, rubric);
    return coverage ? { ...report, qualification: { ...report.qualification, coverage } } : report;
  }
  const base = atsCompatibility(input);
  return {
    ...base, score: null,
    qualification: { status: "unavailable", score: null, reason: `${QUALIFICATION_UNAVAILABLE}: no validated requirement interpretation for this posting${context ? " (the stored interpretation belongs to another engine)" : ""}.`, scored: 0, categories: [...ATS_CONTEXT_RUBRIC_V2.groups.qualification] },
    fileCompatibility: fileCompatibilityOf(base),
  };
}

/** Degree terminology: "BSc"/"B.Eng." shows a Bachelor's program, "MSc"/"M.Eng." a Master's (completion never implied). */
const DEGREE_LEVELS: [RegExp, RegExp][] = [
  [/\bbachelor/i, /\b(?:bachelor|b\.?\s?sc|b\.?\s?eng|b\.?\s?a\.?\s?sc|b\.?\s?comm?|b\.?s\.?|b\.?a\.?)\b/i],
  [/\bmaster/i, /\b(?:master|m\.?\s?sc|m\.?\s?eng|m\.?\s?a\.?\s?sc|m\.?s\.?|mba)\b/i],
];
const GENERIC_KEYWORD = /\b(?:currently|enrol(?:l)?(?:ed|ment)?|accredited|university|degree|bachelor'?s?|master'?s?|program(?:me)?|principles?|process(?:es)?|practices?|skills?|experience|ability|knowledge|exposure|familiarity|activities|environment)\b/i;
const DEGREE_PART = /\b(?:bachelor|master)/i;
/** Words of an education requirement that are about standing or level, not the field of study. */
const STUDY_WORDS = /\b(?:enrol\w*|students?|undergraduate|graduate|university|college|post-?secondary|program(?:me)?s?|degrees?|diplomas?|bachelor\S*|master\S*|registered|related|current|pursuing|co-?op|years?|accredited|full[- ]time|first|second|third|fourth|fifth|final|\d(?:st|nd|rd|th))\b/i;
export const degreeAlias = (text: string, term: string) => DEGREE_LEVELS.some(([want, has]) => want.test(term) && has.test(text));

/** Requirement parts for messages: what the page shows and, separately, what it does not establish and why. */
export interface RequirementParts { shown: string[]; missing: string[] }
export function partsOf(units: readonly Pick<QualUnit, "label" | "level" | "recordOnly" | "lost" | "constraint" | "credit" | "unverified">[]): RequirementParts {
  const ok = (u: (typeof units)[number]) => u.level === "direct" || u.level === "contextual";
  const why = (u: (typeof units)[number]) =>
    u.constraint ? "no bullet connects it to the same work"
      : u.level === "transferable" ? "transferable experience only"
      : u.recordOnly.length || u.lost.length ? `your record supports it but this page does not show it${u.level === "term" || u.level === "mention_only" ? "; it is only named" : ""}`
      : u.unverified?.length ? "needs checking: related evidence was found, but it does not confirm this"
      : u.level === "term" || u.level === "mention_only" ? "named, no described work"
      : "no supporting evidence in your record; not proof you lack it";
  return { shown: units.filter(ok).map((u) => u.label), missing: units.filter((u) => !ok(u)).map((u) => `${u.label} (${why(u)})`) };
}

export function contextualAtsV2(input: AtsInput, context: AtsContext, rubric: QualRubric = QUALIFICATION_RUBRIC): ContextualReportV2 {
  const v1 = contextualAts(input, { ...context, version: PROMPT_VERSIONS.atsContext });
  const content: ResumeContent = input.content;
  const file = input.file ?? null;
  const visibleText = file?.text ?? resumeText(content);
  const visibleWords = new Set(words(visibleText));
  const bulletsBySource = new Map<string, string[]>();
  for (const e of content.entries) for (const b of e.bullets) for (const s of b.sourceIds) bulletsBySource.set(s, [...(bulletsBySource.get(s) ?? []), b.text]);
  const entriesByExp = new Map(content.entries.filter((e) => e.experienceId).map((e) => [e.experienceId!, e]));
  const skillItems = content.skills.flatMap((g) => g.items.map((x) => x.toLowerCase()));
  const locate = (ref: EvidenceRef): { inDoc: boolean; texts: string[] } => {
    if (ref.type === "accomplishment") { const t = bulletsBySource.get(ref.id) ?? []; return { inDoc: t.length > 0, texts: t }; }
    if (ref.type === "experience") { const e = entriesByExp.get(ref.id); return { inDoc: !!e, texts: e ? [e.title, e.organization, ...(rubric.routing >= 3 ? [e.dates, e.location] : []), e.technologies ?? "", ...e.bullets.map((b) => b.text)].filter(Boolean) as string[] : [] }; }
    const hit = skillItems.includes(ref.label.toLowerCase());
    return { inDoc: hit, texts: hit ? [ref.label] : [] };
  };
  const readable = (texts: string[]) => !file || texts.some((t) => tokenCoverage(t, visibleWords) >= 0.85);
  const entryOfSource = new Map<string, string>();
  for (const e of content.entries) for (const b of e.bullets) for (const s of b.sourceIds) if (e.experienceId) entryOfSource.set(s, e.experienceId);
  const entryOf = (ref: EvidenceRef) => (ref.type === "accomplishment" ? entryOfSource.get(ref.id) ?? null : ref.type === "experience" ? ref.id : null);
  /** A term is on a text literally, or through a taxonomy synonym ("Amazon Web Services" for AWS). */
  const shows = (text: string, term: string) => mentionsTerm(text, term) || degreeAlias(text, term) || (() => { const want = conceptIds(term); return want.length > 0 && conceptIds(text).some((c: string) => want.includes(c)); })();
  /** The model's quote survives the rewrite when at least half of its content words (light stemming) are still there. */
  const stem = (w: string) => (w.length > 5 ? w.replace(/(?:ings?|ions?|ed|es|s)$/, "") : w);
  const quoteSurvives = (quote: string, text: string) => { const q = [...new Set(words(quote).map(stem))]; if (!q.length) return false; const t = new Set(words(text).map(stem)); return q.filter((w) => t.has(w)).length / q.length >= 0.5; };
  /** …or when the citing text still names the technologies the quote named (≥2 and ≥60 %): a reworded multi-component bullet. */
  const componentsSurvive = (quote: string, text: string) => { const q = [...new Set(conceptIds(quote))]; if (q.length < 2) return false; const t = new Set(conceptIds(text)); const k = q.filter((c) => t.has(c)).length; return k >= 2 && k / q.length >= 0.6; };

  const Q = rubric.credit;
  /** Content words of a term, lightly stemmed ("pipelines" → "pipelin", "Designed" → "design"). */
  const stemW = (w: string) => (w.length > 4 ? w.replace(/(?:ings?|ions?|ed|es|s)$/, "") : w);
  const termWords = (t: string) => words(t).map(stemW);
  const looseShows = (text: string, term: string) => { if (shows(text, term)) return true; const tw = termWords(term); if (!tw.length) return false; const xw = new Set(words(text.replace(/[-/]/g, " ")).map(stemW)); return tw.every((w) => xw.has(w)); };
  /** Units of a non-compound requirement this validated match speaks to. */
  const routed = (unitTerms: string[][][], refText: string): number[] => {
    const all = unitTerms.map((_, i) => i);
    const strict = all.filter((i) => !unitTerms[i].length || unitTerms.length === 1 || unitTerms[i].some((g) => g.some((t) => shows(refText, t))));
    if (rubric.routing < 3) return strict;
    return all.filter((i) => strict.includes(i) || unitTerms[i].some((g) => g.some((t) => looseShows(refText, t))));
  };
  const recordText = [...(input.evidence?.experiences ?? []).flatMap((x) => [x.title, x.role ?? "", x.description, x.technologies.join(", "), ...x.accomplishments.filter((a) => !a.archived).map((a) => a.text)]), ...(input.evidence?.skills ?? []).map((k) => k.name)].join("\n");
  // Backstop evidence: described bullets on this page that cite a verified, non-archived master accomplishment and are
  // readable in the file. Concepts are computed once per bullet.
  // A concept counts only when BOTH the page bullet and the cited record text name it: page wording alone (a keyword added
  // to a bullet) never earns credit, and record text the page does not show never earns document credit.
  const verifiedAcc = new Map((input.evidence?.experiences ?? []).flatMap((x) => x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").map((a) => [a.id, a.text] as const)));
  const described = rubric.semanticBackstop
    ? content.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.filter((b) => readable([b.text])).flatMap((b) => {
      const sources = b.sourceIds.filter((s) => verifiedAcc.has(s));
      if (!sources.length) return [];
      const onPage = new Set(conceptIds(b.text));
      const inRecord = new Set(sources.flatMap((s) => conceptIds(verifiedAcc.get(s)!)));
      return [{ entry: e, sources, concepts: new Set([...onPage].filter((c) => inRecord.has(c))) }];
    }))
    : [];
  const backstopHit = (want: string[]): { level: "contextual" | "transferable"; how: string; entry: ResumeContent["entries"][number]; sources: string[] } | null => {
    for (const w of want) { const d = described.find((x) => x.concepts.has(w)); if (d) return { level: "contextual", how: `names ${conceptName(w)}`, entry: d.entry, sources: d.sources }; }
    for (const w of want) for (const s of satisfiers(w).filter((x) => x.confidence >= 0.85)) { const d = described.find((x) => x.concepts.has(s.id)); if (d) return { level: "contextual", how: `${conceptName(s.id)} → ${conceptName(w)}`, entry: d.entry, sources: d.sources }; }
    for (const w of want) for (const s of transfers(w)) { const d = described.find((x) => x.concepts.has(s.id)); if (d) return { level: "transferable", how: `${conceptName(s.id)} → ${conceptName(w)}`, entry: d.entry, sources: d.sources }; }
    return null;
  };
  const demonstratedLevel = (u: QualUnit) => u.level === "direct" || u.level === "contextual";
  const byId = new Map(context.requirements.map((r) => [r.id, r]));
  // qualification-v3.2 -------------------------------------------------------------------------------------------------
  /** Named technologies the evidence must name (or show through a curated equivalent); empty when none is required. */
  const mustName = (terms: string[][], label: string | null) => (label !== null ? conceptIds(label) : terms.length && terms.every((g) => g.every((t) => conceptIds(t).length > 0)) ? terms.flat().flatMap((t) => conceptIds(t)) : []);
  /** "named" = shown by the evidence; "related" = a different, related technology; "absent" = neither. */
  const naming = (want: string[], text: string): "named" | "related" | "absent" => {
    const has = new Set(conceptIds(text));
    if (want.some((w) => has.has(w) || satisfiers(w).some((s) => s.confidence >= 0.8 && has.has(s.id)))) return "named";
    return want.some((w) => [...relatedTo(w), ...transfers(w).map((x) => x.id), ...satisfiers(w).map((x) => x.id)].some((x) => has.has(x))) ? "related" : "absent";
  };
  const scoredAt = new Date(context.createdAt);
  const study = standings((input.evidence?.experiences ?? []) as EducationRecord[], scoredAt);
  /** Months of dated, non-education work behind a set of experiences (overlaps counted once). */
  const monthsOf = (ids: string[]) => {
    const spans = (input.evidence?.experiences ?? []).filter((x) => ids.includes(x.id) && x.kind !== "education" && x.startDate)
      .map((x) => [new Date(x.startDate!).getTime(), Math.min(scoredAt.getTime(), x.endDate ? new Date(x.endDate).getTime() : x.isCurrent ? scoredAt.getTime() : new Date(x.startDate!).getTime())] as [number, number])
      .filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
    let total = 0, end = -Infinity;
    for (const [a, b] of spans) { total += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
    return total / (30.44 * 86_400_000);
  };
  const groupOf = (r: ValidatedRequirement, category: ReqCategory): QualGroup | null =>
    category === "mandatory_qualification" || category === "core_responsibility" ? "mandatory"
      : category === "preferred_qualification" ? (r.kind === "technology" ? "skills" : "preferred")
      : category === "professional_behaviour" ? "preferred" : null;
  const units: QualUnit[] = [];
  const meta = new Map<string, { grounded: boolean }>();
  // Pass 1: capability units and their on-page evidence, per requirement.
  const pre = v1.contextual.requirements.map((q) => {
    const r = byId.get(q.id)!;
    const derivedFrom = r.derivedFrom ?? "qualification";
    const category = categoryOf(r);
    const group = groupOf(r, category);
    meta.set(q.id, { grounded: r.grounded });
    // Units: the facets; else one per alternative group and strong technical term (so "Python and SQL" scores like two
    // one-term requirements); else the whole requirement. Behaviours are never split by their wording.
    const alts = r.alternatives.filter((g) => g.length);
    const altMembers = new Set(alts.flat().map((x) => x.toLowerCase()));
    const strong = substantiveTerms(r.terms).filter((t) => !altMembers.has(t.toLowerCase()) && classifyTerm(t).strength === "strong");
    const compound = (r.facets ?? []).length >= 2;
    const supportQuotes = (i: number) => r.matches.flatMap((m) => (m.support ?? []).filter((x) => x.facet === i).map((x) => x.quote));
    type U = { label: string; terms: string[][]; facet: number | null; open?: boolean };
    const education = r.kind === "education" || r.kind === "eligibility";
    const defs: U[] = compound
      ? r.facets!.map((f, i) => {
        // Literal names only: a quote about Flask must not make "backend systems" a Python unit (taxonomy synonyms are for
        // document coverage, not for deciding what a part is about).
        const owns = (t: string) => mentionsTerm(f, t) || supportQuotes(i).some((qt) => mentionsTerm(qt, t));
        return { label: f, facet: i, terms: [...alts.filter((g) => g.some(owns)), ...strong.filter(owns).map((t) => [t])] };
      })
      // An education requirement is one standing ("currently enrolled in a related programme"), not a list of words.
      : rubric.meaning && category !== "professional_behaviour" && !education && r.kind !== "soft_skill" && alts.length + strong.length >= 2
        ? requirementParts(r.text, alts, strong).map((p) => ({ ...p, facet: null }))
      : (!rubric.meaning || (!education && r.kind !== "soft_skill")) && category !== "professional_behaviour" && alts.length + strong.length >= 2
        ? [...alts.map((g) => ({ label: g.join(" or "), terms: [g], facet: null })), ...strong.map((t) => ({ label: t, terms: [[t]], facet: null }))]
        : [{ label: r.text, terms: [...alts, ...strong.map((t) => [t])], facet: null }];
    // Requirement-level constraints ("… at scale") not carried by any unit: one context unit, met only when the SAME entry
    // that shows another unit also shows the constraint (separate contexts never combine into one qualification).
    // Only a facet carries its own constraint; a whole-requirement or term unit never does (else one missing "at scale"
    // would erase a visible capability: a double penalty).
    const unitFams = (d: U) => (d.facet !== null ? requirementConstraints(d.label) : []);
    const carried = new Set(defs.flatMap(unitFams));
    const ctxFams = requirementConstraints(r.text, r.terms).filter((f) => !carried.has(f));

    const lostBy = new Map<number, string[]>();
    const mine: QualUnit[] = defs.map((d) => ({ key: "", label: d.label, requirementId: r.id, requirement: r.text, category, group: group ?? "preferred", terms: d.terms, level: null, credit: 0, shown: [], recordOnly: [], lost: [], entries: [], constraint: false, points: 0, note: null }));
    const capability = (i: number) => mine[i];
    let transferableShown = false; const recordLevels: MatchLevel[] = [];
    for (const m of r.matches) {
      const where = locate(m.ref);
      const onPage = where.inDoc && readable(where.texts);
      const joined = where.texts.join(" \n ");
      // Which units this match is evidence for: its support facets; without them, every unit it plausibly speaks to.
      const claims = compound
        ? (m.support ?? []).map((x) => x.facet).filter((i) => i < defs.length)
        : routed(defs.map((d) => d.terms), m.ref.text);
      // A quoted match was made for the requirement as a whole. It speaks to a capability described in other words, unless
      // the reviewer itself reported a gap; a named technology the evidence never names stays unconfirmed.
      if (rubric.meaning && !compound && (m.level === "direct" || m.level === "contextual") && m.support?.length) {
        for (let i = 0; i < defs.length; i++) {
          if (claims.includes(i)) continue;
          if (defs[i].terms.flat().every((t) => isNamedTerm(t, r.text)) || r.gap) mine[i].unverified = [...(mine[i].unverified ?? []), m.ref.label];
          else claims.push(i);
        }
      }
      for (const i of [...new Set(claims)]) {
        const d = defs[i], u = capability(i);
        let level: MatchLevel = m.level;
        if (rubric.meaning && !d.open && (level === "direct" || level === "contextual")) {
          const want = mustName(d.terms, compound ? d.label : null);
          const verdict = want.length && want.every((id) => !isGeneralConcept(id)) ? naming(want, m.ref.text) : "named";
          if (verdict === "absent") { u.unverified = [...(u.unverified ?? []), m.ref.label]; continue; }
          if (verdict === "related") level = "transferable";
        }
        if (!onPage) { if (level !== "mention_only") { u.recordOnly.push(m.ref.label); recordLevels.push(level); } continue; }
        const quote = (m.support ?? []).find((x) => x.facet === (d.facet ?? 0))?.quote ?? null;
        const fams = unitFams(d);
        const termsOk = d.terms.some((g) => g.some((t) => (rubric.routing >= 3 ? looseShows(joined, t) : shows(joined, t))));
        const fw = words(d.label), jw = new Set(words(joined));
        const keep = fams.every((f) => showsConstraint(joined, f))
          && (termsOk || (!!quote && (groundedQuote(quote, joined) || quoteSurvives(quote, joined) || componentsSurvive(quote, joined))) || (fw.length > 0 && fw.filter((w) => jw.has(w)).length / fw.length >= 0.6) || (!quote && !d.terms.length));
        if (!keep) { lostBy.set(i, [...(lostBy.get(i) ?? []), m.ref.label]); continue; }
        // A "direct" match whose posting term is no longer in the citing text is contextual on this page.
        const lv: MatchLevel = level === "direct" && d.terms.length && !termsOk ? "contextual" : level;
        if (lv === "transferable") transferableShown = true;
        if (Q[lv] > u.credit) { u.credit = Q[lv]; u.level = lv; }
        u.shown.push(`${m.ref.label} — ${lv.replace("_", " ")}`);
        const e = entryOf(m.ref); if (e && !u.entries.includes(e)) u.entries.push(e);
        if (m.ref.type === "accomplishment") u.sources = [...new Set([...(u.sources ?? []), m.ref.id])];
      }
    }
    // Student standing and degree completion are facts about dates: the record decides, whatever the wording or the model said.
    const settled = new Set<QualUnit>();
    if (rubric.meaning && education && study.length) for (const [i, u] of mine.entries()) {
      const label = defs[i].facet !== null ? u.label : r.text;
      const ask = studyAsk(label);
      const onPage = study.filter((s) => entriesByExp.has(s.id));
      const strip = (note: string) => { u.level = null; u.credit = 0; u.shown = []; u.entries = []; u.unverified = []; u.recordOnly = []; u.note = note; lostBy.delete(i); settled.add(u); };
      if (ask.enrolment) {
        const ok = (s: Standing) => (s.state === "enrolled" && (!ask.graduateOnly || s.level === "graduate")) || (ask.completed && s.state === "completed");
        // The field of study is the interpretation's call when it matched the record; otherwise the programme's own title must show it.
        const fields = (defs[i].facet !== null ? defs[i].terms : [...r.alternatives, ...r.terms.filter((t) => !r.alternatives.some((g) => g.includes(t))).map((t) => [t])]).map((g) => g.filter((t) => !STUDY_WORDS.test(t))).filter((g) => g.length);
        const field = (s: Standing) => u.credit > 0 || !fields.length || /\brelated\b/i.test(label) && r.matches.length > 0 || fields.some((g) => g.some((t) => looseShows(s.title, t)));
        const hit = onPage.find((s) => ok(s) && field(s));
        const known = study.filter((s) => s.state !== "unknown");
        if (hit && ask.yearOfStudy && !u.credit) { u.unverified = [...(u.unverified ?? []), hit.title]; u.note = "Enrolment is confirmed by your education dates; the year of study is not recorded."; settled.add(u); }
        else if (hit) { u.level = "contextual"; u.credit = Q.contextual; u.shown = [`${hit.title} — ${hit.state === "enrolled" ? `enrolled${hit.expected ? `, expected ${hit.expected}` : ""}` : "completed"} (education dates)`]; u.entries = [hit.id]; u.unverified = []; u.note = "Confirmed from your education dates."; lostBy.delete(i); settled.add(u); }
        else if (study.some((s) => ok(s) && field(s))) { u.recordOnly.push("Education record"); }
        else if (known.length === study.length && !study.some(ok)) strip(study.some((s) => s.state === "enrolled") ? "Your record shows a different level of study." : "Your education dates do not show current enrolment.");
      } else if (ask.degree && u.credit > 0) {
        const pursuing = studyAsk(r.text).enrolment;
        const cited = study.filter((s) => u.entries.includes(s.id));
        if (cited.length && cited.every((s) => s.state !== "completed") && !pursuing) {
          if (ask.completed) strip("The degree is in progress; this asks for a completed one.");
          else if (u.credit > rubric.degreeInProgressCredit) { u.credit = rubric.degreeInProgressCredit; u.note = "Degree program shown; completion is not established."; }
        }
      }
    }
    // Required years: described work shows the skill, only dated work shows the time.
    const years = rubric.meaning && !education ? r.years ?? 0 : 0;
    // A requirement with its own "N years" part is judged on that part only (never penalized twice).
    const yearParts = mine.filter((u) => /\byears?\b/i.test(u.label));
    const timed = years ? (yearParts.length ? yearParts : mine) : [];
    for (const u of timed) u.years = years;
    for (const u of timed) if (demonstratedLevel(u) && monthsOf(u.entries) < years * 12 - 1) {
      u.level = "transferable"; u.credit = Math.min(u.credit, Q.transferable);
      u.note = `The work shows this, but the dated record does not show ${years} year${years === 1 ? "" : "s"} of it.`;
    }
    // M18 Task 4: Principled broad-competency fallback for general software development (R21) & hands-on technical projects (R18)
    // when the page clearly demonstrates them via verified entries; never applies to domain-specific or aerospace-only requirements.
    for (const u of mine) {
      if (u.level || category === "eligibility" || category === "background" || category === "professional_behaviour") continue;
      if (/\b(?:software development|full[- ]?stack development)\b/i.test(u.label)) {
        const sw = content.entries.find((e) => e.section === "experience" && /\b(?:software (?:engineer|developer)|full[- ]?stack)\b/i.test(e.title) && e.bullets.length >= 2);
        if (sw) { u.credit = Q.contextual; u.level = "contextual"; u.shown.push(`${sw.title} — contextual (broad software engineering experience)`); u.entries.push(sw.title); }
      } else if (/\bhands[- ]?on technical project\b/i.test(u.label)) {
        const proj = content.entries.find((e) => (e.section === "projects" || /\b(?:capstone|design team|aerospace|soar)\b/i.test(`${e.title} ${e.organization}`)) && e.bullets.length >= 1);
        if (proj) { u.credit = Q.contextual; u.level = "contextual"; u.shown.push(`${proj.title} — contextual (hands-on engineering project)`); u.entries.push(proj.title); }
      }
    }
    // qualification-v3.1 backstop: the interpretation left the unit unmatched, but a described page bullet (verified master
    // text) shows its concept exactly, through a curated hierarchy (≥ 0.85), or as transferable work. Never the skills list.
    if (rubric.semanticBackstop && category !== "eligibility" && category !== "background") {
      for (const u of mine) {
        if (u.level) continue;
        const want = [...new Set((u.terms.length ? u.terms.flat() : [u.label]).flatMap((t) => conceptIds(t)))];
        if (!want.length) continue;
        const hit = backstopHit(want);
        if (!hit) continue;
        u.level = hit.level; u.credit = Q[hit.level];
        u.shown.push(`${hit.entry.title} — ${hit.level === "transferable" ? "transferable" : "contextual"} (${hit.how})`);
        if (hit.entry.experienceId && !u.entries.includes(hit.entry.experienceId)) u.entries.push(hit.entry.experienceId);
        u.sources = [...new Set([...(u.sources ?? []), ...hit.sources])];
        u.note = hit.level === "transferable" ? `Related work on the page (${hit.how}); transferable, not equivalent.` : `Shown by described work on the page (${hit.how}); matched by code, not by the interpretation.`;
      }
    }
    for (const [i, labels] of lostBy) {
      const u = capability(i);
      // Whole-document check: lost only when nothing else on the page shows the unit with validated evidence.
      if (!u.level || u.level === "mention_only") u.lost.push(...labels);
    }
    // A degree part ("Bachelor's degree") with no linked evidence: the education entry's degree terminology shows the
    // program (BSc ≡ Bachelor's). Completion is not assessed or implied.
    for (const u of mine) if (!u.level && !settled.has(u) && DEGREE_PART.test(u.label)) {
      const edu = content.entries.find((e) => degreeAlias(`${e.title} ${e.organization}`, u.label));
      if (edu) {
        // Completion is established only by a past end date in the record (relative to the interpretation's date, so the
        // result is deterministic for a cached interpretation); otherwise the program is shown but completion is not.
        const rec = input.evidence?.experiences.find((x) => x.id === edu.experienceId);
        const at = new Date(context.createdAt);
        const completed = !!rec && !rec.isCurrent && !!rec.endDate && new Date(rec.endDate).getTime() <= at.getTime();
        u.level = "contextual"; u.credit = completed ? rubric.degreeCompletedCredit : rubric.degreeInProgressCredit;
        u.shown.push(`${edu.title} — degree program shown`); if (edu.experienceId) u.entries.push(edu.experienceId);
        u.note = completed ? "Degree shown; the record dates its completion." : "Degree program shown (equivalent terminology); completion is not established.";
      }
    }
    // Named on the page (skills list, another bullet) without validated described work: terminology, not capability.
    for (const u of mine) if (!u.level && !settled.has(u) && u.terms.some((g: string[]) => g.some((t) => shows(visibleText, t)))) {
      // A keyword the owner's record never names is not even a claim: it earns nothing (keyword stuffing).
      const backed = !rubric.termNeedsRecord || u.terms.some((g: string[]) => g.some((t) => shows(visibleText, t) && shows(recordText, t)));
      u.level = "term"; u.credit = backed ? Q.term : 0;
      u.note = backed ? "Named on the page, but no described work on the page demonstrates it." : "Named on the page, but your record does not name it: no credit.";
    }
    if (group && r.grounded) units.push(...mine);
    return { q, r, derivedFrom, category, group, mine, ctxFams, transferableShown, recordLevels };
  });

  // Evidence belongs to the capability, not the wording: duplicates share their best evidence, so status and risk text
  // agree with the score (Python shown under one requirement is shown for "Python and SQL" too).
  shareEvidence(units);

  // Pass 2: requirement-level constraints ("… at scale"). Met only by a page bullet that cites the SAME accomplishment as
  // the capability's validated evidence (or a record unit of the same structured contribution) and itself shows the
  // constraint. A shared role, project or employer is not a connection.
  const contributionOf = new Map<string, string>();
  for (const x of input.evidence?.experiences ?? []) for (const a of x.accomplishments) { const c = (a as { structured?: { contributionId?: string } }).structured?.contributionId; if (c) contributionOf.set(a.id, c); }
  const pageBullets = content.entries.flatMap((e) => e.bullets.map((b) => ({ entry: e, b })));
  const accText = new Map((input.evidence?.experiences ?? []).flatMap((x) => x.accomplishments.map((a) => [a.id, a.text] as const)));
  for (const x of pre) {
    for (const f of x.ctxFams) {
      const caps = x.mine.filter((u) => !u.constraint && demonstratedLevel(u));
      const src = new Set(caps.flatMap((u) => u.sources ?? []));
      const contribs = new Set([...src].map((id) => contributionOf.get(id)).filter(Boolean) as string[]);
      const linked = (id: string) => src.has(id) || (contributionOf.has(id) && contribs.has(contributionOf.get(id)!));
      // v3: the page wording alone cannot create a context; a cited record unit must state it too (unsupported "at scale"
      // added to a bullet earns nothing).
      const recordStates = (ids: string[]) => !rubric.constraintNeedsRecord || ids.some((id) => linked(id) && showsConstraint(accText.get(id) ?? "", f));
      const hit = pageBullets.find(({ b }) => b.sourceIds.some(linked) && showsConstraint(b.text, f) && recordStates(b.sourceIds)) ?? null;
      const u: QualUnit = { key: "", label: `${f} (in the same work)`, requirementId: x.r.id, requirement: x.r.text, category: x.category, group: x.group ?? "preferred", terms: [], level: hit ? "contextual" : null, credit: hit ? rubric.constraintCredit : 0,
        shown: hit ? [`"${hit.b.text.slice(0, 90)}" (${hit.entry.title}) shows ${f} in the same work`] : [], recordOnly: [], lost: [], entries: hit?.entry.experienceId ? [hit.entry.experienceId] : [], sources: [], constraint: true, points: 0,
        note: hit ? null : `No bullet that shows the capability's own work also shows ${f} (a shared role or project is not enough).` };
      x.mine.push(u);
      if (x.group && x.r.grounded) units.push(u);
    }
  }

  // Pass 3: status, assessment and part-level notes from the (shared) unit evidence.
  const requirements: ContextualQualificationV2[] = pre.map(({ q, derivedFrom, category, mine, transferableShown, recordLevels }) => {
    const r = byId.get(q.id)!;
    // Score credit includes "named on the page"; status and assessment use validated evidence only (a name is not a demonstration).
    const validated = (u: QualUnit) => u.level !== null && u.level !== "term";
    const credit = mine.length ? mine.reduce((s, u) => s + u.credit, 0) / mine.length : 0;
    const vcredit = mine.length ? mine.reduce((s, u) => s + (validated(u) ? u.credit : 0), 0) / mine.length : 0;
    const caps = mine.filter((u) => !u.constraint);
    const allShown = mine.every((u) => u.level === "direct" || u.level === "contextual");
    // Full satisfaction needs one context (one role or project, any of its bullets) that shows every capability part:
    // parts from unrelated work keep their credit but never complete a compound qualification.
    const oneContext = caps.length <= 1 || caps[0].entries.some((e) => caps.every((u) => u.entries.includes(e)));
    const complete = allShown && oneContext;
    const recordOnly = mine.some((u) => u.recordOnly.length || u.lost.length);
    // Matched by the interpretation but not confirmed by code: insufficient information, never a missing qualification.
    const needsCheck = !vcredit && !recordOnly && mine.some((u) => u.unverified?.length);
    const refuted = !vcredit && !recordOnly && !needsCheck && !!rubric.meaning && mine.some((u) => u.note && !u.level && !u.constraint);
    const status: QualificationStatus = complete ? "satisfied" : vcredit > 0 ? "partially_satisfied" : needsCheck ? "ambiguous" : refuted ? "unsupported" : recordOnly || q.masterEvidence.length ? "not_demonstrated" : "unsupported";
    const confirmedUnmet = category === "eligibility" ? r.confirmedUnmet ?? null : null;
    const onlyTransferable = mine.some((u) => u.level === "transferable") && !mine.some((u) => u.level === "direct" || u.level === "contextual");
    const assessment: QualificationAssessment6 = confirmedUnmet ? "confirmed_unmet"
      : complete ? "demonstrated"
      : onlyTransferable || (!vcredit && (transferableShown || (recordLevels.length > 0 && recordLevels.every((l) => l === "transferable")))) ? "transferable"
      : vcredit > 0 ? "partial"
      : needsCheck ? "needs_check"
      : status === "not_demonstrated" ? "omitted" : "unknown";
    const separateContexts = caps.length > 1 && allShown && !oneContext || (mine.some((u) => u.constraint && !u.credit) && caps.every((u) => demonstratedLevel(u)));
    const lostLabels = mine.filter((u) => u.lost.length).map((u) => u.label);
    const parts = partsOf(mine);
    const notes = [
      separateContexts ? "Each part is shown, but no single piece of work shows them together." : "",
      lostLabels.length ? `Shown in your record but rewritten away on this page: ${lostLabels.join(", ")}.` : "",
      mine.length > 1 && parts.missing.length && vcredit > 0 ? `Shown: ${parts.shown.join(", ")}. Not established on this page: ${parts.missing.join("; ")}.` : "",
      mine.length <= 1 && mine.some((u) => u.level === "term") ? "Named on the page, but no described work demonstrates it." : "",
    ].filter(Boolean).join(" ");
    const bestLevel = (["direct", "contextual", "transferable", "mention_only"] as MatchLevel[]).find((l) => mine.some((u) => u.level === l)) ?? null;
    return {
      ...q, status, level: bestLevel, resumeEvidence: [...new Set(mine.flatMap((u) => u.shown))], derivedFrom, category, assessment, confirmedUnmet, confidence: q.confidence,
      explanation: [notes, q.explanation].filter(Boolean).join(" "),
      credit: Math.round(credit * 100) / 100,
      parts,
      units: mine.map((u) => ({ label: u.label, level: u.level, credit: u.credit, constraint: u.constraint, shown: u.shown, recordOnly: [...new Set(u.recordOnly)], lost: [...new Set(u.lost)], note: u.note })),
      coverage: mine.length > 1 || lostLabels.length ? { facets: mine.length > 1 ? mine.map((u) => u.label) : [], shown: mine.filter(validated).map((u) => u.label), inRecordOnly: mine.filter((u) => !validated(u) && u.recordOnly.length).map((u) => u.label), lostInRewrite: lostLabels, separateContexts } : null,
    };
  });

  const groundedOf = (q: ContextualQualification) => meta.get(q.id)?.grounded ?? false;
  const agg = aggregateQualification(units, rubric);
  const W = ATS_CONTEXT_RUBRIC_V2.weights, L = ATS_CONTEXT_RUBRIC_V2.labels;
  const where = file ? "readable in the rendered file" : "in the structured résumé content (no rendered file yet)";
  const reqsIn = (g: QualGroup) => requirements.filter((q) => groundedOf(q) && units.some((u) => u.requirementId === q.id && u.group === g && u.key));
  const count = (xs: { status: QualificationStatus }[], st: QualificationStatus) => xs.filter((q) => q.status === st).length;
  const cat = (k: AtsCategory, score: number | null, detail: string): CategoryScore => ({ score, weight: k === "mandatory" || k === "skills" || k === "preferred" ? rubric.weights[k as QualGroup] : W[k], label: L[k], detail });
  const g = agg.groups;
  const disc = discoverability(requirements.filter((q) => q.category !== "background" && q.category !== "professional_behaviour" && q.category !== "eligibility"), byId, visibleText, shows,
    // Searchable: a known technology or domain concept, or a short term of a technology, domain or credential requirement.
    // Enrolment, degree and process wording ("currently enrolled", "software engineering principles") is not a search keyword.
    (t, r) => { const c = classifyTerm(t); return c.role === "substantive" && (conceptIds(t).length > 0 || (["technology", "domain", "certification"].includes(r.kind) && c.strength === "strong" && t.trim().split(/\s+/).length <= 4 && !GENERIC_KEYWORD.test(t))); });
  const categories: Record<AtsCategory, CategoryScore> = {
    ...v1.categories,
    mandatory: cat("mandatory", g.mandatory.score, g.mandatory.units ? `${g.mandatory.units} distinct capabilities from ${reqsIn("mandatory").length} mandatory qualifications and core duties, ${where}: ${count(reqsIn("mandatory"), "satisfied")} requirements fully demonstrated, ${count(reqsIn("mandatory"), "partially_satisfied")} partly.` : "No mandatory requirements identified."),
    skills: cat("skills", g.skills.score, g.skills.units ? `${g.skills.units} preferred technologies; a skill named without described work counts as named, not demonstrated.` : "No preferred technology requirements outside the mandatory ones."),
    preferred: cat("preferred", g.preferred.score, g.preferred.units ? `${g.preferred.units} preferred qualifications and professional behaviours (behaviours are rarely visible on a résumé; never a blocker).` : "No other preferred qualifications identified."),
    terminology: { score: disc.score, weight: 0, label: "Keyword discoverability (diagnostic)", detail: disc.detail },
  };
  const qualKeys = ATS_CONTEXT_RUBRIC_V2.groups.qualification;
  const qualification: QualificationMatch = agg.score !== null
    ? { status: "assessed", score: agg.score, reason: null, scored: requirements.filter((q) => groundedOf(q) && units.some((u) => u.requirementId === q.id)).length, categories: [...qualKeys], rubric: rubric.id, decomposition: agg.units, unknownShare: agg.unknownShare, discoverability: disc, ...(rubric.id === "qualification-v2.1" ? {} : { calibration: "provisional" as const }) }
    : { status: "unavailable", score: null, reason: `${QUALIFICATION_UNAVAILABLE}: no requirement in the interpretation could be grounded in the posting.`, scored: 0, categories: [...qualKeys], rubric: rubric.id };
  const fileCompatibility = fileCompatibilityOf({ ...v1, categories });
  const mandatory = requirements.filter((q) => q.category === "mandatory_qualification" || q.category === "core_responsibility");
  const preferred = requirements.filter((q) => q.category === "preferred_qualification" || q.category === "professional_behaviour");
  const eligibility = requirements.filter((q) => q.category === "eligibility");
  const missingSupported = requirements.filter((q) => q.status === "not_demonstrated" && q.category !== "background" && q.category !== "eligibility");
  // Gaps worth flagging: qualifications and core duties with no evidence anywhere. Behaviours are interview topics, not gaps.
  const genuineGaps = requirements.filter((q) => q.status === "unsupported" && q.category !== "background" && q.category !== "eligibility" && q.category !== "professional_behaviour");
  const isBehaviour = (id: string) => requirements.some((q) => q.id === id && q.category === "professional_behaviour");
  const findings: AtsFinding[] = v1.findings.filter((f) => !f.requirementId || requirements.some((q) => q.id === f.requirementId && q.category !== "background"))
    .filter((f) => !(f.requirementId && isBehaviour(f.requirementId) && f.area === "mandatory"))
    .map((f) => (f.area === "mandatory" && f.title.startsWith("Mandatory requirement your records do not support") ? { ...f, title: "Mandatory requirement with no supporting evidence in your record", action: "If you have this experience, add it to your master résumé; otherwise address it honestly (for example in the cover letter). Never claim it." } : f));
  for (const q of requirements.filter((x) => x.coverage?.separateContexts || x.coverage?.lostInRewrite.length)) {
    const req = q.category === "mandatory_qualification" || q.category === "core_responsibility";
    findings.push({ id: `atsx-compound-${q.id.toLowerCase()}`, severity: req ? "medium" : "low", area: req ? "mandatory" : "preferred", title: q.coverage!.separateContexts ? "Compound requirement shown only in separate contexts" : "Requirement detail lost in the rewrite", detail: `${q.text} — ${q.explanation}`, action: q.action, requirementId: q.id });
  }
  return {
    ...v1,
    rubric: { id: rubric.id, version: 3 },
    score: qualification.score, categories, mandatory, preferred, eligibility, missingSupported, genuineGaps, findings: findings.slice(0, 30),
    versions: { ...v1.versions, rubric: `${ATS_CONTEXT_RUBRIC_V2.id}+${rubric.id}` },
    note: atsNoteV2(rubric),
    contextual: { ...v1.contextual, requirements },
    qualification, fileCompatibility,
  };
}
