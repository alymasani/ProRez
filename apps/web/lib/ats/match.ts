/**
 * Requirement-level matching (ATS-1): each requirement against the submitted
 * résumé, with the master record as the source of truth for what the owner
 * can support. Rules that keep it honest:
 *
 * - Whole-token concept matching (JavaScript ≠ Java, C ≠ C++); RELATED skills
 *   are explained but never count (Docker ≠ Kubernetes).
 * - SATISFIES relations count as semantic matches (PostgreSQL → SQL).
 * - A résumé claim the master record does not support is "unverified", never met.
 * - Something only the master record has is an opportunity, not a match.
 * - Repetition is irrelevant: matches are boolean per concept.
 * - Years compare numerically; a degree in progress does not meet a completed-degree requirement.
 */
import type { Evidence } from "../studio/master";
import { CLAIMED_SKILL_STATES } from "../studio/master";
import type { Requirement } from "./requirements";
import type { DocLine, ResumeDoc } from "./resume-doc";
import { conceptName, mentions, relatedTo, satisfiers } from "./taxonomy";

export type MatchStatus = "met" | "partially_met" | "missing" | "unverified" | "not_applicable";
export type MatchMethod = "exact" | "alias" | "semantic" | "related" | "numeric" | "inferred" | "none";

export interface EvidenceRef { text: string; section: string }
export interface RequirementResult {
  id: string; text: string; importance: Requirement["importance"]; kind: Requirement["kind"];
  status: MatchStatus; method: MatchMethod; confidence: number;
  resumeEvidence: EvidenceRef[]; masterEvidence: EvidenceRef[];
  /** Concepts found in the résumé only in the skills list (named, not demonstrated). */
  listedOnly: boolean;
  explanation: string; recommendation: string | null;
  eligibility: boolean;
}

interface Support { lines: DocLine[]; concept: string; method: MatchMethod; confidence: number }

function findIn(doc: ResumeDoc, concept: string): Support | null {
  const direct = doc.lines.filter((l) => mentions(l.text).some((m) => m.id === concept));
  if (direct.length) {
    const alias = mentions(direct[0].text).find((m) => m.id === concept)!.alias;
    return { lines: direct, concept, method: alias.toLowerCase() === conceptName(concept).toLowerCase() ? "exact" : "alias", confidence: 1 };
  }
  for (const s of satisfiers(concept)) {
    const via = doc.lines.filter((l) => mentions(l.text).some((m) => m.id === s.id));
    if (via.length) return { lines: via, concept: s.id, method: "semantic", confidence: s.confidence };
  }
  return null;
}

/** What the master record supports: claimed skills plus every concept in accomplishments and technologies. */
export interface MasterIndex { supported: Set<string>; refs: Map<string, EvidenceRef[]> }
export function masterIndex(e: Evidence | null): MasterIndex | null {
  if (!e) return null;
  const supported = new Set<string>(e.skills.filter((s) => CLAIMED_SKILL_STATES.includes(s.verification)).map((s) => s.skillId));
  const refs = new Map<string, EvidenceRef[]>();
  const add = (text: string, section: string) => {
    for (const m of mentions(text)) {
      supported.add(m.id);
      const list = refs.get(m.id) ?? [];
      if (list.length < 3 && !list.some((r) => r.text === text)) list.push({ text: text.slice(0, 240), section });
      refs.set(m.id, list);
    }
  };
  for (const x of e.experiences) {
    const where = `${x.role || x.title}${x.organization ? `, ${x.organization}` : ""}`;
    add(x.technologies.join(", "), where);
    for (const a of x.accomplishments) if (!a.archived && a.verification !== "unverified") add(a.text, where);
  }
  return { supported, refs };
}
const masterSupports = (m: MasterIndex, concept: string) => m.supported.has(concept) || satisfiers(concept).some((s) => m.supported.has(s.id));
const masterRefs = (m: MasterIndex, concept: string) => m.refs.get(concept) ?? satisfiers(concept).flatMap((s) => m.refs.get(s.id) ?? []).slice(0, 3);

