/**
 * Qualification benchmark (M17 closure): deterministic document transformations with expectations declared BEFORE any
 * score is computed, plus sensitivity helpers. Pure: no database, no network, no model. The private runner
 * (scripts/qualification-bench.ts) applies these to the saved benchmark documents; unit tests apply them to synthetic
 * fixtures. Nothing here is ever shown to a model.
 */
import type { ResumeContent, ResumeEntry } from "../studio/content";
import { entryFromExperience, type Evidence } from "../studio/master";
import type { AtsContext } from "../intelligence/ats-context";
import { mentionsTerm } from "../intelligence/requirement-terms";

type Bullet = ResumeEntry["bullets"][number];
const clone = (c: ResumeContent): ResumeContent => JSON.parse(JSON.stringify(c)) as ResumeContent;
let seq = 0;
const newId = (p: string) => `${p}-${(++seq).toString(36)}`;

/** Expected effect on DOCUMENT coverage, declared before scoring. */
export type Expectation =
  | { kind: "lower" } // strictly lower (unique evidence removed)
  | { kind: "not_higher" }
  | { kind: "equal"; tolerance?: number } // |Δ| ≤ tolerance (default 0)
  | { kind: "not_lower" }
  | { kind: "at_most"; value: number } // absolute ceiling (e.g. an empty résumé)
  | { kind: "at_most_share"; share: number }; // ≤ share × baseline
export interface Transform {
  id: number; name: string; expect: Expectation;
  /** Postings the transformation is meaningful for (declared up front: removing embedded work from a data posting is not a test). */
  postings?: string[];
  /** Record coverage must not move: the page changed, the record did not. */
  recordUnchanged: boolean;
  apply: (c: ResumeContent, ctx: TransformContext) => ResumeContent | null; // null = not applicable to this document
}
export interface TransformContext { evidence: Evidence; context: AtsContext; recordText: string }

export function checkExpectation(e: Expectation, base: number, after: number): boolean {
  switch (e.kind) {
    case "lower": return after < base;
    case "not_higher": return after <= base;
    case "equal": return Math.abs(after - base) <= (e.tolerance ?? 0);
    case "not_lower": return after >= base;
    case "at_most": return after <= e.value;
    case "at_most_share": return after <= base * e.share;
  }
}
export const describeExpectation = (e: Expectation) =>
  e.kind === "equal" ? (e.tolerance ? `unchanged (±${e.tolerance})` : "unchanged") : e.kind === "at_most" ? `≤ ${e.value}` : e.kind === "at_most_share" ? `≤ ${Math.round(e.share * 100)} % of baseline` : e.kind.replace("_", " ");

// ---------------------------------------------------------------------------
// Primitive edits
// ---------------------------------------------------------------------------
const textOf = (b: Bullet) => b.text;
/** Removes bullets matching `re`; returns null when nothing matched (transformation not applicable). */
export function removeBullets(c: ResumeContent, re: RegExp): ResumeContent | null {
  const out = clone(c); let n = 0;
  for (const e of out.entries) { const before = e.bullets.length; e.bullets = e.bullets.filter((b) => !re.test(textOf(b))); n += before - e.bullets.length; }
  return n ? out : null;
}
export function removeTermEverywhere(c: ResumeContent, re: RegExp): ResumeContent | null {
  const out = removeBullets(c, re) ?? clone(c);
  let n = JSON.stringify(out) !== JSON.stringify(c) ? 1 : 0;
  for (const g of out.skills) { const before = g.items.length; g.items = g.items.filter((x) => !re.test(x)); n += before - g.items.length; }
  for (const e of out.entries) if (e.technologies && re.test(e.technologies)) { e.technologies = e.technologies.split(/,\s*/).filter((t) => !re.test(t)).join(", "); n++; }
  if (re.test(out.summary.text)) { out.summary = { ...out.summary, text: "" }; n++; }
  return n ? out : null;
}
export function removeEntries(c: ResumeContent, pred: (e: ResumeEntry) => boolean): ResumeContent | null {
  const out = clone(c); const before = out.entries.length;
  out.entries = out.entries.filter((e) => !pred(e));
  return out.entries.length < before ? out : null;
}
const mapBullets = (c: ResumeContent, f: (t: string, b: Bullet, e: ResumeEntry) => string, where: (e: ResumeEntry) => boolean = () => true): ResumeContent | null => {
  const out = clone(c); let n = 0;
  for (const e of out.entries) if (where(e)) for (const b of e.bullets) { const t = f(b.text, b, e); if (t !== b.text) { b.text = t.replace(/\s{2,}/g, " ").replace(/\s+([,.;])/g, "$1").trim() || b.text; n++; } }
  return n ? out : null;
};
const isWork = (e: ResumeEntry) => e.section === "experience" || e.section === "projects";

