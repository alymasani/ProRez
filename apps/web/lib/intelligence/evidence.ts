/**
 * Evidence retrieval (Resume Intelligence 2.0, stage 2). Ranks the owner's
 * verified records for one job and returns a compact, aliased evidence pack
 * (same alias scheme as lib/studio/proposals.ts, so model output maps back
 * through the existing toProposal/fact-guard path with provenance intact).
 *
 * Fixes over the M6 selector: relevance is not keyword-only (concept overlap
 * including SATISFIES relations, plus plain-word overlap with the posting, so
 * strong evidence worded differently is not dropped), and it weighs technical
 * substance, ownership, outcomes, recency and verification. Context text is no
 * longer cut at 200 characters. Unverified (AI-assisted project builder) work
 * is never sent; "needs verification" items are sent marked [verify].
 */
import type { Evidence, EvidenceAccomplishment, EvidenceExperience } from "../studio/master";
import type { Aliases } from "../studio/proposals";
import type { ResumeContent } from "../studio/content";
import { mentions, satisfiers } from "../ats/taxonomy";
import type { JobInterpretation } from "./job";

export interface RankedExperience { experience: EvidenceExperience; score: number; reasons: string[]; matched: string[] }
export interface EvidencePack { text: string; aliases: Aliases; selected: Evidence; ranked: RankedExperience[]; omitted: { id: string; title: string; score: number }[] }

const STOP = new Set("the a an and or of to in for with on at by from as is are be was were this that these those our your you we will can using use used into about across within experience work working team teams role skills ability strong knowledge understanding".split(" "));
const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g)?.filter((w) => !STOP.has(w)) ?? []);

const OWNERSHIP = /\b(?:designed|built|implemented|developed|architected|wrote|created|led|owned|engineered|optimi[sz]ed|automated|integrated|deployed|debugged|validated|reduced|improved)\b/i;
const OUTCOME = /\d|\b(?:reduc|increas|improv|cut|eliminat|enabl|achiev|deliver|prevent|accelerat|sav)\w*/i;

function accomplishmentValue(a: EvidenceAccomplishment): number {
  return (OWNERSHIP.test(a.text) ? 1 : 0) + (OUTCOME.test(a.text) ? 1 : 0) + (a.text.length > 60 ? 0.5 : 0) + (a.verification === "verified" ? 0.5 : 0);
}

/** Relevance and substance of one record for this job (higher is better), with human-readable reasons. */
export function rankExperience(x: EvidenceExperience, job: JobInterpretation, jobWords: Set<string>, now = new Date()): RankedExperience {
  const usable = x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified");
  const text = [x.title, x.role ?? "", x.description, x.technologies.join(", "), ...usable.map((a) => a.text)].join("\n");
  const found = new Set(mentions(text).map((m) => m.id));
  const weight = new Map<string, number>();
  for (const r of job.requirements) {
    if (r.negated) continue;
    const w = r.importance === "required" ? 3 : r.importance === "preferred" ? 1.5 : 1;
    for (const id of r.groupIds.flat()) weight.set(id, Math.max(weight.get(id) ?? 0, w));
  }
  const matched: string[] = [];
  let concept = 0;
  for (const [id, w] of weight) {
    if (found.has(id) || satisfiers(id).some((s) => found.has(s.id))) { concept += w; matched.push(id); }
  }
  const words = tokens(text);
  let overlap = 0;
  for (const w of words) if (jobWords.has(w)) overlap++;
  const wordScore = Math.min(4, overlap / 4);
  const substance = usable.reduce((s, a) => s + accomplishmentValue(a), 0) / Math.max(1, usable.length) + Math.min(1.5, usable.length * 0.3);
  const end = x.isCurrent ? now : x.endDate ?? x.startDate;
  const ageYears = end ? Math.max(0, (now.getTime() - end.getTime()) / (365 * 864e5)) : 3;
  const recency = Math.max(0, 1.5 - ageYears * 0.4);
  const verifiedShare = usable.length ? usable.filter((a) => a.verification === "verified").length / usable.length : 0;
  const score = concept + wordScore + substance + recency + verifiedShare;
  const reasons = [
    matched.length ? `matches ${matched.length} posting skill(s)` : "",
    wordScore >= 1.5 ? "shares the posting's domain vocabulary" : "",
    substance >= 2 ? "substantial, outcome-bearing accomplishments" : "",
    recency >= 1 ? "recent" : "",
    verifiedShare < 0.5 && usable.length ? "mostly unconfirmed details" : "",
  ].filter(Boolean);
  return { experience: x, score: Math.round(score * 100) / 100, reasons, matched };
}

