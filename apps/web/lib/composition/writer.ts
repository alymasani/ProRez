/**
 * M15C accomplishment writer: ONE batched model call that writes a bank of candidate bullets
 * from the retrieved evidence (never from a previous résumé). The writer does not decide page
 * capacity, entry selection or bullet counts; composition does. At most one bounded repair call
 * re-writes rejected candidates for essential evidence. No per-bullet calls.
 */
import { z } from "zod";
import { TRUTH_RULES } from "../intelligence/prompts";
import type { StudioProvider, Usage } from "../studio/providers";
import type { Evidence } from "../studio/master";
import { formatDates } from "../studio/master";
import { structuredPromptLine } from "../profile/prompt";
import { asStructured } from "../profile/types";
import type { CandidateDraft } from "./bank";
import type { RetrievedUnit } from "./evidence";
import { QUALITY_DIMENSIONS, type GenerationProvenance, type RequirementMatrix } from "./types";

export const WRITER_PROMPT_VERSION = "m15-writer-v1";
/**
 * Lean output contract (M17 experiment, not used by production): same evidence, same writing instructions, same rating
 * anchors; the five ratings come back as one numeric array and the written reasons are gone. Versioned separately so a
 * lean bank never shares a cache key with a full one.
 */
export const WRITER_LEAN_PROMPT_VERSION = "m15-writer-lean-v1";
export const WRITER_LEAN_SCHEMA_VERSION = "writer-out-lean-v1";
/** M17 (prepared, not yet run): lean output + consolidation rule. Same schema as lean; its own prompt version and cache key. */
export const WRITER_LEAN_MERGE_PROMPT_VERSION = "m15-writer-lean-v2";
export type WriterContract = "full" | "lean" | "lean-merge";
/** The version string bound into the bank key: the full contract keeps its historical value so existing caches stay valid. */
export const writerContractVersion = (c: WriterContract = "full") => (c === "lean" ? `${WRITER_LEAN_PROMPT_VERSION}/${WRITER_LEAN_SCHEMA_VERSION}` : c === "lean-merge" ? `${WRITER_LEAN_MERGE_PROMPT_VERSION}/${WRITER_LEAN_SCHEMA_VERSION}` : WRITER_PROMPT_VERSION);

const ARCHETYPES_FULL = ["performance", "architecture", "feature", "algorithm", "testing", "infrastructure", "research", "leadership", "problem_solving", "operations", "data", "other"] as const;
const rating = z.object({ rating: z.number().int().min(0).max(4), why: z.string().max(160) });
export const writerOutputSchema = z.object({
  candidates: z.array(z.object({
    sources: z.array(z.string().max(8)).min(1).max(3).describe("U# aliases of ONE entry that the text relies on"),
    variant: z.enum(["compact", "standard", "detailed"]),
    archetype: z.enum(ARCHETYPES_FULL),
    text: z.string().max(330),
    ratings: z.object(Object.fromEntries(QUALITY_DIMENSIONS.map((d) => [d, rating])) as Record<(typeof QUALITY_DIMENSIONS)[number], typeof rating>),
  })).max(60),
});
export type WriterOutput = z.infer<typeof writerOutputSchema>;

const ARCHETYPES = ARCHETYPES_FULL;
const LEAN_VARIANT = { s: "standard", c: "compact", d: "detailed" } as const;
/** Lean contract: s sources, v variant code, a archetype, t text, r = [technicalDepth, impact, ownership, specificity, professionalContext]. */
export const writerLeanOutputSchema = z.object({
  c: z.array(z.object({
    s: z.array(z.string().max(8)).min(1).max(3).describe("U# aliases of ONE entry that the text relies on"),
    v: z.enum(["s", "c", "d"]).describe("s standard, c compact, d detailed"),
    a: z.enum(ARCHETYPES),
    t: z.string().max(330),
    // Optional only for parsing: a malformed array is dropped by the normalizer so that candidate falls back to the heuristic proxy instead of voiding the bank.
    r: z.array(z.number().int().min(0).max(4)).length(5).optional().describe("ratings 0-4 in order: technicalDepth, impact, ownership, specificity, professionalContext"),
  })).max(60),
});
export type WriterLeanOutput = z.infer<typeof writerLeanOutputSchema>;