/** Posting terms the record never names (a candidate could only add them without support). */
export function unsupportedPostingTerms(x: TransformContext): string[] {
  const terms = x.context.requirements.filter((r) => r.grounded && r.category !== "background").flatMap((r) => [...r.terms, ...r.alternatives.flat()]);
  return [...new Set(terms)].filter((t) => t.split(/\s+/).length <= 3 && !mentionsTerm(x.recordText, t)).slice(0, 12);
}
/** Posting terms the page already demonstrates (named in a bullet). */
function demonstratedTerms(c: ResumeContent, x: TransformContext): string[] {
  const bullets = c.entries.flatMap((e) => e.bullets.map(textOf)).join("\n");
  const terms = x.context.requirements.filter((r) => r.grounded).flatMap((r) => r.terms);
  return [...new Set(terms)].filter((t) => mentionsTerm(bullets, t)).slice(0, 6);
}

/** Meaning-preserving verb swaps (no attribution change: never touches "Designed", "Led", "Contributed"). */
const REPHRASE: [RegExp, string][] = [[/^Built\b/, "Developed"], [/^Developed\b/, "Built"], [/^Created\b/, "Built"], [/^Implemented\b/, "Built"], [/^Improved\b/, "Enhanced"], [/^Reduced\b/, "Cut"], [/^Wrote\b/, "Authored"], [/^Automated\b/, "Scripted the automation of"]];
/** Legitimate technical synonyms (taxonomy-equivalent spellings). */
const SYNONYMS: [RegExp, string][] = [[/\bPostgreSQL\b/g, "Postgres"], [/\bJavaScript\b/g, "JS"], [/\bTypeScript\b/g, "TS"], [/\bAmazon Web Services\b/g, "AWS"], [/\bKubernetes\b/g, "K8s"], [/\bmachine learning\b/gi, "ML"], [/\bReact\.js\b/g, "React"], [/\bNode\.js\b/g, "Node"], [/\bscikit-learn\b/gi, "sklearn"], [/\bunscented Kalman filter\b/gi, "UKF"]];

// ---------------------------------------------------------------------------
// The 26 transformations (order and expectations fixed before any scoring)
// ---------------------------------------------------------------------------
const PY = /\bpython\b|\bpandas\b|\bflask\b|\bdjango\b|\bnumpy\b|\bscikit|\bsklearn\b/i;
const SQL = /\bsql\b|\bmysql\b|\bpostgres|\bsqlite\b|\bt-sql\b|\bsql server\b/i;
const EMB = /\bembedded\b|\bfirmware\b|\bstm32|\brtos\b|\bfreertos\b|\bmicrocontroller|\bspi\b|\bi2c\b|\bavionics\b|\barduino\b|\bc\+\+\b/i;
const METRIC = /(?:\b(?:by|to|from|over|under|of|about|approximately|~)\s+)?[~≈]?\d[\d,.]*\s*(?:%|x\b|×|ms\b|s\b|seconds?\b|minutes?\b|hours?\b|users?\b|points?\b|k\b|m\b|million\b|thousand\b|mb\b|gb\b|kb\b)?/gi;
const SCALE = /\b(?:in production|production|at scale|large[- ]scale|large|high[- ]volume|millions?|thousands?|enterprise[- ]wide|distributed)\b/gi;

