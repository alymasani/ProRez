/**
 * Résumé writing quality assessment (Section 8C).
 * Internal ProRez assessment — never an employer ATS score or interview probability.
 * Evaluates writing craft separately from job alignment, ATS readability, and
 * underlying candidate fit.
 */
import { resumeText, type ResumeContent } from "../studio/content";
import { resumeContentChecks } from "../studio/ats";
import { mentions } from "./taxonomy";

export interface QualityPolicy {
  id: string;
  version: number;
  weights: {
    specificity: number;
    impact: number;
    clarity: number;
    accomplishments: number;
    grammar: number;
    presentation: number;
  };
}

export const QUALITY_POLICY_V1: QualityPolicy = {
  id: "prorez-writing-quality-v1",
  version: 1,
  weights: { specificity: 25, impact: 25, clarity: 20, accomplishments: 15, grammar: 10, presentation: 5 },
};

export interface QualityMetric { score: number; weight: number; detail: string }
export interface QualityDeduction { area: keyof QualityPolicy["weights"]; points: number; detail: string; fix: string }
export interface WritingQualityReport {
  version: string;
  score: number;
  metrics: Record<keyof QualityPolicy["weights"], QualityMetric>;
  deductions: QualityDeduction[];
  note: string;
}

export const QUALITY_NOTE =
  "Internal ProRez writing-quality assessment (technical specificity, impact, clarity, accomplishments, grammar, presentation). It is not an employer ATS score or interview predictor.";

const STRONG_VERB = /^[A-Z][a-z]+(?:ed|t|built|wrote|led|ran|cut|made)\b/;
const ACTION_WEAK = /^(?:worked on|helped|assisted|responsible for|participated in|tasked with|handled)\b/i;
const FIRST_PERSON = /\b(?:I|me|my|mine|myself)\b/;
const GENERIC = /\b(?:leveraged cutting[- ]edge|spearheaded innovative|demonstrated exceptional|played a pivotal role|seamlessly integrated|significantly improved performance|robust and scalable|responsible for developing|successfully implemented|synergy|results-driven|passionate)\b/i;
const IMPACT_CUE = /\d+(?:\.\d+)?\s*(?:%|x|ms|s|sec|seconds|min|minutes|hr|hours|kb|mb|gb|tb|ft|m|hz|khz|mhz|\+|k\b)|reduc|increas|improv|cut\b|eliminat|automat|accelerat|sav|prevent|enabl|deliver|reliab|throughput|latency|accuracy/i;

