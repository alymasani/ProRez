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
import { structuredPromptLine } from "../profile/prompt";
import { structuredText } from "../profile/types";
import type { Aliases } from "../studio/proposals";
import type { ResumeContent } from "../studio/content";
import { mentions, satisfiers } from "../ats/taxonomy";
import type { AtsContext } from "./ats-context";
import type { JobInterpretation } from "./job";

export interface RankedExperience {
  experience: EvidenceExperience;
  score: number;
  reasons: string[];
  matched: string[];
  /** Strongest individual accomplishment score within this record (M14B B5). */
  topAccomplishmentScore?: number;
}
export interface EvidencePack { text: string; aliases: Aliases; selected: Evidence; ranked: RankedExperience[]; omitted: { id: string; title: string; score: number }[] }

const STOP = new Set("the a an and or of to in for with on at by from as is are be was were this that these those our your you we will can using use used into about across within experience work working team teams role skills ability strong knowledge understanding".split(" "));
const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g)?.filter((w) => !STOP.has(w)) ?? []);

const OWNERSHIP = /\b(?:designed|built|implemented|developed|architected|wrote|created|led|owned|engineered|optimi[sz]ed|automated|integrated|deployed|debugged|validated|reduced|improved)\b/i;
const OUTCOME = /\d|\b(?:reduc|increas|improv|cut|eliminat|enabl|achiev|deliver|prevent|accelerat|sav)\w*/i;

function accomplishmentValue(a: EvidenceAccomplishment): number {
  // Approved structured facts count as substance (recorded metric = outcome, stated mechanism = depth); legacy text-only evidence scores exactly as before.
  const st = a.structured;
  const structuredBonus = st ? (st.metrics.length && !OUTCOME.test(a.text) ? 1 : 0) + (st.mechanism ? 0.5 : 0) : 0;
  return (OWNERSHIP.test(a.text) ? 1 : 0) + (OUTCOME.test(a.text) ? 1 : 0) + (a.text.length > 60 ? 0.5 : 0) + (a.verification === "verified" ? 0.5 : 0) + structuredBonus;
}

/**
 * Individual accomplishment relevance to the target job (M14B B5): evaluates each
 * accomplishment independently before experience-level narrowing so a standout
 * achievement inside a lower-aggregate project/role is never dropped prematurely.
 */
export function scoreAccomplishmentForJob(
  a: EvidenceAccomplishment,
  x: EvidenceExperience,
  job: JobInterpretation,
  jobWords: Set<string>,
  atsContext?: AtsContext | null,
): number {
  const weight = new Map<string, number>();
  for (const r of job.requirements) {
    if (r.negated) continue;
    const w = r.importance === "required" ? 3 : r.importance === "preferred" ? 1.5 : 1;
    for (const id of r.groupIds.flat()) weight.set(id, Math.max(weight.get(id) ?? 0, w));
  }
  const support = a.structured ? `${a.text}\n${structuredText(a.structured)}` : a.text; // structured technologies, mechanism and metrics are evidence too
  const found = new Set(mentions(`${support}\n${x.technologies.join(", ")}`).map((m) => m.id));
  let concept = 0;
  for (const [id, w] of weight) {
    if (found.has(id) || satisfiers(id).some((s) => found.has(s.id))) concept += w;
  }
  const words = tokens(support);
  let overlap = 0;
  for (const w of words) if (jobWords.has(w)) overlap++;
  const wordScore = Math.min(3, overlap * 0.5);
  let ctxBoost = 0;
  if (atsContext) {
    for (const req of atsContext.requirements) {
      if (!req.grounded) continue;
      for (const m of req.matches) {
        if (m.ref.type === "accomplishment" && m.ref.id === a.id) {
          const imp = req.importance === "mandatory" ? 3.5 : req.importance === "preferred" ? 2 : 1;
          const lvl = m.level === "direct" ? 1 : m.level === "contextual" ? 0.75 : m.level === "transferable" ? 0.4 : 0.15;
          ctxBoost += imp * lvl;
        }
      }
    }
  }
  return Math.round((concept + wordScore + Math.min(8, ctxBoost) + accomplishmentValue(a)) * 100) / 100;
}

