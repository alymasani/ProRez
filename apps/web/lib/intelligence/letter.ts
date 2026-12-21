/**
 * Cover Letter Intelligence (Resume Intelligence 2.0, M8): deterministic
 * cross-document checks, critique scoring (anchored levels, aggregated here)
 * and recommendation mapping onto stable paragraph ids. Shares the job
 * interpretation, evidence pack, prompts and versioning with the résumé path.
 */
import { createHash } from "node:crypto";
import { wordCount, type LetterContent, type ResumeContent } from "../studio/content";
import { blocking, guardLetter, numbersIn, type GuardIssue, type LetterGuardOptions } from "../studio/facts";
import { letterStyleChecks, type OtherLetter } from "./letter-style";
import type { Evidence } from "../studio/master";
import type { Aliases } from "../studio/proposals";
import { LETTER_CATEGORIES, letterRubric, levelScore, type LetterCategory } from "./config";
import { letterOpTargets, splitSentences, type LetterOp } from "./operations";
import type { LetterRecClass, LetterReviewOutput } from "./prompts";
import { evidenceText } from "./review";

const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []);
function jaccard(a: Set<string>, b: Set<string>) { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, a.size + b.size - n); }

export interface LetterCheck { id: string; label: string; status: "pass" | "warn" | "fail"; detail: string }

const COMPANY_CLAIM = /\b(?:your (?:mission|commitment|culture|values|vision|reputation|recent|latest|innovative|industry-leading)|(?:is|are) (?:known for|a leader in|leading the|renowned)|award-winning|world-class|cutting-edge)\b/i;

/** Deterministic cross-document checks: repetition, unsupported numbers and company claims, contradictions, length. */
export interface LetterCheckOptions { guard?: LetterGuardOptions; others?: readonly OtherLetter[]; issues?: GuardIssue[] }
export function letterChecks(letter: LetterContent, resume: ResumeContent | null, evidence: Evidence, job: { title: string; company: string; text: string }, target: [number, number], opts: LetterCheckOptions = {}): LetterCheck[] {
  const out: LetterCheck[] = [];
  const sentences = letter.paragraphs.flatMap((p) => splitSentences(p.text));
  const bullets = resume ? resume.entries.flatMap((e) => e.bullets.map((b) => b.text)) : [];
  const repeated = sentences.filter((s) => bullets.some((b) => jaccard(tokens(s), tokens(b)) >= 0.55));
  out.push({ id: "repeats_resume", label: "Complements the résumé", status: !resume ? "warn" : repeated.length >= 2 ? "fail" : repeated.length ? "warn" : "pass", detail: !resume ? "No résumé selected to compare against." : repeated.length ? `${repeated.length} sentence(s) restate résumé bullets almost word for word: "${repeated[0].slice(0, 90)}…"` : "No sentence restates a résumé bullet." });
  const issues = opts.issues ?? guardLetter(letter, evidence, job, opts.guard);
  const block = blocking(issues);
  out.push({ id: "unsupported", label: "Claims backed by your records", status: block.length ? "fail" : "pass", detail: block.length ? block.slice(0, 3).map((i) => i.message).join(" ") : "Every number and skill traces to your records." });
  // Wording the guard could not settle: the owner confirms or fixes it before the letter counts as factually ready.
  const semantic = issues.filter((i) => i.review === "semantic");
  out.push({ id: "semantic_review", label: "Wording to confirm", status: semantic.length ? "warn" : "pass", detail: semantic.length ? semantic.slice(0, 3).map((i) => i.message).join(" ") : "Nothing needs a closer look." });
  const style = letterStyleChecks(letter, { title: job.title, company: job.company, names: opts.guard?.companyNames ?? [] }, opts.others ?? []);
  out.push({ id: "repetition", label: "Fresh wording", status: style.length ? "warn" : "pass", detail: style.length ? style.slice(0, 3).map((f) => f.message).join(" ") : opts.others?.length ? `Distinct from your ${opts.others.length} other letter(s).` : "No repeated framing in this letter." });
  const postingLower = job.text.toLowerCase();
  const companyClaims = sentences.filter((s) => COMPANY_CLAIM.test(s) && !postingLower.includes((s.match(COMPANY_CLAIM)?.[0] ?? "").toLowerCase()));
  out.push({ id: "company_claims", label: "Claims about the employer", status: companyClaims.length ? "warn" : "pass", detail: companyClaims.length ? `Not supported by the posting: "${companyClaims[0].slice(0, 100)}"` : "Only what the posting says." });
  const resumeNumbers = new Set(resume ? numbersIn(resume.entries.flatMap((e) => e.bullets.map((b) => b.text)).join(" ")) : []);
  const letterNumbers = numbersIn(letter.paragraphs.map((p) => p.text).join(" "));
  const yearsClaim = /\b(\d{1,2})\+?\s+years?\b/i.exec(letter.paragraphs.map((p) => p.text).join(" "));
  const employmentMonths = evidence.experiences.filter((x) => x.kind === "employment" && x.startDate).reduce((s, x) => s + Math.max(0, ((x.isCurrent || !x.endDate ? Date.now() : x.endDate.getTime()) - x.startDate!.getTime()) / (30.4 * 864e5)), 0);
  const contradictions = [
    yearsClaim && Number(yearsClaim[1]) * 12 > employmentMonths + 6 ? `Claims ${yearsClaim[1]} years of experience; your records show about ${Math.round(employmentMonths / 12 * 10) / 10}.` : null,
    resume && letterNumbers.some((n) => !resumeNumbers.has(n) && !numbersIn(evidence.experiences.flatMap((x) => x.accomplishments.map((a) => a.text)).join(" ")).includes(n)) ? "A number in the letter appears neither in the résumé nor in your records." : null,
  ].filter((x): x is string => !!x);
  out.push({ id: "contradictions", label: "Consistent with the résumé", status: contradictions.length ? "fail" : "pass", detail: contradictions.length ? contradictions.join(" ") : "No contradictions found." });
  const words = wordCount(letter.paragraphs.map((p) => p.text).join(" "));
  out.push({ id: "length", label: "Length", status: words > target[1] * 1.15 ? "fail" : words > target[1] || words < target[0] * 0.8 ? "warn" : "pass", detail: `${words} words (target ${target[0]}-${target[1]}; one page).` });
  const generic = issues.filter((i) => i.kind === "generic_language");
  out.push({ id: "generic", label: "Specific, not generic", status: generic.length >= 2 ? "fail" : generic.length ? "warn" : "pass", detail: generic.length ? `Stock phrasing: ${generic.slice(0, 3).map((i) => `"${i.text.slice(0, 40)}"`).join(", ")}.` : "No stock phrases found." });
  return out;
}

