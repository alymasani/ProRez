/**
 * M15C candidate bank: validated, provenance-tracked accomplishment candidates.
 *
 * Two sources share one validation path:
 *  - master candidates (no model call): the verified source sentence as the standard variant,
 *    plus a deterministic compact variant when a trailing clause can be dropped. These keep
 *    generation possible offline and give the benchmark a cost-free bank.
 *  - written candidates (writer.ts, one batched model call): evidence-first rewrites,
 *    compact/detailed variants and same-entry merges.
 *
 * Validation is deterministic and reuses the studio fact guard (numbers, technologies, entry
 * attribution, simulation-vs-real, in-progress-vs-done) on a one-entry document, plus an exact
 * metric/unit check. Anything that fails is ineligible; unknowns stay flagged, never verified.
 */
import { createHash } from "node:crypto";
import { conceptIds, conceptName, satisfiers } from "../ats/taxonomy";
import type { AtsContext } from "../intelligence/ats-context";
import type { ResumeContent } from "../studio/content";
import { blocking, guardResume } from "../studio/facts";
import { entryFromExperience, type Evidence } from "../studio/master";
import { asStructured, structuredText } from "../profile/types";
import { aiUnitMatches, mapText, metricFacts, overlap, preservesFact, type CreditTable, type RetrievedUnit } from "./evidence";
import { capAiQuality, heuristicQuality, writingQuality } from "./quality";
import { BANK_SCHEMA_VERSION, type AccomplishmentArchetype, type BulletCandidate, type CandidateBank, type EvidenceUnit, type GenerationProvenance, type QualityDimension, type RequirementMatrix, type Variant } from "./types";

export const QUALITY_RUBRIC_VERSION = "q-anchored-v1";
export const WRITING_RUBRIC_VERSION = "w-proxy-v1";

const UNIT_ALIAS: Record<string, string> = { s: "s", sec: "s", seconds: "s", second: "s", min: "min", minute: "min", minutes: "min", h: "h", hour: "h", hours: "h", ms: "ms" };
const unitKey = (u: string) => UNIT_ALIAS[u] ?? u;

/** Every number+unit in the text must exist in the sources with the same unit (approximation words are allowed). */
export function metricViolations(text: string, sourceText: string): string[] {
  const src = metricFacts(sourceText).map((m) => `${m.number}|${unitKey(m.unit)}`);
  const srcNums = new Set(metricFacts(sourceText).map((m) => m.number));
  const out: string[] = [];
  for (const m of metricFacts(text)) {
    if (!srcNums.has(m.number)) { out.push(`number ${m.surface} is not in the cited evidence`); continue; }
    if (m.unit && !src.includes(`${m.number}|${unitKey(m.unit)}`)) out.push(`${m.surface}: unit differs from the cited evidence`);
  }
  return out;
}

function archetypeOf(text: string): AccomplishmentArchetype {
  const t = text.toLowerCase();
  if (/\b(?:led|mentored|managed|reviewed \d+)/.test(t)) return "leadership";
  if (/\b(?:cut|reduc|faster|latency|p95|throughput|optimi[sz]|freeing|extending)/.test(t)) return "performance";
  if (/\b(?:test|hardware-in-the-loop|regression|validated|ci\b)/.test(t)) return "testing";
  if (/\b(?:deploy|docker|kubernetes|k3s|ci\/cd|github actions|terraform|aws|runbook|on-call)/.test(t)) return "infrastructure";
  if (/\b(?:etl|pipeline|sql|pandas|data)\b/.test(t)) return "data";
  if (/\b(?:kalman|algorithm|raft|scheduler|autoencoder|model)\b/.test(t)) return "algorithm";
  if (/\b(?:designed|architect)/.test(t)) return "architecture";
  if (/\b(?:built|implemented|added|wrote)\b/.test(t)) return "feature";
  return "other";
}