/**
 * Codex does not enforce array lengths (strictSchema turns them into text), so one 4-item rating array would fail the whole
 * response. Round in-range numbers; drop an array that is not exactly five numbers (that candidate is then rated by the
 * deterministic proxy alone, and counted). Text, sources and variants are never altered.
 */
export function normalizeLeanWriterOutput(json: unknown): unknown {
  const cs = (json as { c?: unknown })?.c;
  if (!Array.isArray(cs)) return json;
  for (const c of cs as { r?: unknown }[]) {
    if (!c || typeof c !== "object" || c.r === undefined) continue;
    const r = c.r;
    if (Array.isArray(r) && r.length === 5 && r.every((x) => typeof x === "number" && Number.isFinite(x))) c.r = r.map((x) => Math.max(0, Math.min(4, Math.round(x as number))));
    else delete c.r;
  }
  return json;
}

const WHY_MAX = 160;
/**
 * Codex structured output cannot enforce maxLength (`strictSchema` drops it), so one over-long rating reason would void the
 * whole batched bank (~180 s, ~9k output tokens in Affirm run 1). A reason is only checked for presence (`capAiQuality`), so
 * clipping it is meaning-preserving. Bullet text, sources and the candidate count are never altered: those fail as before.
 */
export function normalizeWriterOutput(json: unknown): unknown {
  const cs = (json as { candidates?: unknown })?.candidates;
  if (!Array.isArray(cs)) return json;
  for (const c of cs) {
    const ratings = (c as { ratings?: Record<string, { why?: unknown }> })?.ratings;
    if (!ratings || typeof ratings !== "object") continue;
    for (const r of Object.values(ratings)) if (r && typeof r.why === "string" && r.why.length > WHY_MAX) r.why = `${r.why.slice(0, WHY_MAX - 1).trimEnd()}…`;
  }
  return json;
}

export const WRITER_SYSTEM = `You are a senior engineer and technical résumé writer. You write a BANK of candidate résumé accomplishment bullets for one target role from the candidate's verified evidence. Software, not you, later selects which bullets appear and fits them to the page, so write each bullet to stand alone.
Writing:
- Evidence-first: write from the facts in each <unit>; do not just lightly rephrase. Combine action + technical object + method + purpose + supported outcome in whatever order reads naturally for that accomplishment (performance, architecture, feature, algorithm, testing, infrastructure, research, leadership, operations). XYZ/STAR are reasoning aids, not templates.
- Natural, technical, concise and specific; credible to senior engineers and readable by recruiters. No empty adjectives, filler ("successfully", "leveraged", "various"), first person, or keyword stuffing. Vary constructions.
- Tailor emphasis, not facts: reorder details, use the posting's precise equivalent terminology only where the evidence supports it, drop less valuable details, and merge related facts of the SAME entry when that makes a stronger engineering story.
- Keep every number exactly as written with its unit and any approximation ("about", "roughly"). A derived metric is allowed only if computed from numbers in the same unit and stated as approximate.
- Never add a technology, method, scale, user count, ownership, team size, business impact or deployment context the unit does not state. Simulation stays simulation; course work stays course work; in-progress stays in progress; "with the team" never becomes "led".
Bank:
- For every unit write one "standard" candidate. Add a "compact" or "detailed" variant ONLY when it changes the information or emphasis meaningfully (a compact variant that drops a detail loses that detail). Merged candidates cite every unit they use.
- Strong, relevant units first. Skip a unit only if it is irrelevant and weak.
- ratings: anchored 0–4 with a one-line reason grounded in the text. technicalDepth: generic → tool use → functional component → substantial problem → advanced design/trade-offs. impact: none → activity → functional result → supported improvement → substantial supported impact. ownership: unclear → assisted → implemented a component → owned a feature → led/designed the solution. specificity: generic → named activity → technology named → method and purpose → specific detail with supported outcome. professionalContext: real constraints, validation, deployment, collaboration. Unknown is low, never assumed.
${TRUTH_RULES.replace(/A1, E2 …/g, "U1, U2 …").replace(/\(A…\) or the entry itself \(E…\)/g, "(U…)")}`;

