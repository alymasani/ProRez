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
import { ATS_CATEGORIES, ATS_CONTEXT_RUBRIC, INTEL_SCHEMA_VERSION, PROMPT_VERSIONS, type AtsCategory, type ModelChoice } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { mentionsTerm, substantiveTerms } from "./requirement-terms";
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
export interface ValidatedMatch { ref: EvidenceRef; level: MatchLevel; explanation: string; confidence: number; downgraded?: string }
export interface ValidatedRequirement {
  id: string; text: string; importance: "mandatory" | "preferred" | "context"; kind: typeof REQ_KINDS[number];
  terms: string[]; alternatives: string[][]; years: number | null; known: boolean;
  /** False when the requirement text could not be found in the posting (kept for display, never scored). */
  grounded: boolean;
  matches: ValidatedMatch[]; gap: string | null; uncertainty: string | null; action: string | null;
}
export type KnownRequirement = Pick<ValidatedRequirement, "id" | "text" | "importance" | "kind" | "terms" | "alternatives" | "years" | "known">;
export interface AtsContext {
  version: string; interpretationKey: string; key: string;
  model: { provider: string; model: string; effort: string | null; label: string };
  roleSummary: string; requirements: ValidatedRequirement[];
  validation: { droppedMatches: number; downgraded: number; ungrounded: number; droppedTerms: number };
  reusedInterpretation: boolean;
  createdAt: string;
}

// Keeps "+", "#" and inner dots (C++, C#, Node.js); a sentence-ending dot is punctuation.
const norm = (s: string) => ` ${s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}+#.]+/gu, " ").replace(/\.(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\./gu, " ").replace(/\s+/g, " ").trim()} `;
/** Word-bounded literal containment on normalized text ("c++", "node.js" survive). */
export const containsTerm = (haystack: string, term: string) => { const t = norm(term).trim(); return t.length > 0 && norm(haystack).includes(` ${t} `); };
const STOP = new Set(["and", "the", "with", "for", "you", "our", "are", "will", "have", "has", "from", "that", "this", "your", "experience", "years", "year", "or", "of", "in", "to", "a", "an", "on", "as", "be", "is", "at", "by", "using", "such", "strong", "ability", "knowledge", "plus", "preferred", "required"]);
const words = (s: string) => norm(s).trim().split(" ").filter((w) => w.length >= 3 && !STOP.has(w));

export function interpretationKey(i: { userId: string; jobHash: string; model: Pick<ModelChoice, "provider" | "model" | "effort"> }): string {
  return createHash("sha256").update(JSON.stringify(["ats-interp", INTEL_SCHEMA_VERSION, i.userId, i.jobHash, i.model.provider, i.model.model, i.model.effort, PROMPT_VERSIONS.atsContext, ATS_CONTEXT_RUBRIC.id])).digest("hex").slice(0, 32);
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
  c.requirements.map(({ id, text, importance, kind, terms, alternatives, years, known }) => ({ id, text, importance, kind, terms, alternatives, years, known }));

// ---------------------------------------------------------------------------
// Running and caching
// ---------------------------------------------------------------------------

export const postingText = (job: Pick<JobContext, "title" | "description" | "qualifications" | "responsibilities">) =>
  [job.title, job.description, ...(job.responsibilities ?? []).map((x) => `- ${x}`), ...job.qualifications.map((q) => `- ${q}`)].join("\n");

export async function runAtsContext(input: {
  provider: StudioProvider; choice: ModelChoice; userId: string; evidence: Evidence; job: JobContext;
  reuse?: AtsContext | null; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; now?: Date;
}): Promise<{ ok: true; context: AtsContext; usage: Usage } | { ok: false; error: string; usage: Usage | null; cancelled?: boolean }> {
  const posting = postingText(input.job);
  const pack = evidencePack(input.evidence, interpretJob(input.job), posting, { maxProjects: 40 });
  const known = input.reuse ? knownRequirements(input.reuse) : undefined;
  const r = await input.provider.generate({ system: ATS_CONTEXT_SYSTEM, prompt: atsContextPrompt({ evidenceText: pack.text, posting, known }), schema: atsContextSchema, normalize: normalizeAtsContextOutput, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  if (!r.ok) return { ok: false, error: r.error, usage: r.usage, cancelled: r.cancelled };
  const ik = interpretationKey({ userId: input.userId, jobHash: input.job.hash, model: input.choice });
  const validated = validateContext(r.value, { posting, toId: pack.aliases.toId, evidence: input.evidence, known });
  return {
    ok: true, usage: r.usage,
    context: { version: PROMPT_VERSIONS.atsContext, interpretationKey: ik, key: contextKey(ik, input.evidence.hash), model: { provider: input.choice.provider, model: input.choice.model, effort: input.choice.effort, label: input.choice.label }, ...validated, reusedInterpretation: !!known, createdAt: (input.now ?? new Date()).toISOString() },
  };
}

type Db = Pick<PrismaClient, "documentCheck">;
// artifact_kind is CHECK-constrained to resume|cover_letter (no migration): the interpretation scores résumés.
// artifact_id "job:<jobId>" keeps it apart from any version's own rows.
const ROW = { kind: "alignment", artifactKind: "resume" } as const;

/** The stored context for these inputs, and (when only the evidence changed) a reusable interpretation. */
export async function findAtsContext(db: Db, i: { userId: string; jobHash: string; evidenceHash: string; model: Pick<ModelChoice, "provider" | "model" | "effort"> }): Promise<{ exact: AtsContext | null; interpretation: AtsContext | null }> {
  const ik = interpretationKey(i);
  const key = contextKey(ik, i.evidenceHash);
  const rows = await db.documentCheck.findMany({ where: { userId: i.userId, kind: ROW.kind, jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, take: 20, select: { provider: true, result: true } });
  const all = rows.map((r) => r.result as unknown as AtsContext).filter((c) => c?.interpretationKey === ik);
  return { exact: all.find((c) => c.key === key) ?? null, interpretation: all[0] ?? null };
}

/** The newest validated context for this job and evidence (any model): what the Studio view scores with. */
export async function latestAtsContext(db: Db, i: { userId: string; jobHash: string; evidenceHash: string }): Promise<AtsContext | null> {
  const rows = await db.documentCheck.findMany({ where: { userId: i.userId, kind: ROW.kind, jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION, provider: { startsWith: "intel:ats-context:" } }, orderBy: { createdAt: "desc" }, take: 20, select: { result: true } });
  const all = rows.map((r) => r.result as unknown as AtsContext);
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
