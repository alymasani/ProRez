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

/**
 * Cover Letter Studio writer and reviewer versions (CL2/CL3). v1 = CL-A, the pre-CL behaviour, and stays the default
 * until the CL-B comparison is accepted: PROREZ_LETTER_WRITER=v2 / PROREZ_LETTER_REVIEW=v2 select the new ones.
 */
export const LETTER_VERSIONS = {
  v1: { writer: "letter-generate-v1", skill: "cover-letter-writer", review: "letter-review-v1" },
  v2: { writer: "letter-generate-v2", skill: "cover-letter-writer-v2", review: "letter-review-v2" },
  v3: { writer: "letter-generate-v3.1", skill: "cover-letter-writer-v3", review: "letter-review-v3.1" },
  /** Cover Letter Studio V2: Personal Intelligence, in-call narrative plan, employer sources, five-test critique. */
  v4: { writer: "letter-generate-v4.3", skill: "cover-letter-writer-v4", review: "letter-review-v4.3" },
} as const;
export type LetterVersion = keyof typeof LETTER_VERSIONS;
export const letterWriterFromEnv = (env: Record<string, string | undefined> = process.env): LetterVersion =>
  env.PROREZ_LETTER_WRITER === "v4" ? "v4" : env.PROREZ_LETTER_WRITER === "v3" ? "v3" : env.PROREZ_LETTER_WRITER === "v2" ? "v2" : "v1";
export const letterReviewFromEnv = (env: Record<string, string | undefined> = process.env): LetterVersion =>
  env.PROREZ_LETTER_REVIEW === "v4" ? "v4" : env.PROREZ_LETTER_REVIEW === "v3" ? "v3" : env.PROREZ_LETTER_REVIEW === "v2" ? "v2" : "v1";

// ---------------------------------------------------------------------------
// ATS Compatibility rubric (deterministic)
// ---------------------------------------------------------------------------

export const ATS_CATEGORIES = ["mandatory", "skills", "parsing", "structure", "preferred", "experienceEducation", "terminology"] as const;
export type AtsCategory = typeof ATS_CATEGORIES[number];
/** How posting skills are matched. Not part of the review key: a stored review is rescored by code instead of going stale. */
export const ATS_MATCHING = "meaning-v2";
/** The owner's minimum and target for the deterministic ATS score (goals, not pass marks). */
export const ATS_GOAL = { min: 75, target: 80 } as const;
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

/**
 * letter-review-v2 (CL3): the same seven categories and weights as v1; only the anchors change (CL1_AUDIT.md §5).
 * Company knowledge is credited only when sourced, motivation is never required, authenticity does not presume a voice
 * the reviewer cannot know, brevity that makes the case is not penalised, and factual problems are reported as issues,
 * not folded into style scores. Not directly comparable with v1 scores.
 */
export const LETTER_RUBRIC_V2 = {
  id: "letter-review-v2",
  version: 2,
  weights: LETTER_RUBRIC.weights,
  labels: {
    alignment: "Role relevance", persuasiveness: "Persuasiveness", evidence: "Evidence selection", authenticity: "Authenticity and motivation",
    writing_quality: "Writing quality", complements_resume: "Complements the résumé", structure: "Structure and economy",
  } satisfies Record<LetterCategory, string>,
  anchors: {
    alignment: [
      "Could be sent for any role unchanged.", "Names the role but connects little of the candidate's work to it.", "Connects some experience to the posting's stated work.",
      "Connects the candidate's most relevant work to this role's main responsibilities.", "Specific, accurate connection to this role's work throughout; any employer detail beyond the posting is sourced. Not knowing the employer personally is never a deficiency.",
    ],
    persuasiveness: [
      "No argument for the candidate.", "Asserts suitability without showing it.", "A reasonable case weakened by generic or unsupported claims.",
      "A clear case: the reader can see why this person would do this work well.", "A compelling, specific case a hiring manager would remember, built from demonstrated judgment and results.",
    ],
    evidence: [
      "No concrete evidence.", "Vague references to experience.", "Specific accomplishments, but not the most relevant ones.",
      "Well-chosen, accurately described evidence for this role.", "The strongest relevant evidence from the whole record, described with its real scope and context.",
    ],
    authenticity: [
      "Template-like or clichéd throughout, or invents personal motivation.", "Stock phrasing and generic enthusiasm dominate.", "Mostly natural; some stock framing or unspecific interest.",
      "Natural and specific; any motivation stated is concrete and plausible for this candidate.", "Reads as a specific person; motivation, when present, is concrete and consistent with what the candidate has confirmed. A letter that states no motivation can still reach this level.",
    ],
    writing_quality: [
      "Errors or hard to read.", "Wordy or awkward.", "Clear and correct.", "Concise and polished.", "Exceptional clarity and economy.",
    ],
    complements_resume: [
      "Restates the résumé line by line.", "Mostly repeats résumé bullets.", "Some context beyond the résumé.",
      "Adds reasoning, constraints or connections the résumé cannot show.", "Fully complementary: explains the why and how behind the résumé's what, or brings in relevant evidence the résumé omits.",
    ],
    structure: [
      "No discernible structure, or far too long.", "Weak opening or closing; redundant paragraphs.", "Standard structure; some redundancy or formulaic framing.",
      "Purposeful opening, distinct paragraphs, brief close.", "Every paragraph has one clear job; the length suits the content (a short letter that makes its case is not penalised).",
    ],
  } satisfies Record<LetterCategory, readonly string[]>,
} as const;
/**
 * letter-review-v3.1 (experimental): evaluates personal voice & human naturalness distinctly,
 * penalizes technical case-study drift (>1 paragraph on one project's architecture), invented
 * employer-specific technical motivations (never rewarded under alignment), lack of personality,
 * résumé repetition, and forced bridges. Requires textual evidence for authenticity judgments.
 * Off by default until offline + owner A/B qualification completes.
 */
