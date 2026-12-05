/**
 * Resume Intelligence 2.0: central, versioned configuration. Every rubric,
 * weight, prompt version and model allocation lives here; results record the
 * versions they were computed with, and caches key on them, so changing a
 * number here invalidates exactly the results it affects.
 *
 * All weights are initial design hypotheses (see docs/RESUME_INTELLIGENCE.md),
 * not validated hiring probabilities.
 *
 * Client-safe: no node:* imports.
 */

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Bumped when the stored result shape of intelligence checks changes. */
export const INTEL_SCHEMA_VERSION = 1;
export const PROMPT_VERSIONS = {
  generate: "resume-generate-v3",
  freshGenerate: "resume-fresh-v1",
  hiringReview: "hiring-review-v2",
  condense: "resume-condense-v3",
  expand: "resume-expand-v3",
  letterGenerate: "letter-generate-v1",
  letterReview: "letter-review-v1",
  atsContext: "ats-context-v1",
} as const;

// ---------------------------------------------------------------------------
// ATS Compatibility rubric (deterministic)
// ---------------------------------------------------------------------------

export const ATS_CATEGORIES = ["mandatory", "skills", "parsing", "structure", "preferred", "experienceEducation", "terminology"] as const;
export type AtsCategory = typeof ATS_CATEGORIES[number];
export const ATS_RUBRIC = {
  id: "ats-compat-v1",
  version: 1,
  // terminology (M13) is not part of v1: weight 0, score null, hidden in the UI.
  weights: { mandatory: 30, skills: 20, parsing: 20, structure: 10, preferred: 10, experienceEducation: 10, terminology: 0 } satisfies Record<AtsCategory, number>,
  labels: {
    mandatory: "Mandatory qualifications", skills: "Relevant skills and terminology", parsing: "Parsing and text extraction",
    structure: "Section recognition and structure", preferred: "Preferred qualifications", experienceEducation: "Experience and education recognition",
    terminology: "Exact posting terminology",
  } satisfies Record<AtsCategory, string>,
  /** Credit per requirement status inside a qualification category. */
  credit: { satisfied: 1, partially_satisfied: 0.5, not_demonstrated: 0, unsupported: 0, ambiguous: 0.5 },
} as const;

/**
 * Contextual ATS rubric (M13A). Provisional weights from the M13 brief; NOT comparable with
 * ats-compat-v1 scores (different categories, evidence boundary and credit rules).
 * Requirements are partitioned so nothing is counted twice: every mandatory requirement is
 * scored once under "mandatory"; non-mandatory technology requirements under "skills";
 * other non-mandatory requirements under "preferred" (where transferable experience may earn
 * partial credit). "terminology" measures literal posting terms in the extractable text.
 * Recognition checks (titles, employers, dates, education) are folded into "structure".
 */
export const ATS_CONTEXT_RUBRIC = {
  id: "ats-context-v1",
  version: 1,
  weights: { mandatory: 30, skills: 20, preferred: 10, parsing: 20, terminology: 15, structure: 5, experienceEducation: 0 } satisfies Record<AtsCategory, number>,
  labels: {
    mandatory: "Mandatory qualifications", skills: "Technical skills (semantic)", preferred: "Preferred and transferable qualifications",
    parsing: "Parsing and text extraction", terminology: "Exact posting terminology", structure: "Structure and recognition", experienceEducation: "Experience and education recognition",
  } satisfies Record<AtsCategory, string>,
  /** Credit per match level for evidence visible in the document. Transferable never counts toward a mandatory requirement. */
  credit: { direct: 1, contextual: 0.75, mention_only: 0.35, transferable: 0.4 },
} as const;

// ---------------------------------------------------------------------------
// Hiring Manager Review rubric (model assesses anchored levels; code aggregates)
// ---------------------------------------------------------------------------