const RATINGS_FULL = "- ratings: anchored 0–4 with a one-line reason grounded in the text.";
const RATINGS_LEAN = "- r: five anchored 0–4 integers, no reasons, in this order: technicalDepth, impact, ownership, specificity, professionalContext.";
/** Identical to WRITER_SYSTEM except the one line that says how ratings are returned (asserted by a unit test). */
export const WRITER_LEAN_SYSTEM = (() => {
  if (!WRITER_SYSTEM.includes(RATINGS_FULL)) throw new Error("writer system changed: update the lean rating line");
  return WRITER_SYSTEM.replace(RATINGS_FULL, RATINGS_LEAN).replace("Bank:\n", "Output keys: s = cited U# aliases, v = variant (s standard, c compact, d detailed), a = archetype, t = bullet text, r = ratings.\nBank:\n");
})();

const BANK_PER_UNIT = `- For every unit write one "standard" candidate. Add a "compact" or "detailed" variant ONLY when it changes the information or emphasis meaningfully (a compact variant that drops a detail loses that detail). Merged candidates cite every unit they use.`;
const BANK_CONSOLIDATE = `- Consolidate first: when units of the SAME entry are complementary mechanisms of one accomplishment (the system, the method that makes it work, the result it enabled), write one "standard" candidate that states the accomplishment with its key mechanisms and cites every unit it uses. Keep a unit's own "standard" candidate only if it also stands alone as a distinct accomplishment. Never merge across entries or merge unrelated work to save space; never drop a number to fit a merge.
- Every other unit gets one "standard" candidate. Add a "compact" or "detailed" variant ONLY when it changes the information or emphasis meaningfully (a compact variant that drops a detail loses that detail).`;
/** Lean contract + consolidation (M17, prepared for one controlled call): resolves "one standard per unit" vs "merge related facts". */
export const WRITER_LEAN_MERGE_SYSTEM = (() => {
  if (!WRITER_LEAN_SYSTEM.includes(BANK_PER_UNIT)) throw new Error("writer system changed: update the consolidation rule");
  return WRITER_LEAN_SYSTEM.replace(BANK_PER_UNIT, BANK_CONSOLIDATE);
})();

export function writerPrompt(input: { matrix: RequirementMatrix; retrieved: readonly RetrievedUnit[]; evidence: Evidence; roleTitle: string; company: string; preferences: string[] }): { prompt: string; aliases: Map<string, string> } {
  const aliases = new Map<string, string>();
  const byEntry = new Map<string, RetrievedUnit[]>();
  for (const r of input.retrieved) byEntry.set(r.unit.experienceId, [...(byEntry.get(r.unit.experienceId) ?? []), r]);
  let n = 0;
  const blocks: string[] = [];
  for (const [expId, rs] of byEntry) {
    const x = input.evidence.experiences.find((e) => e.id === expId);
    if (!x) continue;
    const lines = rs.map((r) => {
      const a = `U${++n}`;
      aliases.set(a, r.unit.id);
      const req = r.matches.slice(0, 4).map((m) => `${m.requirementId}:${m.relationship}`).join(" ");
      const facts = structuredPromptLine(asStructured(r.unit.structured));
      return `  <unit id="${a}" status="${r.unit.status}"${req ? ` relates="${req}"` : ""}>${r.unit.text}${facts ? ` ${facts}` : ""}</unit>`;
    });
    blocks.push(`<entry kind="${x.kind}" title="${(x.role || x.title).replace(/"/g, "'")}" org="${(x.organization ?? "").replace(/"/g, "'")}" dates="${formatDates(x)}" technologies="${x.technologies.join(", ")}">\n  ${x.description ? `<context>${x.description.slice(0, 300)}</context>\n` : ""}${lines.join("\n")}\n</entry>`);
  }
  const reqs = input.matrix.requirements.map((r) => `- ${r.id} [${r.category}, w${r.importance}${r.logicalOperator ? `, ${r.logicalOperator}` : ""}] ${r.description.slice(0, 200)}${(r.sourceTerms ?? r.terms).length ? ` | terms: ${(r.sourceTerms ?? r.terms).join(", ")}` : ""}${r.acceptedAlternatives.length ? ` | any of: ${r.acceptedAlternatives.join(", ")}` : ""}`).join("\n");
  const prompt = `<target_role>${input.roleTitle} at ${input.company} (${input.matrix.roleFamily}, ${input.matrix.seniority})</target_role>
<requirements>
${reqs || "- (no parsed requirements: emphasize the strongest general engineering evidence)"}
</requirements>
${input.preferences.length ? `<owner_preferences>\n${input.preferences.join("\n")}\n</owner_preferences>\n` : ""}<evidence>
${blocks.join("\n")}
</evidence>

Write the candidate bank. Respond only with JSON matching the schema.`;
  return { prompt, aliases };
}