export const LETTER_RUBRIC_V3 = {
  id: "letter-review-v3.1",
  version: 3,
  // Owner-specified v3.1 evaluation weights (sum = 100; persuasiveness scored diagnostically without double-counting).
  weights: {
    authenticity: 25,
    alignment: 25,
    evidence: 20,
    writing_quality: 15,
    complements_resume: 10,
    structure: 5,
    persuasiveness: 0,
  } satisfies Record<LetterCategory, number>,
  labels: {
    alignment: "Employer and role alignment",
    persuasiveness: "Hiring-manager interest & technical balance (diagnostic)",
    evidence: "Specific evidence and achievements",
    authenticity: "Authentic personal voice",
    writing_quality: "Natural writing and readability",
    complements_resume: "Avoidance of résumé repetition",
    structure: "Conciseness & adaptive narrative structure",
  } satisfies Record<LetterCategory, string>,
  anchors: {
    alignment: [
      "Generic, fails the employer-swap test, relies on forced bridges, equates academic work with production infrastructure, or invents unsupported company-specific motivations.",
      "Names the role but relies on superficial tech/industry matching, fails the employer-swap test, or claims unconfirmed technical curiosity about the employer's systems.",
      "Connects experience to the role's work with minor forced bridging, overly learner-focused framing, or limited employer specificity.",
      "Passes the employer-swap test with honest, grounded transferable engineering alignment integrated across the narrative and balanced contribution/curiosity.",
      "Effortless, grounded transferable engineering & role alignment throughout the letter that clearly passes the employer-swap test while never fabricating personal interest or overstating scope.",
    ],
    persuasiveness: [
      "No credible case, or reads like a dry engineering case study devoid of who the candidate is.",
      "Technical specification dump, exaggerated self-promotion, or overly passive learner framing without conveying concrete contribution.",
      "Technically credible, but implementation details or learner-heavy framing overshadow why the employer should interview the candidate.",
      "Compelling balance: confident, evidence-grounded engineering capability and curiosity support a clear sense of who the candidate is.",
      "Memorable, grounded introduction a hiring manager would genuinely want to meet — transferable engineering judgment and confidence serve the personal story.",
    ],
    evidence: [
      "No concrete evidence or factual issues.",
      "Vague references, or spends multiple paragraphs unpacking one project's internal architecture.",
      "Accurate examples, but includes excessive implementation detail or repeats résumé bullets.",
      "Selective, grounded examples with exact scope preserved and zero architectural bloat.",
      "The strongest selective evidence from the record — every technical detail earns its place and supports the personal narrative.",
    ],
    authenticity: [
      "AI-sounding throughout: forced introspection, verbatim Voice Profile parroting, generic enthusiasm, or dry report with zero personality.",
      "Either stiffly self-conscious ('I find satisfaction in...') OR overly dry technical case study with no warmth or personal voice.",
      "Mostly natural, but lacks genuine personality/energy or has minor rehearsed/formulaic phrasing.",
      "Natural human voice with genuine warmth and personality; zero Voice Profile parroting (cap here if no owner writing samples exist).",
      "Unmistakably personal, warm, direct, and consistent with confirmed owner writing samples — backed by specific textual evidence.",
    ],
    writing_quality: [
      "Awkward, cluttered, generic corporate phrasing, or deliberate grammatical errors.",
      "Stiff essay cadence, overly dense technical prose, or uniform report-like sentences.",
      "Clear and readable, with some mechanical transitions or repetitive sentence shapes.",
      "Clean, warm, well-paced professional prose that sounds like the candidate organized their thoughts carefully.",
      "Effortless, natural, engaging prose with varied rhythm and zero corporate polish or filler.",
    ],
    complements_resume: [
      "Restates résumé bullets line by line.",
      "Mostly paraphrases résumé bullets or implementation details already on the résumé.",
      "Adds some context beyond the résumé, with one repetitive paragraph.",
      "Explains motivation, mindset, or constraints the résumé cannot show.",
      "Fully complementary: zero résumé-bullet restatement; reveals the person and judgment behind the résumé.",
    ],
    structure: [
      "Opens like technical documentation/abstract engineering observation without introducing the applicant & role, uses a rigid template, or lets one project dominate 2–3 paragraphs.",
      "Weak or technical-doc opening, rigid template structure, weak narrative coherence, or one technical deep dive crowding out the personal story.",
      "Workable flow with a serviceable opening, some mechanical transitions, or slight imbalance toward technical description.",
      "Strong, natural personal opening (applicant + role + reason), coherent narrative around 200–300 words where technical examples support the story.",
      "Compelling, adaptive personal opening and effortless narrative coherence that makes a hiring manager genuinely want to learn more about the applicant.",
    ],
  } satisfies Record<LetterCategory, readonly string[]>,
} as const;
/**
 * letter-review-v4.3: the v3.1 rubric with the owner's length (350-400 words, one page, no padding; 2026-12-24). Under the
 * old anchor a letter of the requested length lost structure points.
 */
