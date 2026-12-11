/**
 * CL2: deterministic claim classification for cover-letter prose.
 *
 * A letter mixes statements about the applicant with statements about the employer, the role and the future. Only some of
 * them are claims about the applicant's record, so the fact guard first decides what each clause is about. Nothing here
 * trusts a generator-supplied label: the classes come from the text alone.
 */

export type ClaimKind =
  | "applicant_accomplishment" // what I did (past or present work)
  | "applicant_qualification" // what I have, know or bring ("I bring experience writing C++")
  | "applicant_motivation" // why I want this (interest, enjoyment, attraction)
  | "employer_activity" // what the employer or team does ("your team develops …")
  | "job_requirement" // what the posting asks for
  | "learning_objective" // what I want to learn or deepen
  | "future_contribution" // what I would do in the role
  | "other";

export interface Clause { text: string; kind: ClaimKind; sentence: number }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const DASHES = /[‐‑‒–—―-]/g;

/** Sentences, keeping decimals ("1.5") and abbreviations ("e.g.") intact. */
export function sentences(text: string): string[] {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z“"(])/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Clauses: split at semicolons, dashes used as breaks, and at commas that open a new subject or a relative/appositive
 * clause (", experience that …", ", which …", ", where …", ", so …"). Plain list commas ("Go, Python, and Svelte") stay.
 */
export function clauses(sentence: string): string[] {
  return sentence
    .split(/\s*;\s*|\s+[–—]\s+|,\s+(?=(?:which|where|so|and I|but|while|experience that|work that|skills that|the kind of|a skill|an approach|that experience|this experience)\b)/i)
    .map((c) => c.trim()).filter(Boolean);
}

const FIRST_PERSON = /\b(?:I|I've|I'm|my|me|we|our|us)\b/;
const MOTIVATION = /\b(?:draws? me|drew me|attracts? me|attracted me|appeals? to me|interests? me|I am (?:interested|drawn|motivated|excited|eager)|I'm (?:interested|drawn|motivated|excited|eager)|I (?:enjoy|love|care about|want to work|am passionate)|what I find|I find (?:it )?(?:rewarding|meaningful|satisfying)|motivat(?:es|ed) me|my interest in|I have always|I've always|inspires? me|admire)\b/i;
const LEARNING = /\b(?:I (?:want|hope|would like|am eager|look forward) to (?:learn|deepen|grow|develop|build my|expand|strengthen|gain)|to (?:learn|deepen|grow) (?:my|more)|opportunity to learn)\b/i;
const FUTURE = /\b(?:I (?:would|could|will|can|hope to|look forward to|am ready to)|I'd|would (?:carry|translate|inform|help|support|apply|transfer|let me|allow me)|could (?:support|help|contribute)|would welcome|welcome (?:the|a) (?:opportunity|conversation|chance))\b/i;
const EMPLOYER = /\b(?:the-role|the-employer|your|you|you're|you are|the employer(?:'s)?|the team(?:'s)?|this team|the company|the role|this role|the position|this position|the posting|the job|this internship|the internship|the lab|the group)\b/i;
const REQUIREMENT = /\b(?:requires?|required|looking for|seeks?|seeking|calls? for|asks? for|describes?|lists?|mentions?|emphasi[sz]es|expects?|preferred|qualifications?)\b/i;
/** A first-person clause that states a capability, even in future form ("I would bring my Kubernetes expertise"). */
const QUALIFICATION = /\b(?:I (?:bring|have|know|am (?:proficient|experienced|familiar|comfortable|skilled))|bring(?:ing)? (?:my|experience|hands-on|practical)|my (?:[\w-]+ ){0,3}(?:experience|expertise|skills?|knowledge|background|proficiency))\b/i;
const PAST_OR_PRESENT_WORK = /\b(?:I|we)\s+(?:also\s+|then\s+|first\s+|personally\s+|independently\s+)?(?:[a-z]+ed|built|wrote|led|ran|made|drove|cut|took|gave|set|found|kept|began|chose|did|worked|work|am building|am developing|am designing|have built|have developed)\b|\b(?:my|our)\s+(?:[\w-]+\s+){0,3}(?:project|capstone|internship|work|role|team|pipeline|backend|app|system|code|tests?)\b|\bOur team\b|\bAt [A-Z]/;

/** Classifies one clause. Order matters: an explicit claim about the applicant wins over surrounding context. */
export function classifyClause(text: string, company = ""): ClaimKind {
  const mentionsEmployer = EMPLOYER.test(text) || (company.length > 2 && new RegExp(`\\b${esc(company)}\\b`, "i").test(text));
  if (MOTIVATION.test(text)) return "applicant_motivation";
  if (LEARNING.test(text)) return "learning_objective";
  if (QUALIFICATION.test(text)) return "applicant_qualification";
  if (FUTURE.test(text)) return "future_contribution";
  if (PAST_OR_PRESENT_WORK.test(text) && FIRST_PERSON.test(text)) return "applicant_accomplishment";
  if (/^(?:experience|work|skills?|that experience|this experience|the kind of)\b/i.test(text) && /\b(?:would|could|will|carry|apply|translate|inform)\b/i.test(text)) return "future_contribution";
  if (mentionsEmployer && REQUIREMENT.test(text)) return "job_requirement";
  if (mentionsEmployer && !FIRST_PERSON.test(text)) return "employer_activity";
  if (FIRST_PERSON.test(text)) return "applicant_accomplishment";
  return "other";
}

/** Every clause of a paragraph with its class. Unmarked clauses inherit the sentence's applicant class (conservative). */
export function classifyParagraph(text: string, company = ""): Clause[] {
  const out: Clause[] = [];
  sentences(text).forEach((s, si) => {
    const parts = clauses(s);
    const own = parts.map((p) => classifyClause(p, company));
    const applicant = own.find((k) => k.startsWith("applicant_")) ?? null;
    parts.forEach((p, i) => out.push({ text: p, sentence: si, kind: own[i] === "other" ? (applicant ?? classifyClause(s, company)) : own[i] }));
  });
  return out;
}

/** Clauses whose technical terms are claims about the applicant's record (and so need evidence). */
export const isApplicantClaim = (k: ClaimKind) => k === "applicant_accomplishment" || k === "applicant_qualification" || k === "other";

/**
 * Removes mentions of the role title and employer name, tolerating dash variants, a dropped parenthetical
 * ("(May – December 2027)") and a trailing "role/position/internship". Naming the role is never a skill claim.
 */
export function stripRoleAndEmployer(text: string, title: string, company: string, extraNames: readonly string[] = [], as: { role: string; employer: string } = { role: " ", employer: " " }): string {
  const base = title.replace(/\([^)]*\)/g, " ").replace(DASHES, "-").replace(/\s+/g, " ").trim();
  const variants = new Set<string>([title, base]);
  // Title halves around " - " are often used alone ("Data Engineering Intern").
  for (const part of base.split(/\s+-\s+/)) if (part.split(/\s+/).length >= 2) variants.add(part);
  let out = text.replace(DASHES, "-");
  for (const v of [...variants].sort((a, b) => b.length - a.length)) {
    const words = v.replace(DASHES, "-").split(/[\s-]+/).filter(Boolean).map(esc);
    if (!words.length) continue;
    out = out.replace(new RegExp(`\\b${words.join("[\\s\\-/&,]+")}\\b`, "gi"), as.role);
  }
  for (const n of [company, ...extraNames]) if (n && n.trim().length > 2) out = out.replace(new RegExp(`\\b${esc(n.trim()).replace(/\\?[\s-]+/g, "[\\s\\-–—]+")}\\b`, "gi"), as.employer);
  return out;
}