/** Words a complete clause never ends on (articles, prepositions, conjunctions, relative pronouns, clause-introducing participles). */
const DANGLING = new Set(["a", "an", "the", "of", "for", "to", "in", "on", "at", "by", "from", "into", "onto", "over", "under", "per", "via", "as", "than", "that", "which", "who", "whose", "and", "or", "but", "with", "without", "within", "between", "across", "through", "using", "letting", "allowing", "enabling", "making", "helping", "giving", "providing", "supporting", "their", "its", "our", "his", "her", "each", "every", "both", "all", "any", "such", "this", "these", "those"]);
/** A compact variant must end as a complete clause: no dangling function word and no participial clause cut after its first words ("..., letting propulsion"). */
export function endsCleanly(s: string): boolean {
  const words = s.trim().replace(/[.,;:]+$/, "").split(/\s+/);
  const last = (words[words.length - 1] ?? "").toLowerCase();
  if (!last || DANGLING.has(last)) return false;
  if (/,\s+(?:letting|allowing|enabling|making|helping|giving|providing|supporting|ensuring|reducing|using|keeping)\s+\S+(?:\s+\S+)?$/i.test(s)) return false;
  return true;
}

/**
 * True when cutting at `cut` would end the text inside a list ("estimates altitude, velocity, and acceleration …" →
 * "estimates altitude, velocity"): the remainder ends with a comma, or the cut opens with "and" while the remainder's last
 * comma-separated item is a short list item. Affirm run 2 compact c84 lost "acceleration" and the apogee prediction this way.
 */
function insideEnumeration(rest: string, cut: string): boolean {
  if (/,$/.test(rest)) return true;
  if (!/^,?\s*and\b/i.test(cut.trimStart()) || !rest.includes(",")) return false;
  return rest.slice(rest.lastIndexOf(",") + 1).trim().split(/\s+/).length <= 3;
}

/** Deterministic compact variant: drop one trailing clause when the remainder still stands alone. */
export function compactOf(text: string): string | null {
  const t = text.trim().replace(/\.$/, "");
  const cuts = [/;\s+[^;]+$/, /,\s+(?:with|including|and|while|using|which|flagging|catching|cutting|reducing|freeing|extending|passing|beating|bounded)\b[^,]*$/i, /\s+(?:and|with)\s+[^,]+$/i];
  for (const re of cuts) {
    const m = t.match(re);
    if (!m || m.index === undefined) continue;
    const rest = t.slice(0, m.index).trim();
    if (insideEnumeration(rest, m[0])) continue;
    if (rest.split(/\s+/).length >= 8 && rest.length <= t.length * 0.8 && endsCleanly(rest)) return rest;
  }
  return null;
}

export interface CandidateDraft {
  text: string;
  sources: string[]; // accomplishment ids
  variant: Variant;
  archetype?: AccomplishmentArchetype;
  ratings?: Partial<Record<QualityDimension, { rating: number; why?: string }>> | null;
  /** "explained" (production writer: a rating needs its reason) or "numeric" (lean writer: numbers only). Default explained. */
  ratingContract?: "explained" | "numeric";
  provenance: GenerationProvenance;
}

/**
 * Entry-scoped attribution (audit INT-01): every recognized technology in the text must be named by the
 * cited accomplishments, their entry's technology line or entry description, not merely somewhere in the master record.
 */
export function attributionViolations(text: string, scope: string): string[] {
  const allowed = new Set(conceptIds(scope));
  const out: string[] = [];
  for (const c of new Set(conceptIds(text))) {
    if (allowed.has(c) || satisfiers(c).some((s) => allowed.has(s.id)) || [...allowed].some((a) => satisfiers(a).some((s) => s.id === c))) continue;
    out.push(`${conceptName(c)} is not stated by the cited evidence or its entry`);
  }
  return out;
}