export interface LetterRecommendation {
  id: string; documentId: string; documentVersion: number; jobHash: string;
  title: string; priority: "high" | "medium" | "low"; level: "sentence" | "paragraph" | "document";
  explanation: string; operations: LetterOp[]; preview: { label: string; before: string[]; after: string[] }[];
  action: string | null; confirmations: string[]; evidence: { id: string; text: string }[];
  autoApplicable: boolean; conflictsWith: string[];
  /** CL3 (letter-review-v2): what kind of problem it fixes. "motivation_clarification" is a question, never an applicable edit. */
  class?: LetterRecClass;
}
export interface LetterReview {
  rubric: { id: string; version: number };
  score: number;
  categories: Record<LetterCategory, { level: number; score: number; weight: number; label: string; rationale: string }>;
  assessment: string;
  issues: LetterReviewOutput["issues"];
  uncertainty: string;
}

export function letterScore(categories: Record<LetterCategory, { level: number }>, rubric: "v1" | "v2" | "v3" | "v4" = "v1"): number {
  const W = letterRubric(rubric).weights;
  return Math.round(LETTER_CATEGORIES.reduce((s, c) => s + levelScore(categories[c].level) * W[c], 0) / LETTER_CATEGORIES.reduce((s, c) => s + W[c], 0));
}

