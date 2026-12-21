/**
 * Cover Letter Studio V2 employer sources (B6): traceable, citable statements about the employer for the v4 writer.
 *
 *   J1..  exact sentences from the job posting (always available, no network, no model call)
 *   O1..  the owner's saved employer notes (employerNotes[company]: free text with source URLs and dates); a quoted
 *         passage is a quotation, anything else a paraphrase
 *   R     the optional Employer Intelligence record (employer-intelligence.ts, PROREZ_EMPLOYER_INTELLIGENCE, OFF) is
 *         formatted by that module and passed alongside unchanged
 *
 * No web search runs here: Gemini Search grounding stays off by owner decision; official-site material enters through
 * the owner's notes. Every quotation the letter makes is verified against these texts afterwards (verifyQuotes).
 */
export type EmployerSourceOrigin = "job_posting" | "owner_notes";
export interface EmployerSource { id: string; origin: EmployerSourceOrigin; kind: "quote" | "paraphrase"; text: string; url: string | null; retrievedAt: string | null; stale: boolean }

/** Owner notes older than this are flagged as possibly outdated (still shown; the writer is told). */
export const OWNER_SOURCE_STALE_DAYS = 365;
const MAX_JOB_QUOTES = 6, MAX_OWNER = 8;

const VALUES = /\b(?:we believe|our mission|mission is|we value|our values|we care|we're building|we are building|we build|our customers|our team|we exist|we strive|we want|we're looking for someone|you'll (?:help|build|own|work)|you will (?:help|build|own|work)|join us|our purpose|we're on a mission|at [A-Z][\w&.-]+,? we)\b/i;
const sentencesOf = (t: string) => t.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z"“])/).map((s) => s.trim()).filter(Boolean);
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Exact, quotable sentences from the posting that say what the employer values or does (mission, culture, the work). */
export function jobQuotables(description: string): EmployerSource[] {
  return sentencesOf(description).filter((s) => VALUES.test(s) && wc(s) >= 6 && wc(s) <= 40 && !/\b(?:salary|benefit|equal opportunity|accommodation|apply|e-?verify|visa)\b/i.test(s))
    .slice(0, MAX_JOB_QUOTES).map((text, i) => ({ id: `J${i + 1}`, origin: "job_posting", kind: "quote", text, url: null, retrievedAt: null, stale: false }));
}

const URL_RE = /https?:\/\/[^\s)>\]]+/i;
const DATE_RE = /\b(20\d{2}-\d{2}-\d{2})\b/;
const QUOTE_RE = /[“"]([^”"]{12,400})[”"]/;

/** One source per non-empty note line (or paragraph): quotation if it carries a quoted passage, else paraphrase. */
export function ownerSources(notes: string, now = new Date()): EmployerSource[] {
  const out: EmployerSource[] = [];
  for (const raw of notes.split(/\n\s*\n|\n(?=\s*[-*•])/)) {
    const line = raw.replace(/^\s*[-*•]\s*/, "").replace(/\s+/g, " ").trim();
    if (wc(line) < 4) continue;
    const url = line.match(URL_RE)?.[0] ?? null;
    const date = line.match(DATE_RE)?.[1] ?? null;
    const quote = line.match(QUOTE_RE)?.[1] ?? null;
    const text = (quote ?? line.replace(URL_RE, "").replace(DATE_RE, "").replace(/\(\s*\)|\[\s*\]/g, "")).replace(/\s+/g, " ").trim();
    const stale = !!date && (now.getTime() - Date.parse(`${date}T00:00:00Z`)) / 86_400_000 > OWNER_SOURCE_STALE_DAYS;
    out.push({ id: `O${out.length + 1}`, origin: "owner_notes", kind: quote ? "quote" : "paraphrase", text: text.slice(0, 500), url, retrievedAt: date, stale });
    if (out.length >= MAX_OWNER) break;
  }
  return out;
}

export function employerSources(job: { description: string }, notes: string, now = new Date()): EmployerSource[] {
  return [...jobQuotables(job.description), ...ownerSources(notes, now)];
}

/** The prompt block. Quotations may be quoted exactly; paraphrases may only be paraphrased. URLs never go in the letter. */
export function employerSourcesBlock(sources: readonly EmployerSource[]): string {
  if (!sources.length) return "";
  return sources.map((s) => `- [${s.id}; ${s.origin === "job_posting" ? "job posting" : "owner notes"}; ${s.kind === "quote" ? "exact wording, may be quoted" : "paraphrase, do not quote"}${s.retrievedAt ? `; retrieved ${s.retrievedAt}` : ""}${s.stale ? "; may be outdated" : ""}] ${s.text}`).join("\n");
}

const normQ = (s: string) => s.toLowerCase().replace(/[“”"‘’']/g, "").replace(/[–—]/g, "-").replace(/\s+/g, " ").replace(/[.,;:!?]+$/, "").trim();

/**
 * Every quoted passage of four or more words in the letter must appear verbatim (case, quote marks and spacing aside)
 * in the job posting or in an exact-wording source. Returns the passages that do not.
 */
export function verifyQuotes(letterText: string, jobDescription: string, sources: readonly EmployerSource[]): string[] {
  const corpus = [jobDescription, ...sources.filter((s) => s.kind === "quote").map((s) => s.text)].map(normQ);
  const quoted = [...letterText.matchAll(/[“"]([^”"]+)[”"]/g)].map((m) => m[1].trim()).filter((q) => wc(q) >= 4);
  return quoted.filter((q) => !corpus.some((c) => c.includes(normQ(q))));
}