export const HIRING_CATEGORIES = [
  "technical_depth", "ownership_judgment", "impact", "role_relevance", "writing_quality", "prioritization", "credibility", "information_density", "differentiation", "visual_presentation",
] as const;
export type HiringCategory = typeof HIRING_CATEGORIES[number];
export const HIRING_RUBRIC = {
  // v2 (M12G): adds ownership and engineering judgment; "conciseness" became "information density", which
  // penalizes padding AND a sparse page that leaves relevant verified work out. v1 results are not comparable.
  id: "hiring-review-v2",
  version: 2,
  weights: {
    technical_depth: 15, ownership_judgment: 10, impact: 15, role_relevance: 15, writing_quality: 10, prioritization: 10, credibility: 10,
    information_density: 5, differentiation: 5, visual_presentation: 5,
  } satisfies Record<HiringCategory, number>,
  labels: {
    technical_depth: "Technical depth", ownership_judgment: "Ownership and engineering judgment", impact: "Achievement and impact", role_relevance: "Role relevance",
    writing_quality: "Specificity and writing quality", prioritization: "Content prioritization", credibility: "Credibility and authenticity",
    information_density: "Information density", differentiation: "Differentiation", visual_presentation: "Visual presentation",
  } satisfies Record<HiringCategory, string>,
  /** Anchors for levels 1 (poor) … 5 (exceptional). Level 3 is "adequate", not "average". */
  anchors: {
    technical_depth: [
      "Technologies are only named; no bullet explains what was engineered or how.",
      "A few bullets describe engineering work but stay at the level of tasks (\"worked on firmware\").",
      "Most bullets say what was built and with which tools; design decisions or constraints are rarely visible.",
      "The strongest work explains architecture, constraints, trade-offs or methods specifically enough for an engineer to judge it.",
      "Consistently specific engineering detail (constraints, design choices, validation) that a senior engineer would find credible and substantial.",
    ],
    impact: [
      "No outcomes: bullets list duties.",
      "Outcomes are vague (\"improved performance\") or missing on most bullets.",
      "Several bullets state concrete functional outcomes or verified numbers.",
      "Most important bullets end in a concrete, verifiable outcome (measured or functional) with its context.",
      "Outcomes are concrete, scaled appropriately (simulation vs. deployed is clear) and make the candidate's contribution unmistakable.",
    ],
    ownership_judgment: [
      "The candidate's own contribution is unclear: bullets read as team activities or duties.",
      "Some bullets state what the candidate did, but personal contribution and decisions are mostly ambiguous.",
      "Most bullets make the candidate's own contribution clear; engineering decisions are rarely visible.",
      "Ownership is clear and accurately scoped; several bullets show why an approach was chosen, a trade-off, debugging or validation judgment.",
      "Consistently clear, accurately scoped ownership with visible engineering judgment (constraints weighed, alternatives, validation) appropriate to the level.",
    ],
    role_relevance: [
      "The document reads as unrelated to the role.",
      "Some relevant material, but the role's core needs are buried or missing.",
      "The role's core needs are addressed by at least some prominent content.",
      "The most prominent content maps directly to the role's mandatory needs and domain.",
      "Every section is deliberately aimed at this role and seniority without stretching the evidence.",
    ],
    writing_quality: [
      "Errors, first person, or unreadable bullets.",
      "Generic filler, repeated verbs, empty adjectives or awkward phrasing are common.",
      "Clear and professional with occasional filler, repetition or vague phrasing.",
      "Specific, varied and professional throughout; bullets name concrete systems, methods and results.",
      "Reads like a skilled technical editor wrote it in the candidate's own credible voice.",
    ],
    prioritization: [
      "Weak or irrelevant content dominates; strongest work is missing or buried.",
      "Strong work exists but is placed below weaker material.",
      "Reasonable order; some low-value content still takes valuable space.",
      "Strongest, most relevant content leads each section; little wasted space.",
      "Every line earns its space; order and selection make the strongest case for this role.",
    ],
    credibility: [
      "Claims look inflated, contradictory or implausible.",
      "Several claims overstate ownership, scope or production status.",
      "Mostly credible; a few claims are ambiguous about scope or status.",
      "Claims are specific, consistent and appropriately scoped (prototype vs. production is clear).",
      "Every claim is specific, verifiable and modestly stated; nothing reads as padding.",
    ],
    visual_presentation: [
      "Layout problems (overflowing pages, broken structure) would hurt a human reader.",
      "Dense or uneven layout; hard to skim.",
      "Standard, skimmable layout with minor density or balance issues.",
      "Clean, balanced, skimmable layout within the page target.",
      "Exemplary layout: balanced density, clear hierarchy, fits the target exactly.",
    ],
    information_density: [
      "Mostly padding, or a sparse page that leaves out substantial relevant work the evidence supports.",
      "Noticeable waste: long low-value lines or repetition, or clearly unused space while relevant verified evidence is left out or compressed into vague one-liners.",
      "Reasonable density; some lines could be tightened, or some space and relevant evidence go unused.",
      "Dense with substance: each line carries specific information and the available space is used for relevant work.",
      "Every line carries relevant, specific information; space is fully and deliberately used without padding.",
    ],
    differentiation: [
      "Indistinguishable from a generic résumé for the role.",
      "Little that would make a reviewer remember this candidate.",
      "One or two distinctive accomplishments are visible.",
      "Distinctive accomplishments are prominent and specific.",
      "A clear, memorable professional story that sets the candidate apart among peers at this level.",
    ],
  } satisfies Record<HiringCategory, readonly string[]>,
} as const;