export function assessWritingQuality(content: ResumeContent, policy: QualityPolicy = QUALITY_POLICY_V1): WritingQualityReport {
  const bullets = content.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.map((b) => ({ entry: e, text: b.text.trim() })));
  const deductions: QualityDeduction[] = [];
  const total = bullets.length;

  // 1. Technical specificity (named technologies/concepts in bullets or summary)
  let specScore = 100;
  if (!total) {
    specScore = 0;
    deductions.push({ area: "specificity", points: 100, detail: "No experience or project bullets found.", fix: "Add technical accomplishment bullets under Experience or Projects." });
  } else {
    const specificCount = bullets.filter((b) => mentions(b.text).length > 0 || /\b[A-Z]{2,}[0-9]*\b/.test(b.text)).length;
    const ratio = specificCount / total;
    specScore = Math.round(Math.min(1, ratio / 0.75) * 100);
    if (ratio < 0.75) {
      deductions.push({ area: "specificity", points: 100 - specScore, detail: `${specificCount} of ${total} bullets name a concrete technology, protocol or tool.`, fix: "Name the specific languages, hardware, frameworks or methods used in each bullet." });
    }
  }

  // 2. Achievement and impact (quantified metrics or clear functional outcomes)
  let impactScore = 100;
  if (!total) {
    impactScore = 0;
  } else {
    const withImpact = bullets.filter((b) => IMPACT_CUE.test(b.text)).length;
    const quantified = bullets.filter((b) => /\d/.test(b.text)).length;
    const ratio = (withImpact * 0.7 + quantified * 0.3) / total;
    impactScore = Math.round(Math.min(1, ratio / 0.65) * 100);
    if (impactScore < 90) {
      deductions.push({ area: "impact", points: 100 - impactScore, detail: `${quantified} of ${total} bullets cite verified numbers; ${withImpact} state a functional outcome.`, fix: "Include verified measurements or concrete functional outcomes where your records support them (never invent metrics)." });
    }
  }

  // 3. Clarity and conciseness (1–2 lines ≈ <= 220 chars, no walls of text, no duplicate bullets)
  let clarityScore = 100;
  if (total) {
    const long = bullets.filter((b) => b.text.length > 220).length;
    const veryShort = bullets.filter((b) => b.text.length < 25).length;
    const seen = new Set<string>();
    let dupes = 0;
    for (const b of bullets) {
      const k = b.text.toLowerCase();
      if (seen.has(k)) dupes++;
      seen.add(k);
    }
    clarityScore = Math.max(0, 100 - long * 15 - veryShort * 10 - dupes * 25);
    if (long) deductions.push({ area: "clarity", points: long * 15, detail: `${long} bullet(s) exceed 220 characters (likely wrapping past 2 lines).`, fix: "Trim long bullets to 1–2 concise lines while keeping technical substance." });
    if (dupes) deductions.push({ area: "clarity", points: dupes * 25, detail: `${dupes} duplicated bullet(s) found.`, fix: "Remove or differentiate repeated bullets." });
  } else {
    clarityScore = 0;
  }

  // 4. Accomplishment statement quality (action verb start, verb variety, no passive "responsible for")
  let accScore = 100;
  if (total) {
    const weak = bullets.filter((b) => ACTION_WEAK.test(b.text)).length;
    const startsWithVerb = bullets.filter((b) => STRONG_VERB.test(b.text) || /^[A-Z][a-z]+(?:ize|ise|ate|ify|en|ing|s)?\b/.test(b.text)).length;
    const firstWords = bullets.map((b) => b.text.split(/\s+/)[0]?.toLowerCase() ?? "").filter(Boolean);
    const uniqueRatio = firstWords.length ? new Set(firstWords).size / firstWords.length : 1;
    accScore = Math.max(0, Math.round((startsWithVerb / total) * 60 + Math.min(1, uniqueRatio / 0.7) * 40 - weak * 15));
    if (weak) deductions.push({ area: "accomplishments", points: weak * 15, detail: `${weak} bullet(s) open with passive phrasing ("worked on", "responsible for").`, fix: "Start bullets with direct past-tense engineering action verbs." });
    if (uniqueRatio < 0.7 && total >= 4) deductions.push({ area: "accomplishments", points: 15, detail: "Repeated opening action verbs across multiple bullets.", fix: "Vary opening verbs naturally (designed, implemented, validated, reduced, automated)." });
  } else {
    accScore = 0;
  }

  // 5. Grammar and consistency (no first-person pronouns, no AI buzzwords, consistent punctuation)
  const fullText = resumeText(content);
  const firstPersonHits = bullets.filter((b) => FIRST_PERSON.test(b.text)).length;
  const genericHits = bullets.filter((b) => GENERIC.test(b.text)).length + (GENERIC.test(content.summary.text) ? 1 : 0);
  const trailingPeriods = bullets.filter((b) => b.text.endsWith(".")).length;
  const inconsistentPeriods = total >= 3 && trailingPeriods > 0 && trailingPeriods < total;
  let grammarScore = Math.max(0, 100 - firstPersonHits * 25 - genericHits * 20 - (inconsistentPeriods ? 10 : 0));
  if (!fullText.trim()) grammarScore = 0;
  if (firstPersonHits) deductions.push({ area: "grammar", points: firstPersonHits * 25, detail: `${firstPersonHits} bullet(s) use first-person pronouns (I/my).`, fix: "Remove first-person pronouns from résumé bullets." });
  if (genericHits) deductions.push({ area: "grammar", points: genericHits * 20, detail: `${genericHits} generic or buzzword phrase(s) detected.`, fix: "Replace generic adjectives with concrete technologies and verified outcomes." });
  if (inconsistentPeriods) deductions.push({ area: "grammar", points: 10, detail: "Bullet trailing periods are inconsistent.", fix: "Use consistent punctuation across all bullets (either omit or keep periods everywhere)." });

  // 6. Visual presentation (deterministic structure/contact checks)
  const atsChecks = resumeContentChecks(content);
  const atsFails = atsChecks.filter((c) => c.status === "fail").length;
  const atsWarns = atsChecks.filter((c) => c.status === "warn").length;
  const presScore = Math.max(0, 100 - atsFails * 35 - atsWarns * 10);
  if (atsFails || atsWarns) {
    deductions.push({ area: "presentation", points: 100 - presScore, detail: `${atsFails} structural failure(s), ${atsWarns} warning(s).`, fix: "Resolve contact, heading, or formatting issues in the Résumé tab." });
  }

  const w = policy.weights;
  const metrics: WritingQualityReport["metrics"] = {
    specificity: { score: specScore, weight: w.specificity, detail: `${total} bullet(s) checked for named tools/methods.` },
    impact: { score: impactScore, weight: w.impact, detail: `${bullets.filter((b) => /\d/.test(b.text)).length} bullet(s) include numbers; ${bullets.filter((b) => IMPACT_CUE.test(b.text)).length} describe outcomes.` },
    clarity: { score: clarityScore, weight: w.clarity, detail: `${bullets.filter((b) => b.text.length > 220).length} overly long bullet(s).` },
    accomplishments: { score: accScore, weight: w.accomplishments, detail: "Action verb openings and variety." },
    grammar: { score: grammarScore, weight: w.grammar, detail: `${firstPersonHits} first-person hit(s); ${genericHits} buzzword hit(s).` },
    presentation: { score: presScore, weight: w.presentation, detail: `${atsFails} error(s), ${atsWarns} warning(s) from structural checks.` },
  };
  const totalWeight = Object.values(w).reduce((a, b) => a + b, 0);
  const score = Math.round(
    (metrics.specificity.score * w.specificity +
      metrics.impact.score * w.impact +
      metrics.clarity.score * w.clarity +
      metrics.accomplishments.score * w.accomplishments +
      metrics.grammar.score * w.grammar +
      metrics.presentation.score * w.presentation) / totalWeight,
  );
  return { version: policy.id, score, metrics, deductions, note: QUALITY_NOTE };
}