export const LETTER_RUBRIC_V4 = {
  ...LETTER_RUBRIC_V3,
  id: "letter-review-v4.3",
  anchors: {
    ...LETTER_RUBRIC_V3.anchors,
    structure: LETTER_RUBRIC_V3.anchors.structure.map((a) => a.replace("coherent narrative around 200–300 words", "coherent narrative of about 350–400 words on one page, with no padding or repetition,")),
  },
};
// v4 scores on the CL3.1 categories and weights; its five qualitative tests are reported beside the score, not folded into it.
export const letterRubric = (v: LetterVersion) => (v === "v4" ? LETTER_RUBRIC_V4 : v === "v3" ? LETTER_RUBRIC_V3 : v === "v2" ? LETTER_RUBRIC_V2 : LETTER_RUBRIC);

// ---------------------------------------------------------------------------
// M17 Studio generate + critique (STUDIO_GENERATE_AND_CRITIQUE_PLAN.md S1–S8). Every new engine is behind a flag whose
// default keeps today's behaviour; activation is a separate owner approval.
// ---------------------------------------------------------------------------

/** Studio generator: `m14` (default: ATS interpretation first, then M14B / the composer flag), or direct generation. */
export const GENERATORS = ["m14", "direct-v1", "direct-v2.1"] as const;
export type Generator = typeof GENERATORS[number];
export function generatorFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): Generator {
  const v = env.PROREZ_INTEL_GENERATOR?.trim();
  return (GENERATORS as readonly string[]).includes(v ?? "") ? (v as Generator) : "m14";
}
export const isDirectGenerator = (g: Generator) => g !== "m14";

/** Review engine: `v2` (default: hiring-review-v2 + ats-context-v1 + overall-v1) or `v3` (hiring-review-v3 + ats-context-v2 + overall-v2). */
export type ReviewEngine = "v2" | "v3";
export function reviewEngineFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): ReviewEngine {
  return env.PROREZ_INTEL_REVIEW_ENGINE?.trim() === "v3" ? "v3" : "v2";
}
/** Critique path: `separate` (default: ATS context call when not cached, then the HM review) or `combined` (one call; needs engine v3). */
export type CritiqueMode = "separate" | "combined";
export function critiqueModeFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): CritiqueMode {
  return env.PROREZ_INTEL_CRITIQUE?.trim() === "combined" && reviewEngineFromEnv(env) === "v3" ? "combined" : "separate";
}

/**
 * 2026-12-09 Stage 1 corrections: v2.1 interpretation (requirement categories; behaviours and responsibilities never
 * blockers), an HM prompt without ATS statuses (v3.1), and the combined prompt that embeds both (v1.1). Bumping these ids
 * invalidates every cached interpretation and review made with the earlier prompts. Rubric weights are unchanged.
 */
export const PROMPT_VERSIONS_V3 = {
  /** Unchanged by the 2026-12-24 suggestion rules (same scores and schema): a new id would mark every stored review stale. */
  hiringReview: "hiring-review-v3.1",
  atsContext: "ats-context-v2.1",
  critique: "resume-critique-v1.1",
} as const;

/**
 * Contextual ATS v2 (D2): the same categories and weights as v1, regrouped. Qualification match (mandatory, skills,
 * preferred, terminology; renormalised within the group) is shown apart from file compatibility (parsing, structure),
 * which never stands in for suitability. Responsibilities the hire must perform are requirements.
 */
export const ATS_CONTEXT_RUBRIC_V2 = {
  ...ATS_CONTEXT_RUBRIC,
  id: "ats-context-v2.1",
  version: 2,
  groups: {
    qualification: ["mandatory", "skills", "preferred"] as const,
    file: ["parsing", "structure"] as const,
  },
  /** Credit when a requirement's parts are shown only by different units (never by one): partial at most. */
  separateContextsCredit: 0.4,
} as const;

/**
 * Qualification scoring (qualification-v2.1, 2026-12-10, after cross-role acceptance). Applies to an ats-context-v2.x
 * interpretation; the interpretation (prompt + its rubric id) is unchanged, so cached interpretations stay valid while
 * reviews scored by older rules do not.
 *
 *   unit   = one distinct capability: a facet of a requirement, an alternative group, or a whole atomic requirement.
 *            Duplicates count once, in their most important group: units with the same terms (identical term sets), or
 *            term-less units whose wording is contained, as a phrase, in the other's ("distributed systems" in "building
 *            blocks of distributed systems"; never "document design" vs "design documents").
 *   credit = the best evidence the SUBMITTED page shows for the unit, shared by its duplicates (never a sum):
 *            direct 1 · contextual 0.75 · transferable 0.4 (never "demonstrated") · named on the page without described work 0.35 · none 0.
 *   weight = by the unit's group: mandatory 3 (qualifications + core duties) · skills 2 (preferred technologies) ·
 *            preferred 1 (other preferred qualifications + professional behaviours). A group's influence is the weight of
 *            the units it actually has: one obscure preferred tool can never carry a fixed share of the headline.
 *   score  = 100 × Σ weight × credit / Σ weight. Keyword discoverability, file compatibility and employer background are
 *            never inputs. Unknown units count 0 and are reported as unknownShare (weight on units with no evidence anywhere).
 *   context constraints ("at scale") are met only by a page bullet that cites the same accomplishment (or a record unit of
 *            the same structured contribution) as the capability's evidence and itself shows the constraint.
 */