const ref = (l: DocLine): EvidenceRef => ({ text: l.text.slice(0, 240), section: l.section });
const DEMONSTRATED = new Set(["experience", "projects", "summary"]);

function months(doc: ResumeDoc, concepts: string[], now: Date): number {
  const intervals: [number, number][] = [];
  for (const r of doc.roles) {
    if (r.section !== "experience" || !r.start) continue;
    if (concepts.length && !concepts.some((c) => mentions(r.text).some((m) => m.id === c || satisfiers(c).some((s) => s.id === m.id)))) continue;
    intervals.push([r.start.getTime(), Math.min((r.end ?? r.start).getTime(), now.getTime())]);
  }
  // Merge overlaps so concurrent roles are not double counted.
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0, cur: [number, number] | null = null;
  for (const iv of intervals) {
    if (!cur || iv[0] > cur[1]) { if (cur) total += cur[1] - cur[0]; cur = [...iv] as [number, number]; } else cur[1] = Math.max(cur[1], iv[1]);
  }
  if (cur) total += cur[1] - cur[0];
  // Ranges are month-granular and inclusive ("May – Aug" is four months).
  return Math.round(total / (30.44 * 24 * 3600 * 1000)) + intervals.length;
}

const base = (r: Requirement): Omit<RequirementResult, "status" | "method" | "confidence" | "explanation" | "recommendation"> => ({
  id: r.id, text: r.text, importance: r.importance, kind: r.kind, resumeEvidence: [], masterEvidence: [], listedOnly: false,
  eligibility: ["authorization", "coop_enrolment", "location", "availability"].includes(r.kind),
});