// ---------------------------------------------------------------------------
// Overall Resume Score
// ---------------------------------------------------------------------------

/**
 * ATS measures machine readability and requirement coverage; the Hiring
 * Manager Review measures the human document. They overlap on "role relevance"
 * vs. "qualification alignment" by design but at different levels (coverage
 * presence vs. how convincingly it is shown), so the overlap is kept small.
 */
export const OVERALL_WEIGHTS = { id: "overall-v1", version: 1, ats: 0.4, hiring: 0.6 } as const;

// ---------------------------------------------------------------------------
// Cover letter rubric
// ---------------------------------------------------------------------------

export const LETTER_CATEGORIES = ["alignment", "persuasiveness", "evidence", "authenticity", "writing_quality", "complements_resume", "structure"] as const;
export type LetterCategory = typeof LETTER_CATEGORIES[number];
export const LETTER_RUBRIC = {
  id: "letter-review-v1",
  version: 1,
  weights: { alignment: 20, persuasiveness: 20, evidence: 15, authenticity: 15, writing_quality: 10, complements_resume: 10, structure: 10 } satisfies Record<LetterCategory, number>,
  labels: {
    alignment: "Role and company alignment", persuasiveness: "Persuasiveness", evidence: "Supporting evidence", authenticity: "Authenticity and voice",
    writing_quality: "Writing quality", complements_resume: "Complements the résumé", structure: "Structure and conciseness",
  } satisfies Record<LetterCategory, string>,
  anchors: {
    alignment: [
      "Could be sent to any employer unchanged.", "Names the role and company but connects nothing specific.", "Connects some experience to the posting's stated needs.",
      "Clearly connects the candidate's strongest relevant work to this role's main responsibilities.", "Specific, accurate connection to this role and employer throughout, using only verifiable information.",
    ],
    persuasiveness: [
      "No argument for the candidate.", "Asserts suitability without showing it.", "A reasonable case with some unsupported or generic claims.",
      "A clear, evidence-led case for why the candidate would do this job well.", "Compelling, concise and memorable while staying factual.",
    ],
    evidence: [
      "No concrete evidence.", "Vague references to experience.", "Some specific accomplishments.", "Well-chosen, specific, verified accomplishments.", "The most relevant verified evidence, contextualized beyond what the résumé shows.",
    ],
    authenticity: [
      "Template or AI-sounding throughout.", "Clichés and over-formal phrasing dominate.", "Mostly natural with some stock phrases.", "Natural, specific voice; no clichés.", "Distinctly the candidate's own credible voice.",
    ],
    writing_quality: [
      "Errors or hard to read.", "Wordy or awkward.", "Clear and correct.", "Concise and polished.", "Exceptional clarity and economy.",
    ],
    complements_resume: [
      "Restates the résumé line by line.", "Mostly repeats résumé bullets.", "Some added context beyond the résumé.", "Adds motivation and context the résumé cannot.", "Fully complementary: explains the why and how behind the résumé's what.",
    ],
    structure: [
      "No discernible structure or far too long.", "Weak opening or closing; redundant paragraphs.", "Standard structure; some redundancy.", "Strong opening, distinct paragraphs, brief close.", "Every paragraph has one clear job; ideal length.",
    ],
  } satisfies Record<LetterCategory, readonly string[]>,
} as const;