/**
 * A qualification rubric: every number the deterministic scorer uses. Historical rubrics stay defined so saved
 * interpretations can be rescored exactly (replay) and old scores are never silently reinterpreted.
 */
export interface QualRubric {
  id: string;
  /** Importance weight of a distinct capability by group; `behaviour` = professional behaviours (preferred group). */
  weights: { mandatory: number; skills: number; preferred: number; behaviour: number };
  /** Satisfaction credit by best evidence level on the document (see the rubric comments). */
  credit: { direct: number; contextual: number; transferable: number; mention_only: number; term: number };
  /** Credit of a requirement-level context ("at scale") shown by linked work. */
  constraintCredit: number;
  /** Credit of a degree program shown on the page whose completion is not established (in progress or undated). */
  degreeInProgressCredit: number;
  /** A completed degree (end date passed) counts as demonstrated. */
  degreeCompletedCredit: number;
  /** Named-on-the-page credit only when the owner's record names the term too (a keyword the record does not support earns 0). */
  termNeedsRecord: boolean;
  /**
   * qualification-v3.1: deterministic fallback when the interpretation left a unit unmatched. A described page bullet
   * (verified master text) naming the unit's concept, or a concept that curated-SATISFIES it at ≥ 0.85, earns contextual
   * credit; a TRANSFERS relation earns transferable credit. Skills-list mentions never count (they stay "named only").
   */
  semanticBackstop?: boolean;
  /**
   * qualification-v3.2: evidence is judged on meaning. A requirement's general term and its examples are one capability;
   * a validated, quoted match speaks to every capability it was made for, while a NAMED technology must still be named by
   * the evidence (or a curated equivalent); student standing comes from education dates; required years need dated work;
   * and what code cannot settle is "needs checking", never missing.
   */
  meaning?: boolean;
  /** A context ("at scale") counts only when the cited RECORD unit itself states it, not just the page wording. */
  constraintNeedsRecord: boolean;
  /**
   * Evidence routing (v3): an experience reference's text includes its dates and location (an enrolment quote such as
   * "Expected Jan. 2028" is in the record), and a validated match is routed to a requirement's term unit when the
   * evidence names that term's words in any inflection ("Designed … data-processing pipeline" → "design", "data
   * pipelines"), not only the exact posting spelling. Contextual matches by definition do not use the exact term.
   */
  routing: 2 | 3;
}

export const QUALIFICATION_RUBRIC_V2_1: QualRubric = {
  id: "qualification-v2.1",
  weights: { mandatory: 3, skills: 2, preferred: 1, behaviour: 1 },
  credit: { direct: 1, contextual: 0.75, transferable: 0.4, mention_only: 0.35, term: 0.35 },
  constraintCredit: 0.75, degreeInProgressCredit: 0.75, degreeCompletedCredit: 0.75, termNeedsRecord: false, constraintNeedsRecord: false, routing: 2,
};

/**
 * qualification-v3 (M17 closure; docs/m17/QUALIFICATION_V3_RESULTS.md). Changes from v2.1, each tied to an audited defect:
 * - contextual = direct (1.0): the validator marks a match "contextual" when the posting's exact wording is absent from the
 *   evidence, so 0.75 was a terminology penalty, not an evidence-quality one. Context ("at scale", "production") is
 *   scored separately by constraint units.
 * - transferable 0.5 (was 0.4): related work is half-credit, never equivalent; bounded so it cannot reach "demonstrated".
 * - named-only 0.25 (was 0.35), and only when the owner's record also names it: unsupported keywords earn nothing.
 * - a constraint counts only when the cited record unit itself states it (page wording alone cannot add "at scale").
 * - a completed degree counts in full; one in progress (or undated) keeps 0.75.
 * - routing 3: experience dates and location are evidence text; matches route to term units by stemmed words.
 * Weights are unchanged (3/2/1, behaviours 1): sensitivity analysis showed rankings stable under flat weights.
 * Calibration status: provisional. Validated behaviour (invariants, degradation), not hiring outcomes.
 */
export const QUALIFICATION_RUBRIC_V3: QualRubric = {
  id: "qualification-v3",
  weights: { mandatory: 3, skills: 2, preferred: 1, behaviour: 1 },
  credit: { direct: 1, contextual: 1, transferable: 0.5, mention_only: 0.25, term: 0.25 },
  constraintCredit: 1, degreeInProgressCredit: 0.75, degreeCompletedCredit: 1, termNeedsRecord: true, constraintNeedsRecord: true, routing: 3,
};

/**
 * qualification-v3.1 (2026-12-21 ATS scoring audit, docs/m22/ATS_SCORING_AUDIT.md §3): v3 plus the deterministic semantic
 * backstop. Weights and credits are unchanged; it only stops crediting 0 for a unit the page's described work plainly
 * shows (Python for "a programming language", Git for "version control", STM32H7 for "ARM Cortex-M").
 */
