/**
 * Scripted critique provider for offline tests (unit, DB, e2e worker steps). Answers by schema identity:
 * ats-context-v2, hiring-review-v3, or the combined critique. Never calls a model.
 */
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "../studio/providers";
import { atsContextSchemaV2 } from "./ats-context";
import { HIRING_CATEGORIES_V3 } from "./config";
import { reviewOutputSchemaV3 } from "./prompts";

export type CritiqueCallKind = "ats" | "hm" | "combined" | "other";
export interface ScriptedCritique {
  provider: StudioProvider;
  calls: CritiqueCallKind[];
  requests: { kind: CritiqueCallKind; system: string; prompt: string }[];
}

/** First posting line that names a technology is used as a grounded requirement (terms must occur in the posting). */
function atsValue(prompt: string) {
  const posting = prompt.match(/<job_posting[^>]*>([\s\S]*?)<\/job_posting>/)?.[1] ?? prompt;
  const terms = ["Python", "PostgreSQL", "React", "C++", "Kubernetes", "TypeScript"].filter((t) => posting.includes(t));
  return {
    roleSummary: "Scripted interpretation",
    requirements: terms.slice(0, 3).map((t, i) => ({
      id: `R${i + 1}`, text: `Experience with ${t}`, category: i === 0 ? "mandatory_qualification" : "preferred_qualification", kind: "technology", unmet: null,
      terms: [t], alternatives: [], facets: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null,
    })),
  };
}
/** With `recommend`, one applicable edit: remove the last bullet of the first entry with two or more bullets. */
export function hmValue(o: { verdict?: "ready" | "ready_after_fixes" | "not_ready"; level?: number; recommend?: boolean } = {}, prompt = "") {
  const resume = prompt.match(/<resume[^>]*>([\s\S]*?)<\/resume>/)?.[1] ?? "";
  const bullets = [...resume.matchAll(/\[(X\d+)\.(\d+)\]/g)].map((x) => [x[1], x[0].slice(1, -1)] as const);
  const entry = [...new Set(bullets.map(([e]) => e))].find((e) => bullets.filter(([x]) => x === e).length >= 2);
  const last = entry ? bullets.filter(([x]) => x === entry).at(-1)![1] : undefined;
  const recommendations = o.recommend && last ? [{
    title: "Remove the weakest bullet", issueType: "space_efficiency", priority: "medium", locators: [last], problem: "This bullet repeats what the others show.", why: "It displaces stronger evidence for this role.",
    evidence: [], improves: ["content_prioritization"], operations: [{ op: "remove_bullet", target: last, targets: [], text: null, sources: [], bullets: [], skills: [] }], action: null, tradeoffs: "Frees one line.", confirmations: [],
  }] : [];
  return {
    categories: Object.fromEntries(HIRING_CATEGORIES_V3.map((c) => [c, { level: o.level ?? 4, rationale: "scripted", locators: [] }])),
    assessment: "Scripted assessment.", strengths: [], weaknesses: [{ point: "Scripted weakness", severity: "minor", locators: [] }], underrepresented: [],
    uncertainty: "", verdict: { status: o.verdict ?? "ready_after_fixes", reason: "Scripted verdict.", blocking: [] }, recommendations,
  };
}

export function scriptedCritique(o: { fail?: (k: CritiqueCallKind) => boolean; omitAtsBlock?: boolean; verdict?: "ready" | "ready_after_fixes" | "not_ready"; recommend?: boolean } = {}): ScriptedCritique {
  const calls: CritiqueCallKind[] = [];
  const requests: ScriptedCritique["requests"] = [];
  const provider: StudioProvider = {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const kind: CritiqueCallKind = req.schema === (atsContextSchemaV2 as unknown) ? "ats" : req.schema === (reviewOutputSchemaV3 as unknown) ? "hm"
        : "shape" in (req.schema as object) && "ats" in ((req.schema as unknown as { shape: object }).shape) ? "combined" : "other";
      calls.push(kind); requests.push({ kind, system: req.system, prompt: req.prompt });
      const usage: Usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 1000, outputTokens: 300, costUsd: 0, costNote: "scripted" };
      if (o.fail?.(kind)) return { ok: false, error: "transport failure (scripted)", usage, raw: null };
      const value = kind === "ats" ? atsValue(req.prompt) : kind === "hm" ? hmValue(o, req.prompt) : kind === "combined" ? (o.omitAtsBlock ? hmValue(o, req.prompt) : { ats: atsValue(req.prompt), ...hmValue(o, req.prompt) }) : {};
      const raw = JSON.stringify(value);
      const json = req.normalize ? req.normalize(JSON.parse(raw)) : JSON.parse(raw);
      const parsed = req.schema.safeParse(json);
      if (!parsed.success) return { ok: false, error: `invalid structured output: ${parsed.error.issues[0]?.path.join(".")}`, usage, raw };
      return { ok: true, value: parsed.data, usage, raw };
    },
  };
  return { provider, calls, requests };
}
