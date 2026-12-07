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

const rating = z.object({ rating: z.number().int().min(0).max(4), why: z.string().max(160) });
export const writerOutputSchema = z.object({
  candidates: z.array(z.object({
    sources: z.array(z.string().max(8)).min(1).max(3).describe("U# aliases of ONE entry that the text relies on"),
    variant: z.enum(["compact", "standard", "detailed"]),
    archetype: z.enum(["performance", "architecture", "feature", "algorithm", "testing", "infrastructure", "research", "leadership", "problem_solving", "operations", "data", "other"]),
    text: z.string().max(330),
    ratings: z.object(Object.fromEntries(QUALITY_DIMENSIONS.map((d) => [d, rating])) as Record<(typeof QUALITY_DIMENSIONS)[number], typeof rating>),
  })).max(60),
});
export type WriterOutput = z.infer<typeof writerOutputSchema>;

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
  const reqs = input.matrix.requirements.map((r) => `- ${r.id} [${r.category}, w${r.importance}${r.logicalOperator ? `, ${r.logicalOperator}` : ""}] ${r.description.slice(0, 200)}${r.terms.length ? ` | terms: ${r.terms.join(", ")}` : ""}${r.acceptedAlternatives.length ? ` | any of: ${r.acceptedAlternatives.join(", ")}` : ""}`).join("\n");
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
    text: c.text, variant: c.variant, archetype: c.archetype, ratings: c.ratings,
    sources: c.sources.map((s) => aliases.get(s.trim().toUpperCase()) ?? `unknown:${s}`), provenance,
  }));
}

export interface WriterRun { drafts: CandidateDraft[]; usages: Usage[]; error: string | null; aliases: Map<string, string>; prompt: string }

export async function runWriter(input: {
  provider: StudioProvider; matrix: RequirementMatrix; retrieved: readonly RetrievedUnit[]; evidence: Evidence; roleTitle: string; company: string;
  preferences: string[]; provenance: Omit<GenerationProvenance, "origin">; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[];
}): Promise<WriterRun> {
  const { prompt, aliases } = writerPrompt(input);
  const r = await input.provider.generate({ system: WRITER_SYSTEM, prompt, schema: writerOutputSchema, normalize: normalizeWriterOutput, signal: input.signal, pseudonyms: input.pseudonyms });
  if (!r.ok) return { drafts: [], usages: [r.usage], error: r.error, aliases, prompt };
  return { drafts: draftsFromOutput(r.value, aliases, { ...input.provenance, origin: "ai" }), usages: [r.usage], error: null, aliases, prompt };
}