export const QUALIFICATION_RUBRIC_V3_1: QualRubric = { ...QUALIFICATION_RUBRIC_V3, id: "qualification-v3.1", semanticBackstop: true };

/**
 * qualification-v3.2 (2026-12-24, docs/m22/QUALIFICATION_MATCHING_FIX.md): v3.1 plus meaning-based matching. Weights and
 * credits are unchanged. It can lower a score too: a match whose evidence never names the named technology no longer counts.
 */
export const QUALIFICATION_RUBRIC_V3_2: QualRubric = { ...QUALIFICATION_RUBRIC_V3_1, id: "qualification-v3.2", meaning: true };

export const QUALIFICATION_RUBRICS: Record<string, QualRubric> = { [QUALIFICATION_RUBRIC_V2_1.id]: QUALIFICATION_RUBRIC_V2_1, [QUALIFICATION_RUBRIC_V3.id]: QUALIFICATION_RUBRIC_V3, [QUALIFICATION_RUBRIC_V3_1.id]: QUALIFICATION_RUBRIC_V3_1, [QUALIFICATION_RUBRIC_V3_2.id]: QUALIFICATION_RUBRIC_V3_2 };

/** The rubric new assessments use. Deterministic: changing it never invalidates a hiring-manager review (see cache.ts). */
export const QUALIFICATION_RUBRIC: QualRubric = QUALIFICATION_RUBRIC_V3_2;
/** Calibration status shown with every qualification and overall percentage. */
export const QUALIFICATION_CALIBRATION = "provisional" as const;

export const HIRING_CATEGORIES_V3 = [
  "direct_relevance", "transferable_significance", "engineering_depth", "accomplishment_strength", "differentiation", "credibility",
  "writing_quality", "persuasiveness", "ownership_judgment", "content_prioritization", "information_density", "visual_presentation",
] as const;
export type HiringCategoryV3 = typeof HIRING_CATEGORIES_V3[number];
/**
 * hiring-review-v3 (D3). Weights total 100, set by judgment (not tuned on any benchmark document). Related qualities are
 * assigned to ONE category each so nothing is counted twice: selection, experience allocation, project choice, skills
 * coherence and the opportunity cost of weak content are all "content prioritization"; technical communication is
 * "engineering depth"; attribution is "credibility" (scope) and "ownership" (what the candidate personally did).
 */
