/**
 * CL2: lightweight repetition checks for cover letters, within one letter and across the owner's other letters.
 *
 * These are writing warnings, never factual blocks and never a judgement about authorship. Numbers are removed before
 * comparing, and the comparisons look at framing (openings, closings, stock phrases, sentence shapes), so repeating a
 * verified accomplishment or measurement in two letters is not penalised.
 */
import type { LetterContent } from "../studio/content";
import { sentences, stripRoleAndEmployer } from "../studio/letter-claims";

type JobNames = { title: string; company: string; names?: readonly string[] };
export interface OtherLetter { label: string; content: LetterContent; job: JobNames }
export interface StyleFinding { kind: "similar_opening" | "similar_closing" | "recurring_phrase" | "repeated_pattern" | "interchangeable"; location: string; message: string; other: string | null }

/** Lower-case words with the role, employer and numbers neutralised. */
export function normalizeLetterText(text: string, job: JobNames): string[] {
  return stripRoleAndEmployer(text, job.title, job.company, job.names ?? [], { role: " ROLE ", employer: " EMPLOYER " })
    .toLowerCase().replace(/\d+(?:[.,]\d+)*/g, " ").match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
}
const bigrams = (w: string[]) => new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`));
function dice(a: Set<string>, b: Set<string>) { let n = 0; for (const x of a) if (b.has(x)) n++; return (2 * n) / Math.max(1, a.size + b.size); }
function commonPrefix(a: string[], b: string[]) { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; }
const contentSet = (w: string[]) => new Set(w.filter((x) => x.length > 3));
function jaccard(a: Set<string>, b: Set<string>) { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, a.size + b.size - n); }

/** Stock framings worth noticing when they recur. Not banned: a single use is fine. */
const STOCK = [
  "i bring experience", "i would bring that", "i would bring the same", "that same attention", "the same reasoning", "that experience would", "the kind of",
  "i would welcome the opportunity", "i would welcome a conversation", "i would welcome the chance", "directly relevant to", "i am confident that", "i am excited to",
  "eager to contribute", "strong foundation", "make an immediate impact", "hit the ground running", "aligns well with", "aligns perfectly with", "thank you for your time",
  "thank you for considering", "i look forward to", "gave me experience with", "gave me a practical basis",
];

const opening = (c: LetterContent) => sentences(c.paragraphs[0]?.text ?? "")[0] ?? "";
const closing = (c: LetterContent) => sentences(c.paragraphs.at(-1)?.text ?? "").at(-1) ?? "";

export function letterStyleChecks(letter: LetterContent, job: JobNames, others: readonly OtherLetter[] = []): StyleFinding[] {
  const out: StyleFinding[] = [];
  const norm = (t: string, j = job) => normalizeLetterText(t, j);
  const body = norm(letter.paragraphs.map((p) => p.text).join(" "));
  const bodyText = ` ${body.join(" ")} `;

  // Within the letter: a stock framing used twice, or the same sentence opening three times.
  for (const s of STOCK) {
    const n = bodyText.split(` ${s} `).length - 1;
    if (n >= 2) out.push({ kind: "repeated_pattern", location: "Letter", message: `"${s}" appears ${n} times in this letter.`, other: null });
  }
  const starts = new Map<string, number>();
  for (const p of letter.paragraphs) for (const s of sentences(p.text)) { const k = norm(s).slice(0, 2).join(" "); if (k.split(" ").length === 2) starts.set(k, (starts.get(k) ?? 0) + 1); }
  for (const [k, n] of starts) if (n >= 3 && !/^(?:i was|i am)$/.test(k)) out.push({ kind: "repeated_pattern", location: "Letter", message: `${n} sentences open with "${k}". Vary how the argument moves.`, other: null });
  // Paragraphs that all end by projecting onto the role ("I would bring that same … to …").
  const projecting = letter.paragraphs.slice(0, -1).filter((p) => /^(?:i would|i'd|that experience would|this experience would|i would bring|those|that)\b/i.test(sentences(p.text).at(-1) ?? "") && /\b(?:would|could)\b/i.test(sentences(p.text).at(-1) ?? "")).length;
  if (projecting >= 3) out.push({ kind: "repeated_pattern", location: "Letter", message: `${projecting} body paragraphs end the same way, by projecting the experience onto the role. Let some evidence speak for itself.`, other: null });

  // Across the owner's other letters.
  const o = norm(opening(letter)), cl = norm(closing(letter));
  for (const x of others) {
    const xo = norm(opening(x.content), x.job), xc = norm(closing(x.content), x.job);
    if (o.length && (commonPrefix(o, xo) >= 6 || dice(bigrams(o), bigrams(xo)) >= 0.5)) {
      out.push({ kind: "similar_opening", location: "Paragraph 1", message: `The opening follows the same frame as your ${x.label} letter ("${opening(x.content).slice(0, 70)}…"). Open with what is specific to this role.`, other: x.label });
    }
    if (cl.length && (commonPrefix(cl, xc) >= 4 || dice(bigrams(cl), bigrams(xc)) >= 0.45)) {
      out.push({ kind: "similar_closing", location: `Paragraph ${letter.paragraphs.length}`, message: `The closing sentence closely matches your ${x.label} letter. A plain, specific close reads better than a repeated formula.`, other: x.label });
    }
    const xText = ` ${norm(x.content.paragraphs.map((p) => p.text).join(" "), x.job).join(" ")} `;
    const shared = STOCK.filter((s) => bodyText.includes(` ${s} `) && xText.includes(` ${s} `));
    if (shared.length >= 2) out.push({ kind: "recurring_phrase", location: "Letter", message: `Shares stock phrasing with your ${x.label} letter: ${shared.slice(0, 4).map((s) => `"${s}"`).join(", ")}.`, other: x.label });
    if (jaccard(contentSet(body), contentSet(norm(x.content.paragraphs.map((p) => p.text).join(" "), x.job))) >= 0.6) {
      out.push({ kind: "interchangeable", location: "Letter", message: `With the company and role names swapped, this letter is largely the same as your ${x.label} letter.`, other: x.label });
    }
  }
  return out;
}