/** Anchored level (1-5) → category score (0-100). */
export const levelScore = (level: number) => Math.max(0, Math.min(100, Math.round(level * 20)));

// ---------------------------------------------------------------------------
// Quality modes and model allocation
// ---------------------------------------------------------------------------

export const QUALITY_MODES = ["quick", "professional", "deep"] as const;
export type QualityMode = typeof QUALITY_MODES[number];
export const isQualityMode = (v: unknown): v is QualityMode => typeof v === "string" && (QUALITY_MODES as readonly string[]).includes(v);
export const QUALITY_MODE_LABEL: Record<QualityMode, string> = {
  quick: "Quick (lower-cost model)",
  professional: "Professional (GPT-6.2 Sol, medium reasoning)",
  deep: "Deep (GPT-6.2 Sol, high reasoning)",
};

export type IntelOperation = "generate" | "hiringReview" | "condense" | "letterGenerate" | "letterReview" | "atsContext";
/** Writing operations vs. critique operations: they can run on different models (M12H allocation). */
export const isCritic = (op: IntelOperation) => op === "hiringReview" || op === "letterReview";

/**
 * What a mode runs on. "codex" means the Codex CLI on the owner's ChatGPT plan
 * (no per-call charge, counts against plan allowance); "auto" means the
 * existing Gemini router (free tier, owner consent required).
 */
export interface ModelChoice { provider: "codex" | "auto"; model: string; effort: "low" | "medium" | "high" | null; label: string }

export interface IntelConfig {
  solModel: string; defaultMode: QualityMode; quickProvider: "auto" | "codex"; quickCodexModel: string;
  /** Professional-mode model per role; default: solModel for both (see docs/RESUME_INTELLIGENCE.md §2 for the benchmark status). */
  writerModel: string; criticModel: string;
  /** M13: contextual ATS interpretation model (PROREZ_INTEL_ATS_MODEL; default: the critic model). */
  atsModel: string;
  /**
   * M13: planning model (PROREZ_INTEL_PLANNER_MODEL). Reserved: planning is deterministic in M13
   * (lib/intelligence/plan.ts) and makes no model call; the setting is recorded, not used.
   */
  plannerModel: string | null;
}

export function intelConfigFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): IntelConfig {
  return {
    solModel: env.PROREZ_INTEL_SOL_MODEL?.trim() || "gpt-6.2-sol",
    defaultMode: isQualityMode(env.PROREZ_INTEL_DEFAULT_MODE) ? env.PROREZ_INTEL_DEFAULT_MODE : "professional",
    // Quick mode: the existing Gemini router by default, or a lighter Codex model when Gemini is not wanted.
    quickProvider: env.PROREZ_INTEL_QUICK_PROVIDER === "codex" ? "codex" : "auto",
    quickCodexModel: env.PROREZ_INTEL_QUICK_CODEX_MODEL?.trim() || "gpt-6-luna",
    writerModel: env.PROREZ_INTEL_WRITER_MODEL?.trim() || env.PROREZ_INTEL_SOL_MODEL?.trim() || "gpt-6.2-sol",
    criticModel: env.PROREZ_INTEL_CRITIC_MODEL?.trim() || env.PROREZ_INTEL_SOL_MODEL?.trim() || "gpt-6.2-sol",
    atsModel: env.PROREZ_INTEL_ATS_MODEL?.trim() || env.PROREZ_INTEL_CRITIC_MODEL?.trim() || env.PROREZ_INTEL_SOL_MODEL?.trim() || "gpt-6.2-sol",
    plannerModel: env.PROREZ_INTEL_PLANNER_MODEL?.trim() || null,
  };
}