export const HIRING_RUBRIC_V3 = {
  id: "hiring-review-v3",
  version: 3,
  weights: {
    direct_relevance: 15, transferable_significance: 8, engineering_depth: 13, accomplishment_strength: 13, differentiation: 7, credibility: 10,
    writing_quality: 9, persuasiveness: 8, ownership_judgment: 7, content_prioritization: 5, information_density: 3, visual_presentation: 2,
  } satisfies Record<HiringCategoryV3, number>,
  labels: {
    direct_relevance: "Direct relevance", transferable_significance: "Transferable engineering significance", engineering_depth: "Engineering substance and technical communication",
    accomplishment_strength: "Accomplishment strength", differentiation: "Candidate differentiation", credibility: "Credibility and attribution",
    writing_quality: "Writing quality", persuasiveness: "Overall persuasiveness", ownership_judgment: "Ownership and judgment",
    content_prioritization: "Selection and allocation", information_density: "Information density", visual_presentation: "Visual presentation",
  } satisfies Record<HiringCategoryV3, string>,
  anchors: {
    direct_relevance: [
      "Nothing on the page shows the kind of work this role does.",
      "Some relevant work appears, but the role's core work is buried or missing.",
      "The role's core work is shown by at least some prominent content.",
      "The most prominent content shows the role's mandatory work and responsibilities directly.",
      "Every section shows directly relevant work at the right level, without stretching the evidence.",
    ],
    transferable_significance: [
      "Work from other domains is present but its relevance to this role is never made clear, or it is presented as if it were direct experience.",
      "Transferable work appears, but the capability it shows (scale, reliability, performance, integration, testing…) is left for the reader to infer.",
      "Some transferable work states the capability it demonstrates; it never substitutes for a required qualification.",
      "Transferable work is written so the capability this role needs is clear and credible, and its domain difference is honest.",
      "Transferable work is chosen and framed so it materially strengthens the case for this role while staying exactly within the evidence.",
    ],
    engineering_depth: [
      "Technologies are only named; no bullet explains what was engineered or how.",
      "Bullets describe tasks (\"worked on firmware\") rather than engineering: no mechanism, design choice or constraint.",
      "Most bullets say what was built and with which tools; design decisions, constraints or validation are rarely visible.",
      "The strongest work explains mechanism, constraints, trade-offs or validation clearly enough for an engineer to judge it.",
      "Consistently precise technical communication: what was built, why, how and how it was verified, credible to a senior engineer.",
    ],
    accomplishment_strength: [
      "No outcomes: bullets list duties.",
      "Outcomes are vague (\"improved performance\") or missing on most bullets.",
      "Several bullets state concrete functional outcomes or verified numbers.",
      "Most important bullets end in a concrete, verifiable outcome (measured or functional) with its context and scale.",
      "Outcomes are concrete, scaled honestly (simulation vs. deployed is clear) and show difficult problems solved.",
    ],
    differentiation: [
      "Indistinguishable from a generic résumé for the role.",
      "Little that would make a reviewer remember this candidate.",
      "One or two distinctive accomplishments are visible.",
      "Distinctive accomplishments are prominent and specific.",
      "A clear, memorable professional story that sets the candidate apart among peers at this level.",
    ],
    credibility: [
      "Claims look inflated, contradictory or implausible, or team work reads as individual work.",
      "Several claims overstate ownership, scope, leadership or production status.",
      "Mostly credible; a few claims are ambiguous about scope, status or who did the work.",
      "Claims are specific, consistent and accurately attributed (team vs. individual, prototype vs. production is clear).",
      "Every claim is specific, verifiable, accurately attributed and modestly stated; nothing reads as padding.",
    ],
    writing_quality: [
      "Errors, first person, or unreadable bullets.",
      "Generic filler, repeated verbs, empty adjectives or awkward phrasing are common.",
      "Clear and professional with occasional filler, repetition or vague phrasing.",
      "Specific, varied and professional throughout; bullets read cleanly in one or two lines.",
      "Reads like a skilled technical editor wrote it in the candidate's own credible voice.",
    ],
    persuasiveness: [
      "Read in 30 seconds, the page makes no case for this role.",
      "A reader has to work to see why this candidate fits; strong material does not add up to an argument.",
      "The page makes a reasonable case, but it reads as a list of individually relevant items rather than one argument.",
      "Read in 30 seconds, the page makes a convincing, coherent case that the candidate can do this job.",
      "The whole page builds one compelling, evidence-led case; a hiring manager would want to interview.",
    ],
    ownership_judgment: [
      "The candidate's own contribution is unclear: bullets read as team activities or duties.",
      "Some bullets state what the candidate did, but personal contribution and decisions are mostly ambiguous.",
      "Most bullets make the candidate's own contribution clear; engineering decisions are rarely visible.",
      "Ownership is clear and accurately scoped; several bullets show why an approach was chosen, a trade-off, debugging or validation judgment.",
      "Consistently clear, accurately scoped ownership with visible engineering judgment appropriate to the level.",
    ],
    content_prioritization: [
      "Weak or irrelevant content dominates; the strongest relevant work is missing, buried, or a strong professional role is omitted.",
      "Strong work exists but sits below weaker material; space allocation, project choice or the skills list works against the role.",
      "Reasonable selection and order; some weaker content (a thin project, a repetitive bullet, an incoherent skills line) takes space stronger evidence needs.",
      "The strongest relevant evidence leads; experience, projects and skills are allocated in proportion to what they prove for this role.",
      "Every line earns its space: selection, allocation across roles and projects, and the skills list make the strongest case, with no opportunity cost.",
    ],
    information_density: [
      "Mostly padding, or a sparse page that leaves out substantial relevant work the evidence supports.",
      "Noticeable waste: long low-value lines or repetition, or clearly unused space while relevant verified evidence is left out.",
      "Reasonable density; some lines could be tightened, or some space and relevant evidence go unused.",
      "Dense with substance: each line carries specific information and the available space is used for relevant work.",
      "Every line carries relevant, specific information; space is fully and deliberately used without padding.",
    ],
    visual_presentation: [
      "Layout problems (overflowing pages, broken structure) would hurt a human reader.",
      "Dense or uneven layout; hard to skim.",
      "Standard, skimmable layout with minor density or balance issues.",
      "Clean, balanced, skimmable layout within the page target.",
      "Exemplary layout: balanced density, clear hierarchy, fits the target exactly.",
    ],
  } satisfies Record<HiringCategoryV3, readonly string[]>,
} as const;

/** overall-v2 (D1): 0.4 · qualification match + 0.6 · HM v3. File compatibility is never an input. */
export const OVERALL_WEIGHTS_V2 = { id: "overall-v2", version: 2, ats: 0.4, hiring: 0.6 } as const;

/** What one engine scores with: everything a cache key, a contract or a comparison needs. */
export interface EngineSpec {
  engine: ReviewEngine;
  hiring: { id: string; version: number; weights: Record<string, number>; labels: Record<string, string>; anchors: Record<string, readonly string[]> };
  categories: readonly string[];
  hiringPrompt: string;
  atsContextPrompt: string;
  atsContextRubric: string;
  overall: { id: string; version: number; ats: number; hiring: number };
}
export function engineSpec(engine: ReviewEngine = reviewEngineFromEnv()): EngineSpec {
  return engine === "v3"
    ? { engine, hiring: HIRING_RUBRIC_V3, categories: HIRING_CATEGORIES_V3, hiringPrompt: PROMPT_VERSIONS_V3.hiringReview, atsContextPrompt: PROMPT_VERSIONS_V3.atsContext, atsContextRubric: ATS_CONTEXT_RUBRIC_V2.id, overall: OVERALL_WEIGHTS_V2 }
    : { engine, hiring: HIRING_RUBRIC, categories: HIRING_CATEGORIES, hiringPrompt: PROMPT_VERSIONS.hiringReview, atsContextPrompt: PROMPT_VERSIONS.atsContext, atsContextRubric: ATS_CONTEXT_RUBRIC.id, overall: OVERALL_WEIGHTS };
}