/** One-entry document so the studio fact guard checks attribution, numbers and status claims in context. */
function guardOne(text: string, sources: string[], experienceId: string, evidence: Evidence): string[] {
  const x = evidence.experiences.find((e) => e.id === experienceId);
  if (!x) return ["unknown entry"];
  const entry = entryFromExperience(x, []);
  if (!entry) return ["entry kind cannot appear on a résumé"];
  const content: ResumeContent = {
    kind: "resume", header: evidence.header, summary: { text: "", sourceIds: [], origin: "master" }, skills: [], awards: [],
    entries: [{ ...entry, bullets: [{ id: "cand", text, sourceIds: sources, origin: "ai" }] }], sectionOrder: ["experience", "projects", "education"], pageLimit: 1,
  };
  return blocking(guardResume(content, evidence)).filter((i) => i.location.includes("bullet")).map((i) => i.message);
}

export function finalizeCandidate(d: CandidateDraft, ctx: {
  units: ReadonlyMap<string, EvidenceUnit>; evidence: Evidence; matrix: RequirementMatrix;
  ai: ReturnType<typeof aiUnitMatches>; credits?: CreditTable; index: number;
  /** Max relevance of any retrieved unit in the same entry (0–1): siblings of strong work inherit a bounded domain signal. */
  entryStrength?: ReadonlyMap<string, number>;
}): { ok: true; candidate: BulletCandidate } | { ok: false; reasons: string[] } {
  const units = d.sources.map((s) => ctx.units.get(s)).filter((u): u is EvidenceUnit => !!u);
  const reasons: string[] = [];
  if (!units.length || units.length !== d.sources.length) reasons.push("cites unknown or unretrieved evidence");
  if (units.some((u) => !u.eligible)) reasons.push("cites ineligible evidence");
  const exp = new Set(units.map((u) => u.experienceId));
  if (exp.size > 1) reasons.push("merges evidence from different entries");
  const text = d.text.trim().replace(/\s+/g, " ").replace(/\.$/, "");
  if (text.length < 20) reasons.push("too short");
  if (reasons.length) return { ok: false, reasons };
  const primary = units[0];
  const sourceText = units.map((u) => u.text).join(" ");
  // M16: approved structured facts (original metric wording, contribution technologies, mechanism) also support a candidate.
  const supportText = [sourceText, ...units.map((u) => structuredText(asStructured(u.structured)))].join(" ");
  const guard = guardOne(text, d.sources, primary.experienceId, ctx.evidence);
  const metrics = metricViolations(text, supportText);
  const x = ctx.evidence.experiences.find((e) => e.id === primary.experienceId);
  const attribution = attributionViolations(text, [supportText, primary.entryTechnologies.join(", "), x?.description ?? "", x?.title ?? "", x?.role ?? ""].join("\n"));
  const facts = units.flatMap((u) => u.facts);
  const preserved = facts.filter((f) => preservesFact(text, f)).map((f) => f.id);
  const omitted = facts.filter((f) => !preserved.includes(f.id)).map((f) => f.id);
  const proxy = heuristicQuality(text, { entryKind: primary.entryKind, technologies: primary.entryTechnologies });
  const intrinsic = capAiQuality(proxy, d.ratings, d.ratingContract);
  const merged = new Map<string, "direct" | "contextual" | "transferable" | "mention_only">();
  for (const u of units) for (const [k, v] of ctx.ai.get(u.id) ?? []) if (!merged.has(k) || v === "direct") merged.set(k, v);
  const pseudoUnit: EvidenceUnit = { ...primary, text: sourceText };
  const requirementMatches = mapText({ text, unit: pseudoUnit, matrix: ctx.matrix, quality: intrinsic, ai: merged, credits: ctx.credits });
  const matchedTerms = requirementMatches.flatMap((m) => { const r = ctx.matrix.requirements.find((x) => x.id === m.requirementId); return r ? [...r.terms, ...r.acceptedAlternatives] : []; });
  const writing = writingQuality(text, { matchedTerms, technologies: primary.entryTechnologies });
  const issues = [...guard, ...metrics, ...attribution];
  const factual = issues.length ? "fail" : "pass";
  if (factual === "fail") return { ok: false, reasons: issues };
  const group = [...d.sources].sort().join("+");
  const domainRelevance = Math.max(domainMatch(text, primary.entryTechnologies, ctx.matrix), 0.5 * (ctx.entryStrength?.get(primary.experienceId) ?? 0));
  return {
    ok: true,
    candidate: {
      id: `c${ctx.index}-${createHash("sha256").update(`${group}|${d.variant}|${text}`).digest("hex").slice(0, 10)}`,
      experienceId: primary.experienceId, accomplishmentGroupId: group, sourceEvidenceIds: [...d.sources],
      archetype: d.archetype ?? archetypeOf(text), variant: d.variant, text,
      preservedFactIds: preserved, omittedFactIds: omitted, requirementMatches, intrinsicQuality: intrinsic, writingQuality: writing,
      validation: { eligibility: "pass", factualIntegrity: "pass", attribution: "pass", issues: primary.limitations.slice(0, 3).map((l) => `unknown: ${l}`) },
      conflictsWithCandidateIds: [], provenance: d.provenance, domainRelevance,
    },
  };
}

