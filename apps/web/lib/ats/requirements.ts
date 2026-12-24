/**
 * Job description → structured requirements (ATS-1), deterministic.
 *
 * Every requirement keeps its source sentence and character span. Importance
 * comes from the section it sits in (Requirements / Preferred / Responsibilities)
 * and from cue words on the line ("must", "an asset"); technologies mentioned
 * only in responsibilities or company prose are keyword *context*, never
 * mandatory. Skill lists keep their logic: "Java or C++" is one requirement
 * met by either, "Python and SQL" needs both, "C/C++" and "such as …" mean any.
 */
import { withoutAgeLimits } from "../matching/age";
import { createHash } from "node:crypto";
import { mentions } from "./taxonomy";

/** 2: degree alternatives ("Bachelor's or Master's") resolve to the lowest accepted level. */
export const REQUIREMENTS_VERSION = 2;

export type Importance = "required" | "preferred" | "context";
export type RequirementKind = "skill" | "experience_years" | "education" | "coop_enrolment" | "certification" | "authorization" | "location" | "availability" | "other";
export type DegreeLevel = "diploma" | "bachelor" | "master" | "phd" | "any";

export interface Requirement {
  id: string;
  text: string;
  span: [number, number];
  importance: Importance;
  kind: RequirementKind;
  /** AND of OR-groups of concept ids. */
  groups: { anyOf: string[] }[];
  years: { min: number; concepts: string[] } | null;
  degree: { level: DegreeLevel; fields: string[]; inProgressAccepted: boolean } | null;
  negated: boolean;
  equivalentAccepted: boolean;
  /** Vague wording ("familiarity with", "exposure to", "understanding of"). */
  soft: boolean;
}

