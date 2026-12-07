/**
 * M15B §4.3 intrinsic accomplishment quality (independent of job relevance) and
 * M15C §5.4 writing quality. Both are anchored 0–4 / 0–100 rubrics.
 *
 * The deterministic ratings are conservative text proxies (HYPOTHESIS until calibrated
 * against human labels). AI ratings, when a writer supplies them with a justification,
 * are capped at the deterministic rating + 1 per dimension so an optimistic model cannot
 * inflate thin evidence. Truthfulness is a separate hard gate, never part of Q.
 */
import { QUALITY_DIMENSIONS, WRITING_DIMENSIONS, type QualityAssessment, type QualityDimension, type WritingAssessment, type WritingDimension } from "./types";

export const QUALITY_WEIGHTS: Record<QualityDimension, number> = { technicalDepth: 0.3, impact: 0.25, ownership: 0.2, specificity: 0.15, professionalContext: 0.1 };
export const WRITING_WEIGHTS: Record<WritingDimension, number> = { technicalClarity: 0.25, informationDensity: 0.25, outcomeCommunication: 0.2, readability: 0.15, roleEmphasis: 0.1, language: 0.05 };

type R = 0 | 1 | 2 | 3 | 4;
const clamp4 = (n: number): R => Math.max(0, Math.min(4, Math.round(n))) as R;

const METHOD = /\b(?:algorithm|filter|kalman|index(?:es|ing)?|cach(?:e|ing)|scheduler|queue|pipeline|architecture|protocol|driver|model|autoencoder|lstm|regression|concurren\w*|thread\w*|dma|interrupt|bootloader|replication|consensus|raft|snapshot\w*|schema|materialized|partition\w*|state machine|estimat\w*|fusion|compression|optimi[sz]\w*|profil\w*|benchmark\w*|parser|compiler|api|microservice|etl|orchestrat\w*|feature pipeline|inference|quantiz\w*|vectori[sz]\w*)\b/gi;
const DESIGN = /\b(?:designed|architected|trade-?offs?|bounded|latency|throughput|fault|recovery|scal\w+|real-time|dual-bank|priority|idempot\w+|consisten\w+)\b/i;
// Hands-on engineering verbs, past or in-progress ("Developing" for current work). Affirm run 2: "Reworked", "Delivered",
// "Optimized", "Calibrated", "Configured", "Developing" … fell through, so ownership proxied to 0 and capped the model's rating at 1.
// Verb forms only (never the nouns "engineers", "profile", "deployment", "configuration").
const IMPL = /\b(?:implement(?:ed|ing)|buil(?:t|ding)|wr(?:ote|iting)|develop(?:ed|ing)|(?:re-?)?engineer(?:ed|ing)|creat(?:ed|ing)|add(?:ed|ing)|rewr(?:ote|iting)|automat(?:ed|ing)|integrat(?:ed|ing)|containeri[sz](?:ed|ing)|deploy(?:ed|ing)|train(?:ed)|migrat(?:ed|ing)|refactor(?:ed|ing)|debugg(?:ed|ing)|profil(?:ed|ing)|rework(?:ed|ing)|deliver(?:ed|ing)|optimi[sz](?:ed|ing)|calibrat(?:ed|ing)|configur(?:ed|ing)|reconstruct(?:ed|ing)|redesign(?:ed|ing)|instrument(?:ed|ing)|benchmark(?:ed|ing))\b/i;
const OWN_LEAD = /\b(?:led|owned|owning|architected|headed|managed|mentored|drove)\b/i;
const OWN_DESIGN = /\b(?:designed|architected|owned)\b/i;
const WEAK_OWN = /\b(?:assisted|helped|participated|contributed to|supported|involved in|exposure to)\b/i;
const METRIC = /\d[\d,.]*\s*(?:%|x|×|ms|s\b|sec|seconds|min|minutes|hours?|days?|gb|mb|tb|hz|mbit|k\b|m\b|million|thousand|users|students|services|tests|regressions|flights|rows|readings|portals)/i;
const FROM_TO = /\bfrom\s+[~≈]?\d[\d,.]*\s*\S*\s+to\s+[~≈]?\d|\d+\s*(?:vs\.?|versus)\s*\d|\b\d+(?:\.\d+)?\s*%/i;
const OUTCOME_WORD = /\b(?:reduc\w+|cut(?:ting)?|improv\w+|increas\w+|eliminat\w+|remov\w+|prevent\w+|catch\w*|caught|freeing|extending|saving|accelerat\w+|enabl\w+|beating|bounded|flagging)\b/i;
const FUNCTIONAL = /\b(?:used by|adopted|passing|in production|for \d+|streamed|served|exposing|running|released|shipped)\b/i;
const VALIDATION = /\b(?:tested|tests?|validated|verification|ci\b|pipeline|review(?:ed)?|on-call|runbook|production|deployed|release|regressions?|hardware-in-the-loop|soak)\b/i;
const COLLAB = /\b(?:team|subteam|stakeholders?|customers?|with the|cross-functional|clients?|students)\b/i;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