/**
 * S3: per-task provider ceilings (reuse the benchmark RunLedger rules: refuse before sending, never retry beyond them).
 * Generation: one call + at most one repair or corrective pass. Critique: ATS context + HM (separate) or one combined call.
 * Input caps sit well above the measured 63-unit record (generation 20.9–22.3k, ATS 18.8–19.7k, HM 19.9k).
 */
export const TASK_CEILINGS = {
  generation: { calls: 2, inputTokens: 70_000, outputTokens: 30_000 },
  critique: { calls: 2, inputTokens: 70_000, outputTokens: 30_000 },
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
  professional: "Professional (preferred model, per-operation reasoning)",
  deep: "Deep (preferred model, high reasoning)",
};

export type IntelOperation = "generate" | "hiringReview" | "condense" | "letterGenerate" | "letterReview" | "atsContext";
/** Writing operations vs. critique operations: they can run on different models (M12H allocation). */
export const isCritic = (op: IntelOperation) => op === "hiringReview" || op === "letterReview";

export const REASONING_EFFORTS = ["low", "medium", "high"] as const;
export type ReasoningEffort = typeof REASONING_EFFORTS[number];
export const isReasoningEffort = (v: unknown): v is ReasoningEffort =>
  typeof v === "string" && (REASONING_EFFORTS as readonly string[]).includes(v);

/**
 * Preferred Codex model (adopted after the nine-résumé Astra vs Sol benchmark, 2026-12-12). GPT-6.2 Sol stays
 * selectable: PROREZ_INTEL_MODEL (or the legacy PROREZ_INTEL_SOL_MODEL, or per role PROREZ_INTEL_WRITER/CRITIC/ATS_MODEL).
 * A configured model is used as is: the Codex provider never substitutes another model.
 */
export const PREFERRED_CODEX_MODEL = "gpt-6.3-astra";
export const ALTERNATE_CODEX_MODEL = "gpt-6.2-sol";

/** Supported Codex CLI model configurations. */
export const CODEX_MODEL_CATALOG = {
  "gpt-6.2-sol": { label: "GPT-6.2 Sol", efforts: ["low", "medium", "high"] as readonly ReasoningEffort[] },
  "gpt-6.3-astra": { label: "GPT-6.3 Astra", efforts: ["low", "medium", "high"] as readonly ReasoningEffort[] },
  "gpt-6-luna": { label: "GPT-6 Luna", efforts: ["low", "medium", "high"] as readonly ReasoningEffort[] },
} as const;
export type KnownCodexModel = keyof typeof CODEX_MODEL_CATALOG;

/** Optional per-run model/effort override without altering global production defaults. */
export interface ModelOverride {
  model?: string | null;
  effort?: ReasoningEffort | null;
}

/**
 * What a mode runs on. "codex" means the Codex CLI on the owner's ChatGPT plan
 * (no per-call charge, counts against plan allowance); "auto" means the
 * existing Gemini router (free tier, owner consent required).
 */
export interface ModelChoice { provider: "codex" | "auto" | "claude-code" | "openai" | "gemini"; model: string; effort: ReasoningEffort | null; label: string }

/**
 * Reasoning effort per AI operation in Professional mode (Deep is always high; Quick always low).
 * status: "benchmarked" = measured on GPT-6.3 Astra; "provisional" = chosen, not yet benchmarked on Astra;
 * "reserved" = no model call exists yet; "deterministic" = the operation makes no model call.
 */
export const OPERATION_POLICY = {
  generate: { effort: "medium", status: "benchmarked", what: "Résumé generation (Direct V2.1)" },
  letterGenerate: { effort: "medium", status: "provisional", what: "Cover letter generation" },
  hiringReview: { effort: "medium", status: "provisional", what: "Hiring-manager critique" },
  letterReview: { effort: "medium", status: "provisional", what: "Cover letter critique" },
  condense: { effort: "medium", status: "provisional", what: "Targeted document revision (condense/expand/repair)" },
  atsContext: { effort: "low", status: "provisional", what: "ATS AI interpretation and job requirement extraction" },
  githubEvidence: { effort: "low", status: "provisional", what: "GitHub evidence extraction (repo-ai)" },
  projectPlanning: { effort: "high", status: "reserved", what: "Autonomous project planning and architecture reasoning (no model call yet)" },
  masterSkills: { effort: null, status: "deterministic", what: "Master Skills analysis (lib/skills: no model call)" },
  jobRecommendations: { effort: null, status: "deterministic", what: "Job recommendations (lib/recommend: no model call)" },
} as const satisfies Record<string, { effort: ReasoningEffort | null; status: "benchmarked" | "provisional" | "reserved" | "deterministic"; what: string }>;
export type AiOperation = keyof typeof OPERATION_POLICY;

const EFFORT_ENV: Record<IntelOperation, string> = {
  generate: "PROREZ_INTEL_EFFORT_GENERATE", condense: "PROREZ_INTEL_EFFORT_CONDENSE", letterGenerate: "PROREZ_INTEL_EFFORT_LETTER_GENERATE",
  hiringReview: "PROREZ_INTEL_EFFORT_HIRING_REVIEW", letterReview: "PROREZ_INTEL_EFFORT_LETTER_REVIEW", atsContext: "PROREZ_INTEL_EFFORT_ATS_CONTEXT",
};