/** Weak domain relevance: the text names a posting concept, shares ≥2 posting stems, or its entry's technologies name a posting concept. */
export function domainMatch(text: string, entryTechnologies: readonly string[], matrix: RequirementMatrix): number {
  const concepts = new Set(matrix.domain.concepts);
  const inText = conceptIds(text).some((c) => concepts.has(c));
  const stems = new Set((text.toLowerCase().match(/[a-z][a-z0-9+#-]{4,}/g) ?? []).map((w) => w.slice(0, 6)));
  const shared = matrix.domain.words.filter((w) => stems.has(w)).length;
  const viaEntry = conceptIds(entryTechnologies.join(", ")).some((c) => concepts.has(c));
  return inText || shared >= 2 ? 1 : shared >= 1 ? 0.4 : viaEntry ? 0.25 : 0;
}

/** Candidates conflict when they share any source accomplishment (variants of one accomplishment, merges and their constituents). */
export function linkConflicts(cands: BulletCandidate[]): BulletCandidate[] {
  const bySource = new Map<string, string[]>();
  for (const c of cands) for (const s of c.sourceEvidenceIds) bySource.set(s, [...(bySource.get(s) ?? []), c.id]);
  return cands.map((c) => ({ ...c, conflictsWithCandidateIds: [...new Set(c.sourceEvidenceIds.flatMap((s) => bySource.get(s) ?? []))].filter((id) => id !== c.id).sort() }));
}

/** Drop a variant only when another with the same sources is no longer, preserves every fact it does, and matches at least as well. */
export function pruneDominated(cands: BulletCandidate[]): { kept: BulletCandidate[]; pruned: string[] } {
  const pruned = new Set<string>();
  for (const a of cands) for (const b of cands) {
    if (a === b || pruned.has(a.id) || pruned.has(b.id) || a.accomplishmentGroupId !== b.accomplishmentGroupId) continue;
    // No information loss: every tracked fact AND essentially every content word of b survives in a.
    const factsOk = b.preservedFactIds.every((f) => a.preservedFactIds.includes(f)) && overlap(b.text, a.text) >= 0.95;
    const cov = (c: BulletCandidate, r: string) => c.requirementMatches.find((m) => m.requirementId === r)?.credit ?? 0;
    const covOk = b.requirementMatches.every((m) => cov(a, m.requirementId) >= m.credit);
    const notWorse = a.text.length <= b.text.length && a.intrinsicQuality.score >= b.intrinsicQuality.score && a.writingQuality.score >= b.writingQuality.score;
    const strictly = a.text.length < b.text.length || a.intrinsicQuality.score > b.intrinsicQuality.score || a.preservedFactIds.length > b.preservedFactIds.length;
    if (factsOk && covOk && notWorse && strictly) pruned.add(b.id);
  }
  return { kept: cands.filter((c) => !pruned.has(c.id)), pruned: [...pruned] };
}

export function bankKey(x: { evidenceHash: string; matrixKey: string; unitIds: readonly string[]; source: string; model?: string | null; effort?: string | null; promptVersion?: string | null }): string {
  return createHash("sha256").update(JSON.stringify([BANK_SCHEMA_VERSION, QUALITY_RUBRIC_VERSION, WRITING_RUBRIC_VERSION, x.evidenceHash, x.matrixKey, [...x.unitIds].sort(), x.source, x.model ?? null, x.effort ?? null, x.promptVersion ?? null])).digest("hex").slice(0, 24);
}

/** Questions that would let a valuable accomplishment be written more strongly (never added to verified evidence). */
export function evidenceQuestions(retrieved: readonly RetrievedUnit[]): CandidateBank["questions"] {
  const out: CandidateBank["questions"] = [];
  for (const r of retrieved.filter((x) => x.relevance >= 0.5).slice(0, 12)) {
    const u = r.unit;
    if (u.limitations.includes("no measured outcome recorded")) out.push({ evidenceId: u.id, question: `"${u.text.slice(0, 80)}…": was there a measurable result (scale, speed, accuracy, time saved) with a baseline?` });
    else if (u.limitations.includes("individual vs team share unspecified")) out.push({ evidenceId: u.id, question: `"${u.text.slice(0, 80)}…": which part did you personally design or implement?` });
  }
  return out.slice(0, 8);
}

export function assembleBank(input: {
  drafts: CandidateDraft[]; retrieved: readonly RetrievedUnit[]; evidence: Evidence; matrix: RequirementMatrix; context: AtsContext | null;
  key: string; usage?: CandidateBank["usage"]; credits?: CreditTable;
}): CandidateBank {
  const units = new Map(input.retrieved.map((r) => [r.unit.id, r.unit]));
  const ai = aiUnitMatches(input.context, input.retrieved.map((r) => r.unit));
  const accepted: BulletCandidate[] = [];
  const rejected: CandidateBank["rejected"] = [];
  const entryStrength = new Map<string, number>();
  for (const r of input.retrieved) entryStrength.set(r.unit.experienceId, Math.max(entryStrength.get(r.unit.experienceId) ?? 0, r.relevance));
  // An entry whose own technology line names an essential/preferred requirement term frames its bullets in that technology.
  const keyTerms = input.matrix.requirements.filter((r) => r.category === "essential" || r.category === "preferred").flatMap((r) => [...r.terms, ...r.acceptedAlternatives]);
  for (const x of input.evidence.experiences) if (keyTerms.some((t) => x.technologies.some((tech) => tech.toLowerCase() === t.toLowerCase()))) entryStrength.set(x.id, Math.max(entryStrength.get(x.id) ?? 0, 1));
  const seen = new Set<string>();
  input.drafts.forEach((d, i) => {
    const k = `${[...d.sources].sort().join("+")}|${d.text.trim().toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    const r = finalizeCandidate(d, { units, evidence: input.evidence, matrix: input.matrix, ai, credits: input.credits, index: i, entryStrength });
    if (r.ok) accepted.push(r.candidate); else rejected.push({ text: d.text, sources: d.sources, reasons: r.reasons });
  });
  const { kept } = pruneDominated(accepted);
  return {
    version: BANK_SCHEMA_VERSION, key: input.key, matrixKey: input.matrix.key, evidenceHash: input.evidence.hash,
    candidates: linkConflicts(kept), rejected, questions: evidenceQuestions(input.retrieved),
    usage: input.usage ?? { calls: 0, inputTokens: 0, outputTokens: 0, ms: 0 },
  };
}

/** Bank built from the verified master sentences only (0 model calls). */
export function masterDrafts(retrieved: readonly RetrievedUnit[], bankKeyValue: string): CandidateDraft[] {
  const provenance: GenerationProvenance = { origin: "master", provider: null, model: null, effort: null, promptVersion: null, bankKey: bankKeyValue };
  const out: CandidateDraft[] = [];
  for (const r of retrieved) {
    out.push({ text: r.unit.text, sources: [r.unit.id], variant: "standard", provenance });
    const c = compactOf(r.unit.text);
    if (c) out.push({ text: c, sources: [r.unit.id], variant: "compact", provenance: { ...provenance, origin: "derived" } });
  }
  return out;
}