/** Relevance and substance of one record for this job (higher is better), with human-readable reasons. */
export function rankExperience(x: EvidenceExperience, job: JobInterpretation, jobWords: Set<string>, now = new Date(), atsContext?: AtsContext | null): RankedExperience {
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
  const accScores = usable.map((a) => scoreAccomplishmentForJob(a, x, job, jobWords, atsContext));
  const topAccomplishmentScore = accScores.length ? Math.max(...accScores) : 0;
  const aggScore = concept + wordScore + substance + recency + verifiedShare;
  // M14B B5: a standout individual accomplishment protects its parent record from being ranked out.
  const score = Math.max(aggScore, topAccomplishmentScore * 1.15 + recency * 0.5);
  const reasons = [
    matched.length ? `matches ${matched.length} posting skill(s)` : "",
    wordScore >= 1.5 ? "shares the posting's domain vocabulary" : "",
    substance >= 2 ? "substantial, outcome-bearing accomplishments" : "",
    topAccomplishmentScore >= 5 ? "contains high-relevance individual accomplishment" : "",
    recency >= 1 ? "recent" : "",
    verifiedShare < 0.5 && usable.length ? "mostly unconfirmed details" : "",
  ].filter(Boolean);
  return { experience: x, score: Math.round(score * 100) / 100, reasons, matched, topAccomplishmentScore };
}

const yearMonth = (d: Date | null) => (d ? `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}` : "");

/**
 * The evidence pack for one job.
 * - Refinement mode (`current` provided and `!independent`): includes entries already in `current` and labels `(shown)`.
 * - Independent generation mode (`independent: true` or `!current`, M14B B5): searches eligible master evidence
 *   completely independently of any existing résumé (no `(shown)` tags, no current-project anchoring, no master summary seed),
 *   evaluating individual accomplishments across all records before narrowing the bounded pack.
 */