export function matchRequirement(r: Requirement, doc: ResumeDoc, master: MasterIndex | null, now = new Date()): RequirementResult {
  const b = base(r);
  if (r.negated) return { ...b, status: "not_applicable", method: "none", confidence: 1, explanation: "The posting says this is not required.", recommendation: null };

  if (r.kind === "authorization" || r.kind === "location" || r.kind === "availability") {
    return { ...b, status: "unverified", method: "none", confidence: 0.5, explanation: "Eligibility condition: a résumé cannot establish it. Employers usually ask it as an application question.", recommendation: "Answer it truthfully in the application form; do not add it to the résumé unless it helps (e.g. your location)." };
  }

  if (r.kind === "coop_enrolment") {
    const student = doc.education.some((e) => e.inProgress);
    const stated = doc.lines.filter((l) => /\b(?:co-?op|internship program|PEY|work term)\b/i.test(l.text));
    if (stated.length && student) return { ...b, status: "met", method: "exact", confidence: 0.85, resumeEvidence: stated.slice(0, 2).map(ref), explanation: "The résumé shows a degree in progress and co-op/internship enrolment.", recommendation: null };
    if (student) return { ...b, status: "unverified", method: "inferred", confidence: 0.6, resumeEvidence: doc.education.filter((e) => e.inProgress).slice(0, 1).map((e) => ({ text: e.text, section: "education" })), explanation: "A degree in progress is shown, but co-op enrolment itself is not stated.", recommendation: "If you are registered in your school's co-op program, say so (e.g. \"Co-op program\" on the education line)." };
    return { ...b, status: "missing", method: "none", confidence: 0.7, explanation: "No current enrolment is shown; this role is for enrolled students.", recommendation: null };
  }

  if (r.kind === "education") {
    const d = r.degree!;
    // A higher degree satisfies a lower requirement (a master's meets "bachelor's or equivalent").
    const PHD = /ph\.?\s?d|doctor/i.source, MASTER = /master|M\.?\s?(?:Sc|Eng|A|S)\b|MBA/i.source, BACHELOR = /bachelor|B\.?\s?(?:Sc|Eng|A|S|Comm)\b|BSc|BEng|BASc/i.source;
    const levelRe = d.level === "phd" ? new RegExp(PHD, "i") : d.level === "master" ? new RegExp(`${MASTER}|${PHD}`, "i") : d.level === "bachelor" ? new RegExp(`${BACHELOR}|${MASTER}|${PHD}`, "i") : d.level === "diploma" ? new RegExp(`diploma|${BACHELOR}|${MASTER}|${PHD}`, "i") : /./;
    const hits = doc.education.filter((e) => levelRe.test(e.text));
    if (!hits.length) return { ...b, status: "missing", method: "none", confidence: 0.8, explanation: `No ${d.level === "any" ? "" : `${d.level} `}degree found in the education section.`, recommendation: null };
    const fieldOk = !d.fields.length || d.fields.some((f) => hits.some((h) => new RegExp(f.replace(/ /g, "\\s+"), "i").test(h.text))) || (r.equivalentAccepted && hits.some((h) => /engineering|science/i.test(h.text)));
    const done = hits.some((h) => !h.inProgress);
    const evidence = hits.slice(0, 2).map((h) => ({ text: h.text, section: "education" }));
    if (!fieldOk) return { ...b, status: "partially_met", method: "inferred", confidence: 0.6, resumeEvidence: evidence, explanation: `A degree is shown, but not in ${d.fields.join(" / ")}.`, recommendation: null };
    if (!done && !d.inProgressAccepted) return { ...b, status: "partially_met", method: "inferred", confidence: 0.8, resumeEvidence: evidence, explanation: "The degree is in progress; the posting asks for a completed degree.", recommendation: "Make the expected graduation date clear; a degree in progress does not meet a completed-degree requirement." };
    return { ...b, status: "met", method: "exact", confidence: 0.9, resumeEvidence: evidence, explanation: done ? "Matching degree shown." : "Matching degree in progress, which the posting accepts.", recommendation: null };
  }

  if (r.kind === "experience_years") {
    const have = months(doc, r.years!.concepts, now) / 12;
    const need = r.years!.min;
    const what = r.years!.concepts.length ? ` with ${r.years!.concepts.map(conceptName).join(" / ")}` : "";
    if (have >= need) return { ...b, status: "met", method: "numeric", confidence: 0.75, explanation: `About ${have.toFixed(1)} years of dated work experience${what} shown; ${need} asked.`, recommendation: null };
    return { ...b, status: "missing", method: "numeric", confidence: 0.75, explanation: `About ${have.toFixed(1)} years of dated work experience${what} shown; the posting asks for ${need}.`, recommendation: r.equivalentAccepted ? "The posting accepts equivalent experience: make relevant projects and their scope clear." : "This is a real gap; do not inflate dates. Apply if the rest fits, and let projects show depth." };
  }

  if (r.kind === "certification" || r.kind === "other") {
    const words = r.text.toLowerCase().match(/[a-z][a-z+#.]{3,}/g) ?? [];
    const key = words.filter((w) => !STOP.has(w));
    const hit = doc.lines.filter((l) => key.filter((w) => l.text.toLowerCase().includes(w)).length >= Math.min(2, key.length));
    if (r.kind === "other") return { ...b, status: "not_applicable", method: "none", confidence: 0.3, resumeEvidence: hit.slice(0, 1).map(ref), explanation: "General expectation (not a checkable qualification); shown for context, not scored.", recommendation: null };
    return { ...b, status: hit.length ? "met" : "missing", method: hit.length ? "exact" : "none", confidence: 0.6, resumeEvidence: hit.slice(0, 2).map(ref), explanation: hit.length ? "Mentioned in the résumé." : "Not found in the résumé.", recommendation: null };
  }

  // Skills: every group needs one supported concept.
  const parts = r.groups.map((g) => {
    for (const c of g.anyOf) {
      const s = findIn(doc, c);
      if (s) {
        const supported = !master || masterSupports(master, s.concept);
        return { group: g, s, supported, related: null as string | null };
      }
    }
    const related = g.anyOf.flatMap((c) => relatedTo(c).map((rc) => ({ rc, c }))).find(({ rc }) => doc.lines.some((l) => mentions(l.text).some((m) => m.id === rc)));
    return { group: g, s: null, supported: false, related: related ? `${conceptName(related.rc)} (related to ${conceptName(related.c)}, but not the same)` : null };
  });
  const names = (g: { anyOf: string[] }) => g.anyOf.map(conceptName).join(" or ");
  const found = parts.filter((p) => p.s && p.supported);
  const unsupported = parts.filter((p) => p.s && !p.supported);
  const missing = parts.filter((p) => !p.s);
  const lines = [...found, ...unsupported].flatMap((p) => p.s!.lines);
  const listedOnly = lines.length > 0 && !lines.some((l) => DEMONSTRATED.has(l.section));
  const method: MatchMethod = found.some((p) => p.s!.method === "semantic") ? "semantic" : found.some((p) => p.s!.method === "alias") ? "alias" : found.length ? "exact" : missing.some((p) => p.related) ? "related" : "none";
  const opportunities = master ? missing.filter((p) => p.group.anyOf.some((c) => masterSupports(master, c))) : [];
  const masterEvidence = opportunities.flatMap((p) => p.group.anyOf.flatMap((c) => masterRefs(master!, c))).slice(0, 3);
  const confidence = found.length ? Math.min(...found.map((p) => p.s!.confidence)) : 0.9;
  const resumeEvidence = [...new Map(lines.map((l) => [l.text, ref(l)])).values()].slice(0, 3);

  if (unsupported.length) {
    return { ...b, status: "unverified", method, confidence: 0.9, resumeEvidence, masterEvidence, listedOnly,
      explanation: `The résumé claims ${unsupported.map((p) => names(p.group)).join(", ")}, but your master record does not support it.`,
      recommendation: "Confirm it in your master résumé with evidence, or remove the claim. Unsupported claims never count as met." };
  }
  const via = found.filter((p) => p.s!.method === "semantic").map((p) => `${conceptName(p.s!.concept)} → ${names(p.group)}`);
  if (!missing.length) {
    return { ...b, status: "met", method, confidence, resumeEvidence, masterEvidence: [], listedOnly,
      explanation: `${via.length ? `Shown through ${via.join("; ")}` : "Shown in the résumé"}${listedOnly ? ", but only in the skills list" : ""}.`,
      recommendation: listedOnly ? `Show ${parts.map((p) => names(p.group)).join(", ")} in an experience or project bullet; a bare skills-list mention is weaker evidence.` : null };
  }
  const missingNames = missing.map((p) => names(p.group)).join(", ");
  const relatedNote = missing.map((p) => p.related).filter(Boolean).join("; ");
  const recommendation = opportunities.length
    ? `Your master résumé supports ${opportunities.map((p) => names(p.group)).join(", ")}: add that evidence to this version.`
    : r.importance === "required" ? `Not supported by your records. Do not add it; address it with related strengths, or skip roles where it is essential.` : null;
  return { ...b, status: found.length ? "partially_met" : "missing", method, confidence, resumeEvidence, masterEvidence, listedOnly,
    explanation: `${found.length ? `Shown: ${found.map((p) => names(p.group)).join(", ")}. ` : ""}Missing: ${missingNames}.${relatedNote ? ` Related only: ${relatedNote}.` : ""}${opportunities.length ? " (In your master résumé, not in this version.)" : ""}`,
    recommendation };
}

const STOP = new Set(["with", "and", "the", "for", "that", "this", "have", "must", "able", "will", "strong", "skills", "experience", "knowledge", "ability", "work", "working", "from", "your", "you", "our", "their", "required", "preferred", "including", "excellent", "good", "proven", "demonstrated"]);