const yearMonth = (d: Date | null) => (d ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}` : "");

/**
 * The evidence pack for one job: all employment and education, entries already
 * in the current résumé, and the best-ranked projects (enough to choose from,
 * not the whole database).
 */
export function evidencePack(evidence: Evidence, job: JobInterpretation, jobText: string, opts: { current?: ResumeContent | null; pageLimit?: number; maxProjects?: number; now?: Date } = {}): EvidencePack {
  const jobWords = tokens(jobText);
  const pool = evidence.experiences.filter((x) => x.source !== "project_builder");
  const ranked = pool.map((x) => rankExperience(x, job, jobWords, opts.now)).sort((a, b) => b.score - a.score);
  const active = new Set((opts.current?.entries ?? []).map((e) => e.experienceId));
  const shown = new Set((opts.current?.entries ?? []).flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const always = (x: EvidenceExperience) => ["employment", "education", "certification", "training"].includes(x.kind) || active.has(x.id);
  const maxProjects = opts.maxProjects ?? ((opts.pageLimit ?? 1) >= 2 ? 9 : 6);
  const projects = ranked.filter((r) => !always(r.experience)).slice(0, maxProjects);
  const keep = new Set([...ranked.filter((r) => always(r.experience)), ...projects].map((r) => r.experience.id));
  const omitted = ranked.filter((r) => !keep.has(r.experience.id)).map((r) => ({ id: r.experience.id, title: r.experience.title, score: r.score }));

  const toId = new Map<string, string>(), toAlias = new Map<string, string>();
  let ei = 0, ai = 0;
  const lines: string[] = [];
  // Keep the master record's order (reverse-chronological) so the model sees a natural résumé shape; rank is a label.
  for (const x of pool.filter((p) => keep.has(p.id))) {
    const r = ranked.find((y) => y.experience.id === x.id)!;
    const alias = `E${++ei}`;
    toId.set(alias, x.id); toAlias.set(x.id, alias);
    const dates = [yearMonth(x.startDate), x.isCurrent ? "present" : yearMonth(x.endDate)].filter(Boolean).join(" to ");
    lines.push(`${alias} | ${x.kind} | ${x.role || x.title}${x.role && x.title !== x.role ? ` (${x.title})` : ""}${x.organization ? ` | ${x.organization}` : ""}${dates ? ` | ${dates}` : ""}${x.technologies.length ? ` | technologies: ${x.technologies.join(", ")}` : ""} | relevance ${r.score}${r.reasons.length ? ` (${r.reasons.join("; ")})` : ""}${active.has(x.id) ? " | in current résumé" : ""}`);
    if (x.description.trim()) lines.push(`  context: ${x.description.trim().slice(0, 600)}`);
    for (const a of x.accomplishments) {
      if (a.archived || a.verification === "unverified") continue;
      const aa = `A${++ai}`;
      toId.set(aa, a.id); toAlias.set(a.id, aa);
      lines.push(`  ${aa}: ${a.text}${a.verification === "needs_verification" ? " [verify]" : ""}${shown.has(a.id) ? " (shown)" : ""}`);
    }
  }
  const claimed = evidence.skills.filter((s) => ["user_confirmed", "document_supported", "project_supported"].includes(s.verification)).map((s) => s.name);
  lines.push(`CLAIMED SKILLS: ${claimed.join(", ") || "(none)"}`);
  const awards = evidence.awards.map((a) => `${a.text}${a.verification !== "verified" ? " [verify]" : ""}`);
  if (awards.length) lines.push(`AWARDS: ${awards.join("; ")}`);
  if (evidence.summary) lines.push(`OWNER'S MASTER SUMMARY: ${evidence.summary}`);
  if (omitted.length) lines.push(`(${omitted.length} lower-ranked record(s) omitted for space.)`);
  return { text: lines.join("\n"), aliases: { toId, toAlias }, selected: { ...evidence, experiences: evidence.experiences.filter((x) => keep.has(x.id)) }, ranked, omitted };
}