export function evidencePack(
  evidence: Evidence,
  job: JobInterpretation,
  jobText: string,
  opts: { current?: ResumeContent | null; independent?: boolean; atsContext?: AtsContext | null; pageLimit?: number; maxProjects?: number; maxAccomplishments?: number; now?: Date; /** Benchmark only: omit the code-computed "relevance" label from entry lines. */ relevanceLabels?: boolean } = {},
): EvidencePack {
  const independent = Boolean(opts.independent || !opts.current);
  const jobWords = tokens(jobText);
  const pool = evidence.experiences.filter((x) => x.source !== "project_builder");
  const ranked = pool.map((x) => rankExperience(x, job, jobWords, opts.now, opts.atsContext)).sort((a, b) => b.score - a.score);
  const active = independent ? new Set<string>() : new Set((opts.current?.entries ?? []).map((e) => e.experienceId));
  const shown = independent ? new Set<string>() : new Set((opts.current?.entries ?? []).flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const always = (x: EvidenceExperience) => ["employment", "education", "certification", "training"].includes(x.kind) || active.has(x.id);
  const maxProjects = opts.maxProjects ?? ((opts.pageLimit ?? 1) >= 2 ? 10 : 7);
  const projects = ranked.filter((r) => !always(r.experience)).slice(0, maxProjects);
  const keep = new Set([...ranked.filter((r) => always(r.experience)), ...projects].map((r) => r.experience.id));
  const omitted = ranked.filter((r) => !keep.has(r.experience.id)).map((r) => ({ id: r.experience.id, title: r.experience.title, score: r.score }));

  // In independent mode, bound total accomplishments sent to the model while prioritizing the strongest per-job achievements.
  const maxAccs = opts.maxAccomplishments ?? ((opts.pageLimit ?? 1) >= 2 ? 75 : 55);
  let allowedAccIds: Set<string> | null = null;
  if (independent) {
    const scoredAccs: { id: string; score: number }[] = [];
    for (const x of pool) {
      if (!keep.has(x.id)) continue;
      for (const a of x.accomplishments) {
        if (a.archived || a.verification === "unverified") continue;
        scoredAccs.push({ id: a.id, score: scoreAccomplishmentForJob(a, x, job, jobWords, opts.atsContext) });
      }
    }
    if (scoredAccs.length > maxAccs) {
      scoredAccs.sort((a, b) => b.score - a.score);
      allowedAccIds = new Set(scoredAccs.slice(0, maxAccs).map((s) => s.id));
    }
  }

  const toId = new Map<string, string>(), toAlias = new Map<string, string>();
  let ei = 0, ai = 0;
  const lines: string[] = [];
  // Keep the master record's order (reverse-chronological) so the model sees a natural résumé shape; rank is a label.
  for (const x of pool.filter((p) => keep.has(p.id))) {
    const r = ranked.find((y) => y.experience.id === x.id)!;
    const alias = `E${++ei}`;
    toId.set(alias, x.id); toAlias.set(x.id, alias);
    const dates = [yearMonth(x.startDate), x.isCurrent ? "present" : yearMonth(x.endDate)].filter(Boolean).join(" to ");
    lines.push(`${alias} | ${x.kind} | ${x.role || x.title}${x.role && x.title !== x.role ? ` (${x.title})` : ""}${x.organization ? ` | ${x.organization}` : ""}${dates ? ` | ${dates}` : ""}${x.technologies.length ? ` | technologies: ${x.technologies.join(", ")}` : ""}${x.attribution === "team" ? " | TEAM WORK (personal scope unconfirmed)" : x.attribution === "units" ? " | personal ownership confirmed per accomplishment; sole authorship not confirmed" : ""} ${opts.relevanceLabels === false ? "" : `| relevance ${r.score}${r.reasons.length ? ` (${r.reasons.join("; ")})` : ""}`}${active.has(x.id) ? " | in current résumé" : ""}`);
    if (x.description.trim()) lines.push(`  context: ${x.description.trim().slice(0, 600)}`);
    for (const a of x.accomplishments) {
      if (a.archived || a.verification === "unverified") continue;
      if (allowedAccIds && !allowedAccIds.has(a.id)) continue;
      const aa = `A${++ai}`;
      toId.set(aa, a.id); toAlias.set(a.id, aa);
      const facts = structuredPromptLine(a.structured);
      lines.push(`  ${aa}: ${a.text}${a.verification === "needs_verification" ? " [verify]" : ""}${shown.has(a.id) ? " (shown)" : ""}${facts ? ` ${facts}` : ""}`);
    }
  }
  const claimed = evidence.skills.filter((s) => ["user_confirmed", "document_supported", "project_supported"].includes(s.verification)).map((s) => s.name);
  lines.push(`CLAIMED SKILLS: ${claimed.join(", ") || "(none)"}`);
  const awards = evidence.awards.map((a) => `${a.text}${a.verification !== "verified" ? " [verify]" : ""}`);
  if (awards.length) lines.push(`AWARDS: ${awards.join("; ")}`);
  // In independent mode, do not inject OWNER'S MASTER SUMMARY so generic wording never steers fresh generation.
  if (!independent && evidence.summary) lines.push(`OWNER'S MASTER SUMMARY: ${evidence.summary}`);
  if (omitted.length) lines.push(`(${omitted.length} lower-ranked record(s) omitted for space.)`);
  return { text: lines.join("\n"), aliases: { toId, toAlias }, selected: { ...evidence, experiences: evidence.experiences.filter((x) => keep.has(x.id)) }, ranked, omitted };
}

/** Independent evidence retrieval for Operation 1 (fresh generation without any existing résumé seed, M14B B5). */
export function independentEvidencePack(
  evidence: Evidence,
  job: JobInterpretation,
  jobText: string,
  opts: { atsContext?: AtsContext | null; pageLimit?: number; maxProjects?: number; maxAccomplishments?: number; now?: Date; relevanceLabels?: boolean } = {},
): EvidencePack {
  return evidencePack(evidence, job, jobText, { ...opts, current: null, independent: true });
}