const HEADINGS: [RegExp, Importance | "ignore"][] = [
  [/^(?:preferred|nice[- ]to[- ]haves?|bonus(?: points)?|assets?|desired|good to have|pluses|it would be great if|extra credit)\b/i, "preferred"],
  [/^(?:requirements?|qualifications?|required|minimum qualifications|basic qualifications|must[- ]haves?|what you(?:'|’)?ll need|what you bring|what we(?:'|’)?re looking for|who you are|you have|you are|skills(?: and| &)? (?:experience|qualifications)|about you|eligibility)\b/i, "required"],
  [/^(?:responsibilities|what you(?:'|’)?ll do|duties|the role|your role|day[- ]to[- ]day|key responsibilities|in this role|job description)\b/i, "context"],
  [/^(?:about (?:us|the company|the team)|benefits|perks|what we offer|compensation|equal opportunity|how to apply|our commitment|why join)\b/i, "ignore"],
];
const PREFERRED_CUE = /\b(?:preferred|nice to have|an asset|is an asset|are an asset|a plus|is a plus|bonus|desirable|ideally|would be beneficial|considered an asset)\b/i;
const REQUIRED_CUE = /\b(?:must|required|requirement|minimum|need to|needs to|mandatory|essential)\b/i;
const SOFT_CUE = /\b(?:familiarity with|exposure to|understanding of|awareness of|interest in|basic knowledge)\b/i;
const NEGATION = /\b(?:no (?:prior |previous )?(?:\w+ ){0,3}(?:experience|knowledge)(?: \w+){0,4} (?:is )?(?:required|needed|necessary)|not (?:required|necessary|needed)|don(?:'|’)?t need|do not need)\b/i;
const EQUIVALENT = /\bor (?:equivalent|related|comparable) (?:experience|field|discipline|work experience|combination)|or equivalent\b/i;
const YEARS = /\b(\d{1,2})\s*(?:\+|plus)?\s*(?:[-–to]+\s*\d{1,2}\s*)?(?:years?|yrs?)\b(?:\s+of)?(?:[^.;]{0,60}?\b(?:experience|work(?:ing)?|developing|programming|in industry))?/i;
const DEGREE = /\b(bachelor(?:'|’)?s?|B\.?\s?(?:Sc|Eng|A|S)\b|undergraduate|master(?:'|’)?s|M\.?\s?(?:Sc|Eng|S)\b|ph\.?\s?d|doctorate|diploma|degree|post[- ]secondary)\b/i;
const IN_PROGRESS = /\b(?:currently (?:enrolled|pursuing|studying|registered)|pursuing|working towards?|enrolled in|students?|in progress|returning to (?:school|studies)|undergraduate student)\b/i;
const COOP = /\b(?:co-?op|internship program|work[- ]integrated learning|PEY|work term|returning to (?:full[- ]time )?(?:school|studies))\b/i;
const AUTHORIZATION = /\b(?:(?:legally )?(?:eligible|entitled|authori[sz]ed) to work|work (?:permit|authori[sz]ation)|citizen(?:ship)?|permanent resident|visa sponsorship|sponsorship|security clearance|clearance)\b/i;
const LOCATION = /\b(?:on[- ]site|in[- ]office|in person|hybrid|relocat\w*|commut\w*|based in|located in|within commuting)\b/i;
const AVAILABILITY = /\b(?:available to start|start date|\d{1,2}[- ](?:to[- ]\d{1,2}[- ])?months?(?: work term| term| internship| co-?op)?|full[- ]time (?:for|during)|summer \d{4}|(?:january|may|september|fall|winter|spring|summer) \d{4} (?:start|term))\b/i;
const CERT = /\b(?:certification|certified|certificate|P\.?\s?Eng|EIT|licen[cs]e[d]?|registration with)\b/i;
const FIELDS = ["computer engineering", "software engineering", "electrical engineering", "mechanical engineering", "computer science", "mechatronics", "engineering physics", "mathematics", "physics", "data science", "information technology", "engineering"];

/**
 * The lowest degree level a line accepts. Degree levels named together are
 * alternatives ("Bachelor's or Master's", "BSc/MSc", "Master's preferred" on a
 * bachelor's line): any one of them satisfies the requirement, so the lowest wins.
 */
export function minimumDegreeLevel(line: string): DegreeLevel {
  const levels: DegreeLevel[] = [];
  if (/diploma/i.test(line)) levels.push("diploma");
  if (/bachelor|B\.?\s?(?:Sc|Eng|A|S)\b|undergraduate/i.test(line)) levels.push("bachelor");
  if (/master|M\.?\s?(?:Sc|Eng|S)\b/i.test(line)) levels.push("master");
  if (/ph\.?\s?d|doctor/i.test(line)) levels.push("phd");
  return levels[0] ?? "any";
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 10);

/** Lines with their offsets; long prose lines are split into sentences. */
function lines(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let offset = 0;
  for (const raw of text.split(/\n/)) {
    const lineStart = offset;
    offset += raw.length + 1;
    if (!raw.trim()) continue;
    const parts = raw.length > 160 ? raw.split(/(?<=[.!?])\s+(?=[A-Z])/u) : [raw];
    let at = lineStart;
    for (const p of parts) {
      const idx = text.indexOf(p, at);
      out.push({ text: p, start: idx < 0 ? at : idx });
      at = (idx < 0 ? at : idx) + p.length;
    }
  }
  return out;
}

const clean = (s: string) => s.replace(/^[\s•*·▪◦\-–—>]+|\s+$/g, "").replace(/^\d+[.)]\s+/, "");

/** Mentions split into logical groups: AND between groups, OR inside one. */
export function skillGroups(sentence: string): { anyOf: string[] }[] {
  const ms = mentions(sentence).filter((m, i, all) => all.findIndex((x) => x.id === m.id) === i);
  if (!ms.length) return [];
  // One list introduced by examples or alternatives: any one satisfies it.
  const alternatives = /\b(?:one or more of|one of|any of|at least one of|such as|e\.g\.|for example|including|like)\b/i;
  if (alternatives.test(sentence) && ms.length > 1) {
    const cut = sentence.search(alternatives);
    const before = ms.filter((m) => m.index < cut);
    const after = ms.filter((m) => m.index >= cut);
    // "Python, including Django or Flask": the named skill is required; the examples are any-of.
    return [...before.map((m) => ({ anyOf: [m.id] })), ...(after.length ? [{ anyOf: after.map((m) => m.id) }] : [])];
  }
  // Runs of mentions joined by ",", "and", "or", "/": the run's last connector decides OR versus AND
  // ("Python, C, or C++" = any one; "Python, SQL and Git" = all). "/" always means either.
  type Link = "slash" | "or" | "and" | "comma" | "break";
  const link = (between: string): Link => {
    const b = between.trim().toLowerCase();
    if (b === "/" || b === "|") return "slash";
    if (/^(?:,\s*)?(?:and\/or|or)$/.test(b)) return "or";
    if (/^(?:,\s*)?(?:and|&|as well as)$/.test(b)) return "and";
    if (b === ",") return "comma";
    return "break";
  };
  const runs: { ids: string[]; links: Link[] }[] = [{ ids: [ms[0].id], links: [] }];
  for (let i = 1; i < ms.length; i++) {
    const l = link(sentence.slice(ms[i - 1].index + ms[i - 1].alias.length, ms[i].index));
    if (l === "break") runs.push({ ids: [ms[i].id], links: [] });
    else { runs[runs.length - 1].ids.push(ms[i].id); runs[runs.length - 1].links.push(l); }
  }
  const groups: { anyOf: string[] }[] = [];
  for (const run of runs) {
    const last = run.links.filter((l) => l !== "slash").at(-1);
    if (last === "or") { groups.push({ anyOf: run.ids }); continue; }
    // AND run: still merge slash pairs ("C/C++, Python and Git" = (C or C++) and Python and Git).
    let current = [run.ids[0]];
    for (let i = 1; i < run.ids.length; i++) {
      if (run.links[i - 1] === "slash") current.push(run.ids[i]);
      else { groups.push({ anyOf: current }); current = [run.ids[i]]; }
    }
    groups.push({ anyOf: current });
  }
  return groups;
}

export function extractRequirements(description: string): Requirement[] {
  const text = description.slice(0, 32_000);
  const out: Requirement[] = [];
  let section: Importance | "ignore" | null = null;
  let hasQualificationSection = false;
  for (const { text: raw, start } of lines(text)) {
    const line = clean(raw);
    if (!line) continue;
    const heading = line.length < 70 && !/[.;]$/.test(line) ? HEADINGS.find(([re]) => re.test(line.replace(/[:\s]+$/, ""))) : undefined;
    if (heading) {
      section = heading[1];
      if (section === "required" || section === "preferred") hasQualificationSection = true;
      if (line.replace(/^[^:]*:/, "").trim().length < 3) continue; // a bare heading
    }
    if (section === "ignore") continue;
    const negated = NEGATION.test(line);
    let importance: Importance = PREFERRED_CUE.test(line) ? "preferred"
      : section === "preferred" ? "preferred"
      : section === "required" || (REQUIRED_CUE.test(line) && section !== "context") ? "required"
      : section === "context" ? "context"
      : REQUIRED_CUE.test(line) ? "required" : "context";
    if (section === "context" && REQUIRED_CUE.test(line) && !hasQualificationSection) importance = "required";

    const groups = skillGroups(line);
    const yearsMatch = YEARS.exec(withoutAgeLimits(line));
    const years = yearsMatch && /experience|work|develop|program|industry/i.test(line) && !/\byears? (?:of (?:study|school|university|post-secondary))|\b(?:\d)(?:st|nd|rd|th) year\b/i.test(line)
      ? { min: Number(yearsMatch[1]), concepts: groups.flatMap((g) => g.anyOf) } : null;
    const degreeHit = DEGREE.exec(line);
    const kind: RequirementKind =
      AUTHORIZATION.test(line) ? "authorization"
      : COOP.test(line) && /\b(?:enrolled|enrol|registered|returning|eligible|must be|currently|student)\b/i.test(line) ? "coop_enrolment"
      : years ? "experience_years"
      : degreeHit && !/\b(?:co-?op|internship)\b/i.test(line) ? "education"
      : CERT.test(line) && !groups.length ? "certification"
      : groups.length ? "skill"
      : AVAILABILITY.test(line) ? "availability"
      : LOCATION.test(line) && /\b(?:must|required|able to|will)\b/i.test(line) ? "location"
      : "other";
    if (kind === "other" && (importance === "context" || line.split(/\s+/).length < 4)) continue;
    if (kind === "skill" && importance === "context" && !groups.length) continue;
    const degree = kind === "education" ? {
      level: minimumDegreeLevel(line),
      fields: FIELDS.filter((f) => new RegExp(`\\b${f}\\b`, "i").test(line)),
      inProgressAccepted: IN_PROGRESS.test(line),
    } : null;
    const req: Requirement = {
      id: `r-${hash(`${kind}|${line.toLowerCase()}`)}`,
      text: line.slice(0, 400), span: [start, start + raw.length],
      importance: kind === "authorization" || kind === "coop_enrolment" || kind === "location" || kind === "availability" ? (importance === "preferred" ? "preferred" : "required") : importance,
      kind, groups: kind === "authorization" || kind === "coop_enrolment" ? [] : groups, years, degree,
      negated, equivalentAccepted: EQUIVALENT.test(line), soft: SOFT_CUE.test(line),
    };
    out.push(req);
  }
  // De-duplicate: the same need stated twice counts once (keeping the stronger importance).
  const rank = { required: 2, preferred: 1, context: 0 };
  const seen = new Map<string, Requirement>();
  for (const r of out) {
    const key = r.kind === "skill" ? `skill|${r.groups.map((g) => [...g.anyOf].sort().join("/")).sort().join("&")}|${r.negated}` : `${r.kind}|${r.text.toLowerCase()}`;
    const prev = seen.get(key);
    if (!prev) seen.set(key, r);
    else if (rank[r.importance] > rank[prev.importance]) seen.set(key, { ...r, id: prev.id });
  }
  return [...seen.values()];
}