export interface QualityContext { entryKind: string; technologies: readonly string[] }

/** Deterministic anchored ratings (0–4) with short justifications. */
export function heuristicQuality(text: string, ctx: QualityContext): QualityAssessment {
  const lower = text.toLowerCase();
  const techs = ctx.technologies.filter((t) => t && lower.includes(t.toLowerCase()));
  const methods = new Set((text.match(METHOD) ?? []).map((m) => m.toLowerCase()));
  const metric = METRIC.test(text);
  const n = words(text).length;
  const unknowns: string[] = [];

  const technicalDepth = clamp4(!techs.length && !methods.size ? (IMPL.test(text) ? 1 : 0)
    : (techs.length || methods.size ? 1 : 0) + (IMPL.test(text) ? 1 : 0) + (methods.size >= 1 ? 1 : 0) + (methods.size >= 2 && DESIGN.test(text) ? 1 : 0));
  const impact = clamp4(metric && FROM_TO.test(text) ? 4 : metric || (OUTCOME_WORD.test(text) && /\d/.test(text)) ? 3 : OUTCOME_WORD.test(text) || FUNCTIONAL.test(text) ? 2 : IMPL.test(text) ? 1 : 0);
  if (impact <= 2) unknowns.push("no measured outcome recorded");
  const ownership = clamp4(WEAK_OWN.test(text) ? 1 : OWN_LEAD.test(text) ? (COLLAB.test(text) || /\d+-person/.test(text) ? 4 : 3) : OWN_DESIGN.test(text) ? 3 : IMPL.test(text) ? 2 : 0);
  if (ownership <= 1) unknowns.push("personal ownership unclear");
  const specificity = clamp4(n < 7 ? 0 : (IMPL.test(text) || OWN_LEAD.test(text) ? 1 : 0) + (techs.length || methods.size ? 1 : 0) + (/\b(?:to|for|so that|that|which|by)\b/i.test(text) ? 1 : 0) + (metric && (techs.length || methods.size) ? 1 : 0));
  const professionalContext = clamp4((ctx.entryKind === "employment" ? 2 : 1) + (VALIDATION.test(text) ? 1 : 0) + (COLLAB.test(text) ? 1 : 0));

  const ratings = { technicalDepth, impact, ownership, specificity, professionalContext };
  const justifications: QualityAssessment["justifications"] = {
    technicalDepth: [techs.length ? `names ${techs.slice(0, 3).join(", ")}` : "", methods.size ? `method: ${[...methods].slice(0, 2).join(", ")}` : ""].filter(Boolean).join("; ") || "no named technology or method",
    impact: metric ? "states a measured result" : OUTCOME_WORD.test(text) ? "states an unquantified result" : "activity without a stated result",
    ownership: OWN_LEAD.test(text) ? "led or owned" : WEAK_OWN.test(text) ? "assisting role" : IMPL.test(text) ? "implemented personally (as written)" : "unclear",
  };
  return { ratings, justifications, score: qualityScore(ratings), basis: "heuristic", unknowns };
}

export function qualityScore(r: Record<QualityDimension, number>, weights: Record<QualityDimension, number> = QUALITY_WEIGHTS): number {
  const total = QUALITY_DIMENSIONS.reduce((s, d) => s + weights[d], 0) || 1;
  return Math.round(QUALITY_DIMENSIONS.reduce((s, d) => s + (weights[d] / total) * (r[d] / 4), 0) * 1000) / 1000;
}