export function repairPrompt(rejected: { text: string; sources: string[]; reasons: string[] }[], aliasOf: Map<string, string>): string {
  const rev = new Map([...aliasOf].map(([a, id]) => [id, a]));
  return `These candidates failed deterministic validation. Rewrite each so it states only what its units say (same sources), or omit it.\n${rejected.slice(0, 12).map((r) => `- [${r.sources.map((s) => rev.get(s) ?? s).join(",")}] "${r.text}" → ${r.reasons.slice(0, 2).join("; ")}`).join("\n")}\nRespond only with JSON matching the schema.`;
}

export function draftsFromOutput(out: WriterOutput, aliases: Map<string, string>, provenance: GenerationProvenance): CandidateDraft[] {
  return out.candidates.map((c) => ({
    text: c.text, variant: c.variant, archetype: c.archetype, ratings: c.ratings, ratingContract: "explained" as const,
    sources: c.sources.map((s) => aliases.get(s.trim().toUpperCase()) ?? `unknown:${s}`), provenance,
  }));
}

/** Lean candidates carry the same identity, text, sources and (numeric) ratings as full ones; only the reasons are absent. */
export function draftsFromLeanOutput(out: WriterLeanOutput, aliases: Map<string, string>, provenance: GenerationProvenance): CandidateDraft[] {
  return out.c.map((c) => ({
    text: c.t, variant: LEAN_VARIANT[c.v], archetype: c.a, ratingContract: "numeric" as const,
    ratings: c.r ? Object.fromEntries(QUALITY_DIMENSIONS.map((d, i) => [d, { rating: c.r![i] }])) as CandidateDraft["ratings"] : null,
    sources: c.s.map((s) => aliases.get(s.trim().toUpperCase()) ?? `unknown:${s}`), provenance,
  }));
}

/** Everything that differs between the two output contracts, in one place (system text, schema, normalizer, parser, version). */
export function writerContractSpec(contract: WriterContract = "full") {
  return contract === "lean" || contract === "lean-merge"
    ? { system: contract === "lean" ? WRITER_LEAN_SYSTEM : WRITER_LEAN_MERGE_SYSTEM, schema: writerLeanOutputSchema as z.ZodType<unknown>, normalize: normalizeLeanWriterOutput, drafts: (v: unknown, a: Map<string, string>, p: GenerationProvenance) => draftsFromLeanOutput(v as WriterLeanOutput, a, p), version: writerContractVersion(contract) }
    : { system: WRITER_SYSTEM, schema: writerOutputSchema as z.ZodType<unknown>, normalize: normalizeWriterOutput, drafts: (v: unknown, a: Map<string, string>, p: GenerationProvenance) => draftsFromOutput(v as WriterOutput, a, p), version: writerContractVersion("full") };
}

export interface WriterRun { drafts: CandidateDraft[]; usages: Usage[]; error: string | null; aliases: Map<string, string>; prompt: string }

export async function runWriter(input: {
  provider: StudioProvider; matrix: RequirementMatrix; retrieved: readonly RetrievedUnit[]; evidence: Evidence; roleTitle: string; company: string;
  preferences: string[]; provenance: Omit<GenerationProvenance, "origin">; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[];
  /** Output contract (default "full" = production). The prompt (evidence and requirements) is identical for both. */
  contract?: WriterContract;
}): Promise<WriterRun> {
  const { prompt, aliases } = writerPrompt(input);
  const spec = writerContractSpec(input.contract);
  const r = await input.provider.generate({ system: spec.system, prompt, schema: spec.schema, normalize: spec.normalize, signal: input.signal, pseudonyms: input.pseudonyms });
  if (!r.ok) return { drafts: [], usages: [r.usage], error: r.error, aliases, prompt };
  return { drafts: spec.drafts(r.value, aliases, { ...input.provenance, origin: "ai" }), usages: [r.usage], error: null, aliases, prompt };
}