/** Builds an env-aware label for a quality mode and operation (honors PROREZ_INTEL_* overrides, LIVE-08). */
export function modeLabel(mode: QualityMode, config: IntelConfig = intelConfigFromEnv(), operation: IntelOperation = "hiringReview"): string {
  const choice = modelFor(mode, config, operation);
  const tier = mode === "quick" ? "Quick" : mode === "deep" ? "Deep" : "Professional";
  return `${tier} (${choice.label})`;
}

/** Configured model choices per Studio intelligence operation for a given mode (LIVE-08). */
export function operationModels(mode: QualityMode, config: IntelConfig = intelConfigFromEnv()) {
  return {
    atsContext: modelFor(mode, config, "atsContext"),
    generate: modelFor(mode, config, "generate"),
    hiringReview: modelFor(mode, config, "hiringReview"),
    letterGenerate: modelFor(mode, config, "letterGenerate"),
    letterReview: modelFor(mode, config, "letterReview"),
  };
}

/** The model a mode uses for an operation. Never escalates on its own: "deep" only when asked. */
export function modelFor(mode: QualityMode, config: IntelConfig, operation: IntelOperation): ModelChoice {
  if (mode === "quick") {
    return config.quickProvider === "codex"
      ? { provider: "codex", model: config.quickCodexModel, effort: "low", label: `${config.quickCodexModel} (low)` }
      : { provider: "auto", model: "gemini", effort: null, label: "Gemini router (free tier)" };
  }
  const effort = mode === "deep" ? "high" : "medium";
  const model = operation === "atsContext" ? config.atsModel : isCritic(operation) ? config.criticModel : config.writerModel;
  return { provider: "codex", model, effort, label: `${model} (${effort})` };
}

// ---------------------------------------------------------------------------
// Page utilization and corrective passes (M12C/M12D)
// ---------------------------------------------------------------------------

/**
 * Target share of the usable printable height for the LAST page of a
 * document at its page target. An engineering hypothesis, not a résumé
 * standard: below `min` with unused relevant verified evidence, generation may
 * spend one corrective pass expanding; whitespace is fine when evidence runs out.
 */
export interface PageFillConfig { id: string; min: number; max: number; maxCorrectivePasses: number }
export function pageFillFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): PageFillConfig {
  const num = (v: string | undefined, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(hi, Math.max(lo, n)) : d; };
  return {
    id: "page-fill-v1",
    min: num(env.PROREZ_INTEL_FILL_MIN, 0.85, 0.5, 0.99),
    max: num(env.PROREZ_INTEL_FILL_MAX, 0.97, 0.6, 1),
    maxCorrectivePasses: Math.round(num(env.PROREZ_INTEL_CORRECTIVE_PASSES, 1, 0, 2)),
  };
}

export type FillStatus = "overflow" | "underfilled" | "within_target" | "full";
/** Fill relative to the page target: (pages − 1 + last-page utilization) / target. */
export function fillStatus(pages: number, lastPageUtilization: number, target: number, cfg: Pick<PageFillConfig, "min" | "max">): { fill: number; status: FillStatus } {
  if (pages > target) return { fill: 1 + (pages - target - 1 + lastPageUtilization) / target, status: "overflow" };
  const fill = Math.round(((pages - 1 + lastPageUtilization) / target) * 1000) / 1000;
  return { fill, status: fill < cfg.min ? "underfilled" : fill > cfg.max ? "full" : "within_target" };
}

// ---------------------------------------------------------------------------
// Repeat-review variation (M12B)
// ---------------------------------------------------------------------------

/**
 * Score changes smaller than these are reported as "within review noise".
 * Hiring scores move in steps of 0.2 × category weight per level (1–3 points
 * here); the 2026-12-04 repeat review moved two categories by one level
 * (net 1 point). Provisional until the M12H repeatability runs refine it
 * (docs/benchmarks/). ATS is deterministic: any change on the same basis is real.
 */
export const REVIEW_NOISE = { id: "noise-v1", hiringPoints: 4, overallPoints: 3, letterPoints: 4, atsPoints: 0 } as const;