/**
 * Combine model ratings with the deterministic proxy: each model rating is capped at proxy + 1.
 * "explained" contract (production): a rating without a written reason → proxy for that dimension.
 * "numeric" contract (lean writer): no reasons exist by design, so a valid number is used as-is (still capped); the reason
 * text was never read downstream, only its presence. The +1 cap stays the inflation guard in both contracts.
 */
export function capAiQuality(proxy: QualityAssessment, ai: Partial<Record<QualityDimension, { rating: number; why?: string }>> | null | undefined, contract: "explained" | "numeric" = "explained"): QualityAssessment {
  if (!ai) return proxy;
  const ratings = { ...proxy.ratings };
  const justifications = { ...proxy.justifications };
  let used = false;
  for (const d of QUALITY_DIMENSIONS) {
    const x = ai[d];
    if (!x || typeof x.rating !== "number" || !Number.isFinite(x.rating)) continue;
    if (contract === "explained" && !x.why?.trim()) continue;
    ratings[d] = clamp4(Math.min(x.rating, proxy.ratings[d] + 1));
    justifications[d] = x.why?.trim() ? x.why.slice(0, 200) : "model rating (numeric contract)";
    used = true;
  }
  return used ? { ratings, justifications, score: qualityScore(ratings), basis: "ai_capped", unknowns: proxy.unknowns } : proxy;
}

const FILLER = /\b(?:successfully|various|several|numerous|robust|seamless(?:ly)?|cutting-edge|innovative|leverag\w+|utiliz\w+|spearhead\w*|synerg\w+|dynamic|passionate|world-class|best-in-class|responsible for)\b/gi;

/** Deterministic writing-quality proxies (0–100). Role emphasis uses the matched requirement terms. */
export function writingQuality(text: string, opts: { matchedTerms?: readonly string[]; technologies?: readonly string[] } = {}): WritingAssessment {
  const w = words(text);
  const n = w.length;
  const flags: string[] = [];
  const lower = text.toLowerCase();
  const techHits = (opts.technologies ?? []).filter((t) => t && lower.includes(t.toLowerCase())).length + (text.match(METHOD)?.length ?? 0);
  const filler = text.match(FILLER) ?? [];
  if (filler.length) flags.push(`filler: ${[...new Set(filler.map((f) => f.toLowerCase()))].join(", ")}`);
  const startsWithVerb = /^[A-Z][a-z]+(?:ed|t|ilt|ote|ought|ran|led|ran|un)\b/.test(text.trim()) || IMPL.test(w[0] ?? "") || OWN_LEAD.test(w[0] ?? "");
  if (!startsWithVerb) flags.push("does not open with an action");
  if (/\b(?:I|my|me|we|our)\b/.test(text)) flags.push("first person");
  if (n > 42) flags.push("long (>42 words)");
  if (n < 8) flags.push("very short");
  const dims: Record<WritingDimension, number> = {
    technicalClarity: Math.min(100, 40 + techHits * 20 - filler.length * 10),
    informationDensity: Math.max(0, Math.min(100, 30 + ((techHits + (METRIC.test(text) ? 2 : 0) + (/\b(?:to|for|by|so that)\b/i.test(text) ? 1 : 0)) / Math.max(1, n / 10)) * 25 - filler.length * 15)),
    outcomeCommunication: METRIC.test(text) ? 95 : OUTCOME_WORD.test(text) ? 70 : FUNCTIONAL.test(text) ? 60 : 35,
    readability: n >= 10 && n <= 32 ? 95 : n <= 42 && n >= 8 ? 75 : 50,
    roleEmphasis: (opts.matchedTerms ?? []).some((t) => t && lower.slice(0, Math.max(60, Math.floor(text.length / 2))).includes(t.toLowerCase())) ? 95 : (opts.matchedTerms ?? []).some((t) => t && lower.includes(t.toLowerCase())) ? 75 : 50,
    language: Math.max(0, 100 - (startsWithVerb ? 0 : 25) - (/\b(?:I|my|me|we|our)\b/.test(text) ? 30 : 0) - (/\s{2,}|\.\.|,,/.test(text) ? 20 : 0)),
  };
  const score = Math.round(WRITING_DIMENSIONS.reduce((s, d) => s + WRITING_WEIGHTS[d] * dims[d], 0));
  return { score, dims, flags, band: score >= 85 ? "strong" : score >= 70 ? "inspect" : "repair" };
}