export interface IntelConfig {
  /** Base Codex model (PROREZ_INTEL_MODEL, legacy PROREZ_INTEL_SOL_MODEL; default PREFERRED_CODEX_MODEL). The name is historical. */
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
  /** Professional-mode reasoning effort per operation (OPERATION_POLICY, overridable by PROREZ_INTEL_EFFORT_<OPERATION>). */
  efforts: Record<IntelOperation, ReasoningEffort>;
}

export function intelConfigFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): IntelConfig {
  const base = env.PROREZ_INTEL_MODEL?.trim() || env.PROREZ_INTEL_SOL_MODEL?.trim() || PREFERRED_CODEX_MODEL;
  const efforts = Object.fromEntries((Object.keys(EFFORT_ENV) as IntelOperation[]).map((op) => {
    const v = env[EFFORT_ENV[op]]?.trim();
    return [op, isReasoningEffort(v) ? v : OPERATION_POLICY[op].effort];
  })) as Record<IntelOperation, ReasoningEffort>;
  return {
    solModel: base,
    defaultMode: isQualityMode(env.PROREZ_INTEL_DEFAULT_MODE) ? env.PROREZ_INTEL_DEFAULT_MODE : "professional",
    // Quick mode: the existing Gemini router by default, or a lighter Codex model when Gemini is not wanted.
    quickProvider: env.PROREZ_INTEL_QUICK_PROVIDER === "codex" ? "codex" : "auto",
    quickCodexModel: env.PROREZ_INTEL_QUICK_CODEX_MODEL?.trim() || "gpt-6-luna",
    writerModel: env.PROREZ_INTEL_WRITER_MODEL?.trim() || base,
    criticModel: env.PROREZ_INTEL_CRITIC_MODEL?.trim() || base,
    atsModel: env.PROREZ_INTEL_ATS_MODEL?.trim() || env.PROREZ_INTEL_CRITIC_MODEL?.trim() || base,
    plannerModel: env.PROREZ_INTEL_PLANNER_MODEL?.trim() || null,
    efforts,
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

/** The model a mode uses for an operation. Never escalates on its own: "deep" only when asked. Supports per-run overrides without changing defaults. */
export function modelFor(mode: QualityMode, config: IntelConfig, operation: IntelOperation, override?: ModelOverride): ModelChoice {
  const overrideModel = override?.model?.trim() || null;
  const overrideEffort = override?.effort && isReasoningEffort(override.effort) ? override.effort : null;
  if (mode === "quick" && !overrideModel && !overrideEffort) {
    return config.quickProvider === "codex"
      ? { provider: "codex", model: config.quickCodexModel, effort: "low", label: `${config.quickCodexModel} (low)` }
      : { provider: "auto", model: "gemini", effort: null, label: "Gemini router (free tier)" };
  }
  const baseEffort: ReasoningEffort = mode === "deep" ? "high" : mode === "quick" ? "low" : (config.efforts?.[operation] ?? "medium");
  const effort = overrideEffort ?? baseEffort;
  const baseModel = operation === "atsContext" ? config.atsModel : isCritic(operation) ? config.criticModel : config.writerModel;
  const model = overrideModel ?? baseModel;
  return { provider: "codex", model, effort, label: `${model} (${effort})` };
}

// ---------------------------------------------------------------------------
// Page utilization and corrective passes (M12C/M12D)
// ---------------------------------------------------------------------------

/**
 * Target share of the usable printable height for the LAST page of a
 * document at its page target. Owner range since 2026-12-24: 92.5-95%. An engineering hypothesis, not a résumé
 * standard: below `min` with unused relevant verified evidence, generation may
 * spend one corrective pass expanding; whitespace is fine when evidence runs out.
 */
/**
 * Résumé composition after the writer call (0 model calls). structure-v1 = bullet-structure.ts (current default);
 * structure-v2 = composition-v2.ts (profiles, value-based cuts, soft bounds; behind this flag until accepted).
 */
export type CompositionVersion = "structure-v1" | "structure-v2";
export function compositionFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): CompositionVersion {
  return env.PROREZ_INTEL_COMPOSITION === "structure-v2" ? "structure-v2" : "structure-v1";
}
/** Writer structure preferences (prompt change, versioned separately from composition; off until live-validated). */
export const STRUCTURE_PROMPT_VERSION = "structure-pref-v2";
/** Recorded with each generation; the flag value above stays the same. 2.1: says when to choose one-bullet or multi-bullet projects. */
export const STRUCTURE_PROMPT_REVISION = "structure-pref-v2.1";
export function structurePromptFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): boolean {
  return env.PROREZ_INTEL_STRUCTURE_PROMPT === STRUCTURE_PROMPT_VERSION;
}

export interface PageFillConfig { id: string; min: number; max: number; maxCorrectivePasses: number }
export function pageFillFromEnv(env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env): PageFillConfig {
  const num = (v: string | undefined, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(hi, Math.max(lo, n)) : d; };
  return {
    id: "page-fill-v2",
    min: num(env.PROREZ_INTEL_FILL_MIN, 0.925, 0.5, 0.99),
    max: num(env.PROREZ_INTEL_FILL_MAX, 0.95, 0.6, 1),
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