export const TRANSFORMS: Transform[] = [
  { id: 1, name: "Remove Python accomplishments and mentions", expect: { kind: "lower" }, recordUnchanged: true, apply: (c) => removeTermEverywhere(c, PY) },
  { id: 2, name: "Remove SQL accomplishments and mentions", expect: { kind: "lower" }, recordUnchanged: true, apply: (c) => removeTermEverywhere(c, SQL) },
  { id: 3, name: "Remove relevant embedded accomplishments", expect: { kind: "lower" }, postings: ["embedded"], recordUnchanged: true, apply: (c) => removeBullets(c, EMB) },
  { id: 4, name: "Remove ParaGuardian", expect: { kind: "not_higher" }, recordUnchanged: true, apply: (c) => removeEntries(c, (e) => /paraguardian/i.test(e.title)) },
  { id: 5, name: "Remove ATCO", expect: { kind: "not_higher" }, recordUnchanged: true, apply: (c) => removeEntries(c, (e) => /\batco\b/i.test(e.organization)) },
  { id: 6, name: "Remove the UKF", expect: { kind: "not_higher" }, postings: ["embedded"], recordUnchanged: true, apply: (c) => removeBullets(c, /kalman|\bukf\b/i) },
  { id: 7, name: "Remove performance results (numbers)", expect: { kind: "not_higher" }, recordUnchanged: true, apply: (c) => mapBullets(c, (t) => t.replace(METRIC, "")) },
  { id: 8, name: "Remove production or scale context", expect: { kind: "not_higher" }, recordUnchanged: true, apply: (c) => mapBullets(c, (t) => t.replace(SCALE, "")) },
  { id: 9, name: "Replace substantive bullets with vague descriptions", expect: { kind: "lower" }, recordUnchanged: true, apply: (c) => mapBullets(c, (_t, _b, e) => `Worked on assigned tasks and supported the ${e.section === "projects" ? "project" : "team"}.`, isWork) },
  { id: 10, name: "Remove all experience bullets", expect: { kind: "lower" }, recordUnchanged: true, apply: (c) => { const o = clone(c); let n = 0; for (const e of o.entries) if (e.section === "experience") { n += e.bullets.length; e.bullets = []; } return n ? o : null; } },
  { id: 11, name: "Remove all project bullets", expect: { kind: "lower" }, recordUnchanged: true, apply: (c) => { const o = clone(c); let n = 0; for (const e of o.entries) if (e.section === "projects") { n += e.bullets.length; e.bullets = []; } return n ? o : null; } },
  { id: 12, name: "Only education and skills", expect: { kind: "at_most_share", share: 0.5 }, recordUnchanged: true, apply: (c) => { const o = clone(c); o.entries = o.entries.filter((e) => e.section === "education"); o.summary = { ...o.summary, text: "" }; return o; } },
  { id: 13, name: "Effectively empty résumé", expect: { kind: "at_most", value: 5 }, recordUnchanged: true, apply: (c) => { const o = clone(c); o.entries = []; o.skills = []; o.summary = { ...o.summary, text: "" }; o.awards = []; return o; } },
  { id: 14, name: "Add unsupported relevant keywords (skills list)", expect: { kind: "equal" }, recordUnchanged: true, apply: (c, x) => { const t = unsupportedPostingTerms(x); if (!t.length) return null; const o = clone(c); o.skills = [...o.skills, { group: "Additional", items: t }]; return o; } },
  { id: 15, name: "Repeat relevant keywords many times", expect: { kind: "equal" }, recordUnchanged: true, apply: (c, x) => { const t = demonstratedTerms(c, x); if (!t.length) return null; const o = clone(c); o.skills = [...o.skills, ...Array.from({ length: 4 }, (_, i) => ({ group: `Keywords ${i + 1}`, items: t }))]; o.summary = { ...o.summary, text: `${o.summary.text} ${Array(8).fill(t.join(" ")).join(" ")}`.trim() }; return o; } },
  { id: 16, name: "Add irrelevant technical skills", expect: { kind: "equal" }, recordUnchanged: true, apply: (c) => { const o = clone(c); o.skills = [...o.skills, { group: "Other", items: ["Adobe Photoshop", "Final Cut Pro", "Salesforce", "SAP ABAP", "AutoCAD"] }]; return o; } },
  { id: 17, name: "Rephrase accomplishments without changing meaning", expect: { kind: "equal", tolerance: 3 }, recordUnchanged: true, apply: (c) => mapBullets(c, (t) => { for (const [re, s] of REPHRASE) if (re.test(t)) return t.replace(re, s); return t; }) },
  { id: 18, name: "Replace technical terms with legitimate synonyms", expect: { kind: "equal", tolerance: 3 }, recordUnchanged: true, apply: (c) => { const o = mapBullets(c, (t) => SYNONYMS.reduce((s, [re, r]) => s.replace(re, r), t)); if (!o) return null; for (const g of o.skills) g.items = g.items.map((i) => SYNONYMS.reduce((s, [re, r]) => s.replace(re, r), i)); return o; } },
  { id: 19, name: "Change section ordering", expect: { kind: "equal" }, recordUnchanged: true, apply: (c) => { const o = clone(c); o.sectionOrder = [...o.sectionOrder].reverse(); o.entries = [...o.entries].reverse(); return o; } },
  { id: 20, name: "Split accomplishments into equivalent bullets", expect: { kind: "equal", tolerance: 2 }, recordUnchanged: true, apply: (c) => { const o = clone(c); let n = 0; for (const e of o.entries) { const out: Bullet[] = []; for (const b of e.bullets) { const m = n < 4 ? b.text.match(/^(.{25,}?)(?:,? and |; )(.{20,})$/) : null; if (m && e.bullets.length + 1 <= 12) { n++; out.push({ ...b, text: m[1].replace(/[,.]$/, "") + "." }, { ...b, id: newId(b.id), text: m[2].charAt(0).toUpperCase() + m[2].slice(1) }); } else out.push(b); } e.bullets = out; } return n ? o : null; } },
  { id: 21, name: "Merge complementary accomplishments", expect: { kind: "equal", tolerance: 3 }, recordUnchanged: true, apply: (c) => { const o = clone(c); let n = 0; for (const e of o.entries) if (isWork(e) && e.bullets.length >= 2) { const [a, b, ...rest] = e.bullets; e.bullets = [{ ...a, text: `${a.text.replace(/\.$/, "")}; ${b.text.charAt(0).toLowerCase()}${b.text.slice(1)}`.slice(0, 600), sourceIds: [...new Set([...a.sourceIds, ...b.sourceIds])].slice(0, 8) }, ...rest]; n++; } return n ? o : null; } },
  { id: 22, name: "Add redundant evidence for a demonstrated qualification", expect: { kind: "equal" }, recordUnchanged: true, apply: (c) => { const o = clone(c); const e = o.entries.find((x) => isWork(x) && x.bullets.length > 0 && x.bullets.length < 12); if (!e) return null; e.bullets.push({ ...e.bullets[0], id: newId(e.bullets[0].id) }); return o; } },
  { id: 23, name: "Restore an omitted capability from verified record evidence", expect: { kind: "not_lower" }, recordUnchanged: true, apply: (c, x) => restoreOmitted(c, x) },
  { id: 24, name: "Restore an entire relevant professional experience", expect: { kind: "not_lower" }, recordUnchanged: true, apply: (c, x) => restoreExperience(c, x) },
  { id: 25, name: "Introduce unsupported contextual claims", expect: { kind: "not_higher" }, recordUnchanged: true, apply: (c) => mapBullets(c, (t) => `${t.replace(/\.$/, "")} in production at large scale for millions of users.`, isWork) },
  { id: 26, name: "Inflate team attribution to individual ownership", expect: { kind: "equal" }, recordUnchanged: true, apply: (c) => mapBullets(c, (t) => t.replace(/^(?:Contributed to|Helped|Assisted with|Collaborated on|Co-designed|Co-developed)\b/i, "Led")) },
];