export function toLetterReview(out: LetterReviewOutput, letter: LetterContent, evidence: Evidence, aliases: Aliases, doc: { id: string; version: number; jobHash: string }, opts: { rubric?: "v1" | "v2" | "v3" | "v4" } = {}): { review: LetterReview; recommendations: LetterRecommendation[]; dropped: string[] } {
  const R = letterRubric(opts.rubric ?? "v1");
  const categories = Object.fromEntries(LETTER_CATEGORIES.map((c) => [c, { level: out.categories[c].level, score: levelScore(out.categories[c].level), weight: R.weights[c], label: R.labels[c], rationale: out.categories[c].rationale }])) as LetterReview["categories"];
  const review: LetterReview = { rubric: { id: R.id, version: R.version }, score: letterScore(categories, opts.rubric ?? "v1"), categories, assessment: out.assessment, issues: out.issues, uncertainty: out.uncertainty };
  const dropped: string[] = [];
  const para = (loc: string) => { const m = /^P(\d+)(?:\.S(\d+))?$/i.exec(loc.trim()); if (!m) return null; const p = letter.paragraphs[Number(m[1]) - 1]; return p ? { p, s: m[2] ? Number(m[2]) - 1 : null } : null; };
  const toId = (a: string) => { const k = a.trim().toUpperCase(); const id = aliases.toId.get(k); return id ? (k.startsWith("E") ? `exp:${id}` : id) : null; };
  const recs: LetterRecommendation[] = [];
  for (const r of out.recommendations) {
    const ops: LetterOp[] = [];
    const errs: string[] = [];
    for (const o of r.operations) {
      const src = o.sources.map(toId);
      if (src.some((x) => !x)) { errs.push("cites unknown evidence"); continue; }
      const t = para(o.target);
      if (o.op === "reorder_paragraphs") {
        const ps = o.targets.map(para);
        if (ps.some((x) => !x)) { errs.push("unknown paragraph"); continue; }
        ops.push({ op: "reorder_paragraphs", paragraphIds: ps.map((x) => x!.p.id) });
      } else if (!t) errs.push(`unknown target ${o.target}`);
      else if (o.op === "remove_paragraph") ops.push({ op: "remove_paragraph", paragraphId: t.p.id });
      else if (!o.text?.trim()) errs.push("text missing");
      else if (o.op === "replace_sentence") {
        const parts = splitSentences(t.p.text);
        if (t.s === null || !parts[t.s]) { errs.push(`unknown sentence ${o.target}`); continue; }
        ops.push({ op: "replace_sentence", paragraphId: t.p.id, sentenceIndex: t.s, expected: parts[t.s], text: o.text.trim(), sourceIds: src as string[] });
      } else ops.push({ op: "replace_paragraph", paragraphId: t.p.id, text: o.text.trim(), sourceIds: src as string[] });
    }
    // A question only the owner can answer is kept as a clarification (not applicable), whatever the reviewer labelled it.
    const cls: LetterRecClass | undefined = !ops.length && r.confirmations.length ? "motivation_clarification" : r.class;
    if (!ops.length && cls !== "motivation_clarification" && (!r.action || r.action.trim().length < 25)) { dropped.push(`"${r.title}": ${errs.join("; ") || "no concrete edit"}`); continue; }
    if (errs.length) dropped.push(`"${r.title}": ${errs.join("; ")}`);
    const preview = ops.map((o) => {
      const p = "paragraphId" in o ? letter.paragraphs.find((x) => x.id === o.paragraphId) : null;
      return o.op === "replace_paragraph" ? { label: "Rewrite paragraph", before: [p?.text ?? ""], after: [o.text] }
        : o.op === "replace_sentence" ? { label: "Rewrite sentence", before: [o.expected], after: [o.text] }
        : o.op === "remove_paragraph" ? { label: "Remove paragraph", before: [p?.text ?? ""], after: [] }
        : { label: "Reorder paragraphs", before: letter.paragraphs.map((x) => x.text.slice(0, 60)), after: o.paragraphIds.map((id) => letter.paragraphs.find((x) => x.id === id)?.text.slice(0, 60) ?? "") };
    });
    const evIds = [...new Set(ops.flatMap((o) => ("sourceIds" in o ? o.sourceIds : [])))];
    recs.push({
      id: `lrec-${createHash("sha256").update(`${doc.id}|${r.title}|${JSON.stringify(ops)}`).digest("hex").slice(0, 14)}`, documentId: doc.id, documentVersion: doc.version, jobHash: doc.jobHash,
      title: r.title, priority: r.priority, level: r.level, explanation: r.explanation, operations: ops, preview, action: r.action, confirmations: r.confirmations,
      evidence: evIds.map((id) => ({ id, text: evidenceText(evidence, id) })), autoApplicable: ops.length > 0 && r.confirmations.length === 0 && cls !== "motivation_clarification", conflictsWith: [],
      ...(cls ? { class: cls } : {}),
    });
  }
  for (let i = 0; i < recs.length; i++) for (let j = i + 1; j < recs.length; j++) {
    const a = new Set(recs[i].operations.flatMap(letterOpTargets));
    if (recs[j].operations.flatMap(letterOpTargets).some((k) => a.has(k))) { recs[i].conflictsWith.push(recs[j].id); recs[j].conflictsWith.push(recs[i].id); }
  }
  return { review, recommendations: recs, dropped };
}