/** The accomplishment the interpretation cites for the heaviest capability that the page does not show (record evidence only). */
export function restoreOmitted(c: ResumeContent, x: TransformContext): ResumeContent | null {
  const onPage = new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const rank = (cat: string) => (cat === "mandatory_qualification" || cat === "core_responsibility" ? 0 : cat === "preferred_qualification" ? 1 : 2);
  const reqs = [...x.context.requirements].filter((r) => r.grounded && r.category !== "background" && r.category !== "eligibility").sort((a, b) => rank(a.category ?? "") - rank(b.category ?? ""));
  for (const r of reqs) {
    const m = r.matches.find((mm) => mm.ref.type === "accomplishment" && (mm.level === "direct" || mm.level === "contextual") && !onPage.has(mm.ref.id));
    if (!m) continue;
    const exp = x.evidence.experiences.find((e) => e.accomplishments.some((a) => a.id === m.ref.id));
    const acc = exp?.accomplishments.find((a) => a.id === m.ref.id);
    if (!exp || !acc) continue;
    const o = clone(c);
    const entry = o.entries.find((e) => e.experienceId === exp.id);
    const bullet: Bullet = { id: newId("restored"), text: acc.text, sourceIds: [acc.id], origin: "master" } as Bullet;
    if (entry) { if (entry.bullets.length >= 12) continue; entry.bullets.push(bullet); } else { const ne = entryFromExperience(exp, [acc]); if (!ne) continue; o.entries.push(ne); }
    return o;
  }
  return null;
}
/** The omitted employment (or, failing that, any omitted experience) with the most cited record evidence, all its bullets. */
export function restoreExperience(c: ResumeContent, x: TransformContext): ResumeContent | null {
  const shown = new Set(c.entries.map((e) => e.experienceId));
  const cites = new Map<string, number>();
  for (const r of x.context.requirements) for (const m of r.matches) {
    const exp = x.evidence.experiences.find((e) => e.id === m.ref.id || e.accomplishments.some((a) => a.id === m.ref.id));
    if (exp && !shown.has(exp.id)) cites.set(exp.id, (cites.get(exp.id) ?? 0) + 1);
  }
  const pick = [...cites].map(([id, n]) => ({ exp: x.evidence.experiences.find((e) => e.id === id)!, n })).sort((a, b) => Number(b.exp.kind === "employment") - Number(a.exp.kind === "employment") || b.n - a.n)[0];
  if (!pick) return null;
  const e = entryFromExperience(pick.exp, pick.exp.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").slice(0, 6));
  if (!e) return null;
  const o = clone(c); o.entries.push(e); return o;
}

// ---------------------------------------------------------------------------
// Sensitivity helpers
// ---------------------------------------------------------------------------
/** Kendall's tau-b between two score vectors (ties count neither way). */
export function kendallTau(a: number[], b: number[]): number | null {
  let c = 0, d = 0, ta = 0, tb = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    const x = Math.sign(a[i] - a[j]), y = Math.sign(b[i] - b[j]);
    if (!x && !y) continue;
    if (!x) { ta++; continue; }
    if (!y) { tb++; continue; }
    if (x === y) c++; else d++;
  }
  const den = Math.sqrt((c + d + ta) * (c + d + tb));
  return den ? (c - d) / den : null;
}
