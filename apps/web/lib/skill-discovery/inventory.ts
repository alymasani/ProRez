/**
 * Unified Master Skills inventory (Stage 2 GitHub discovery). Pure and deterministic: consolidates every repository scan
 * with the master record into one entry per skill, keeping five dimensions apart:
 *
 *   discovery     where the skill appears (repositories, files, how strongly: declared · present · referenced)
 *   involvement   what the owner's commits show: authored (own commits on the area that uses it) · contributor (own
 *                 commits in the repository, not attributable to the area) · teammate (the area was committed by others
 *                 only) · none
 *   proficiency   demonstrated · working · exposure · none · unassessed: a conservative reading of authored, code-level
 *                 evidence. A declared dependency alone is never more than exposure.
 *   confidence    high · medium · low: how strong the attribution behind that reading is
 *   eligibility   eligible (the master record already supports it) · needs_confirmation (GitHub shows it, the record does
 *                 not: an owner-confirmation proposal) · not_eligible (no personal involvement at all)
 *
 * Nothing here changes the master record. Résumé and letter writers keep reading only owner-approved evidence; this
 * inventory tells the owner what the writers cannot see yet and asks one concise question per skill.
 */
import { conceptIds } from "../ats/taxonomy";
import type { Evidence } from "../studio/master";
import { dedupe, impliedCompetencies, kindOf, type SkillKind } from "./classify";
import { areaOf, type RepoScan } from "./scan";
import { canonical, countsAsSkill, isTech, skillCategory, skillName, type Signal, type SignalLevel, type SignalSource } from "./signals";

export const INVENTORY_VERSION = 5;
export type InvolvementLevel = "authored" | "contributor" | "teammate" | "none";
export type Proficiency = "demonstrated" | "working" | "exposure" | "none" | "unassessed";
export type Confidence = "high" | "medium" | "low";
export type Eligibility = "eligible" | "needs_confirmation" | "not_eligible";

export interface SkillRepoEvidence {
  repo: string; involvement: InvolvementLevel; codeLevel: boolean; levels: SignalLevel[]; sources: SignalSource[]; paths: string[];
  lastOwn: string | null; experience: { id: string; title: string } | null;
}
export interface InventorySkill {
  id: string; name: string; category: string; domain: string;
  /** competency (canonical, proposable) · dependency / tooling (raw inventory, internal only). */
  kind: SkillKind;
  /** Derived competencies: the found skills that demonstrate it (taxonomy hierarchy); absent when found directly. */
  derivedFrom?: string[];
  discovery: { repos: number; strongest: SignalLevel | null };
  involvement: InvolvementLevel; proficiency: Proficiency; confidence: Confidence; eligibility: Eligibility;
  recordSupported: boolean; lastUsed: string | null; evidence: SkillRepoEvidence[];
}
export interface ConfirmationProposal {
  key: string; skill: string; name: string; domain: string; involvement: InvolvementLevel; proficiency: Proficiency; confidence: Confidence;
  repos: string[]; experiences: { id: string; title: string }[]; lastUsed: string | null; question: string;
}
export interface SkillInventory {
  version: number; generatedAt: string;
  repos: { total: number; scanned: number; withOwnCommits: number; viaPullRequests: number; partial: number; empty: number; failed: number };
  skills: InventorySkill[]; proposals: ConfirmationProposal[];
  /** Counts are competencies only; `raw` keeps the dependency and tooling inventory visible without calling it skills. */
  summary: { skills: number; eligible: number; needsConfirmation: number; notEligible: number; recordOnly: number; derived: number; byDomain: Record<string, number>; raw: { dependencies: number; tooling: number; dependenciesAuthored: number } };
}

const DOMAIN: Record<string, string> = {
  Languages: "Programming languages", Backend: "Software and full-stack", Frontend: "Software and full-stack", Databases: "Software and full-stack", Desktop: "Software and full-stack", Mobile: "Software and full-stack",
  Cloud: "Infrastructure and DevOps", DevOps: "Infrastructure and DevOps", "Operating systems": "Infrastructure and DevOps", Networking: "Infrastructure and DevOps",
  Embedded: "Embedded and real-time", RTOS: "Embedded and real-time", Microcontrollers: "Embedded and real-time", Hardware: "Embedded and real-time", "Signal processing": "Embedded and real-time", Systems: "Embedded and real-time",
  "AI and ML": "Machine learning and data", Data: "Machine learning and data", Testing: "Testing and quality", "Engineering methods": "Engineering practice", Automation: "Engineering practice",
  Cybersecurity: "Security", "Mechanical design": "Other",
};
export const domainOf = (category: string) => DOMAIN[category] ?? "Other";

const CODE_SOURCES = new Set<SignalSource>(["language", "infra", "ci", "firmware", "test", "build", "source"]);
const LEVEL_RANK: Record<SignalLevel, number> = { declared: 0, present: 1, referenced: 2 };
const INV_RANK: Record<InvolvementLevel, number> = { none: 0, teammate: 1, contributor: 2, authored: 3 };
const PROF_RANK: Record<Proficiency, number> = { none: 0, unassessed: 0, exposure: 1, working: 2, demonstrated: 3 };
const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const full = (s: RepoScan) => `${s.repo.owner}/${s.repo.name}`;

/** Skills the master record already supports: verified accomplishment text, experience technologies, supported skills. */
export function recordSkills(evidence: Evidence): { has(id: string): boolean } {
  const ids = new Set<string>(); const texts: string[] = [];
  for (const x of evidence.experiences) {
    texts.push(...x.technologies);
    for (const a of x.accomplishments) if (!a.archived && a.verification === "verified") texts.push(a.text);
  }
  for (const t of texts) for (const id of conceptIds(t)) ids.add(id);
  for (const s of evidence.skills) if (["user_confirmed", "document_supported", "project_supported"].includes(s.verification)) { ids.add(s.skillId); for (const id of conceptIds(s.name)) ids.add(id); }
  const lower = texts.join("\n").toLowerCase();
  // tech:* names have no taxonomy entry: a whole-word match in the same texts.
  const techMatch = (name: string) => new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(lower);
  return { has: (id: string) => ids.has(id) || (isTech(id) && techMatch(id.slice(5))) };
}

/** Involvement for one skill in one repository, from area attribution and the repository's own-commit share. */
export function involvementIn(scan: RepoScan, signals: readonly Signal[]): { level: InvolvementLevel; lastOwn: string | null; attributed: boolean } {
  const inv = scan.involvement;
  if (inv.ownCommits === 0 && inv.ownPulls === 0 && inv.reviews === 0) return { level: "none", lastOwn: null, attributed: inv.historyComplete };
  let own = false; let others = false; let lastOwn: string | null = null; let attributed = false;
  for (const s of signals) {
    const area = areaOf(s); const a = area ? scan.attribution[area] : undefined;
    if (!a?.checked || (!a.own && !a.others)) continue; // no commit touched the area in the queried window: says nothing
    attributed = true; if (a.own) { own = true; lastOwn = maxIso(lastOwn, a.lastOwn); } else if (a.others) others = true;
  }
  if (own) return { level: "authored", lastOwn, attributed };
  // Owner wrote most of the sampled history: unattributed root-level signals (root language, root manifest) count as authored.
  const share = inv.sampledCommits ? inv.ownCommits / inv.sampledCommits : 0;
  if (!attributed && share >= 0.6) return { level: "authored", lastOwn: inv.lastOwn, attributed: false };
  if (others && attributed) return { level: "teammate", lastOwn: null, attributed };
  return { level: "contributor", lastOwn: inv.lastOwn, attributed };
}

export function buildInventory(scans: readonly RepoScan[], evidence: Evidence, opts: { links?: Record<string, { id: string; title: string }>; now: () => Date }): SkillInventory {
  const record = recordSkills(evidence);
  const bySkill = new Map<string, SkillRepoEvidence[]>();
  for (const scan of scans) {
    if (scan.status === "failed" || scan.status === "empty") continue;
    // Re-canonicalised here so mapping improvements apply to stored scans without re-reading GitHub.
    const signals = [...scan.pathSignals, ...scan.files.flatMap((f) => f.signals)].map((x) => ({ ...x, skill: dedupe(canonical(x.skill)) ?? "" })).filter((x) => x.skill && countsAsSkill(x));
    const grouped = new Map<string, Signal[]>();
    for (const s of signals) grouped.set(s.skill, [...(grouped.get(s.skill) ?? []), s]);
    for (const [skill, ss] of grouped) {
      const inv = involvementIn(scan, ss);
      const row: SkillRepoEvidence = {
        repo: full(scan), involvement: inv.level, codeLevel: ss.some((s) => CODE_SOURCES.has(s.source) && s.level !== "declared"),
        levels: [...new Set(ss.map((s) => s.level))], sources: [...new Set(ss.map((s) => s.source))], paths: [...new Set(ss.map((s) => s.path).filter((p): p is string => !!p))].slice(0, 5),
        lastOwn: inv.lastOwn, experience: opts.links?.[full(scan)] ?? null,
      };
      bySkill.set(skill, [...(bySkill.get(skill) ?? []), row]);
    }
  }
  const skills: InventorySkill[] = [];
  for (const [id, rows] of bySkill) {
    const supported = record.has(id);
    const involvement = rows.reduce<InvolvementLevel>((a, r) => (INV_RANK[r.involvement] > INV_RANK[a] ? r.involvement : a), "none");
    const authoredCode = rows.filter((r) => r.involvement === "authored" && r.codeLevel);
    const proficiency: Proficiency = authoredCode.length >= 2 || (authoredCode.length >= 1 && supported) ? "demonstrated"
      : authoredCode.length === 1 ? "working"
      : rows.some((r) => r.involvement === "authored" || r.involvement === "contributor") ? "exposure" : "none";
    const attributedAuthored = authoredCode.some((r) => r.paths.length > 0);
    const confidence: Confidence = involvement === "authored" && attributedAuthored ? "high"
      : involvement === "authored" || (involvement === "contributor" && rows.some((r) => r.codeLevel)) ? "medium" : "low";
    const eligibility: Eligibility = supported ? "eligible" : involvement === "none" ? "not_eligible" : "needs_confirmation";
    const lastUsed = rows.filter((r) => r.involvement === "authored" || r.involvement === "contributor").reduce<string | null>((a, r) => maxIso(a, r.lastOwn), null);
    const strongest = rows.flatMap((r) => r.levels).reduce<SignalLevel | null>((a, l) => (a === null || LEVEL_RANK[l] > LEVEL_RANK[a] ? l : a), null);
    const category = skillCategory(id);
    skills.push({ id, name: skillName(id), category, domain: domainOf(category), kind: kindOf(id), discovery: { repos: rows.length, strongest }, involvement, proficiency, confidence, eligibility, recordSupported: supported, lastUsed, evidence: rows.sort((a, b) => INV_RANK[b.involvement] - INV_RANK[a.involvement]) });
  }
  // Derived competencies: a broader skill demonstrated by code-level evidence of a narrower one (stm32 → microcontrollers,
  // terraform → infrastructure as code, jest → unit testing) when GitHub never names the broader skill itself.
  const derived = new Map<string, { from: Set<string>; rows: SkillRepoEvidence[] }>();
  for (const sk of skills) {
    if (sk.kind === "tooling") continue;
    const codeRows = sk.evidence.filter((r) => r.codeLevel && r.involvement !== "none");
    if (!codeRows.length) continue;
    for (const parent of impliedCompetencies(sk.id)) {
      if (bySkill.has(parent)) continue;
      const d = derived.get(parent) ?? { from: new Set<string>(), rows: [] };
      d.from.add(sk.id); d.rows.push(...codeRows);
      derived.set(parent, d);
    }
  }
  for (const [id, d] of derived) {
    const rows = [...new Map(d.rows.map((r) => [r.repo, r])).values()];
    const supported = record.has(id);
    const involvement = rows.reduce<InvolvementLevel>((a, r) => (INV_RANK[r.involvement] > INV_RANK[a] ? r.involvement : a), "none");
    const children = skills.filter((x) => d.from.has(x.id));
    const proficiency = children.reduce<Proficiency>((a, c) => (PROF_RANK[c.proficiency] > PROF_RANK[a] ? c.proficiency : a), "none");
    const category = skillCategory(id);
    skills.push({ id, name: skillName(id), category, domain: domainOf(category), kind: "competency", derivedFrom: [...d.from].sort(), discovery: { repos: rows.length, strongest: "present" }, involvement, proficiency,
      confidence: involvement === "authored" ? "medium" : "low", eligibility: supported ? "eligible" : involvement === "none" ? "not_eligible" : "needs_confirmation", recordSupported: supported,
      lastUsed: children.reduce<string | null>((a, c) => maxIso(a, c.lastUsed), null), evidence: rows });
  }
  // Record skills GitHub does not show stay in the inventory (unassessed from GitHub, still eligible).
  let recordOnly = 0;
  for (const s of evidence.skills) {
    if (!["user_confirmed", "document_supported", "project_supported"].includes(s.verification) || bySkill.has(s.skillId) || derived.has(s.skillId)) continue;
    recordOnly++;
    const category = skillCategory(s.skillId) === "Other technologies" ? s.category : skillCategory(s.skillId);
    skills.push({ id: s.skillId, name: s.name, category, domain: domainOf(category), kind: "competency", discovery: { repos: 0, strongest: null }, involvement: "none", proficiency: "unassessed", confidence: "low", eligibility: "eligible", recordSupported: true, lastUsed: null, evidence: [] });
  }
  skills.sort((a, b) => PROF_RANK[b.proficiency] - PROF_RANK[a.proficiency] || b.discovery.repos - a.discovery.repos || a.name.localeCompare(b.name));

  const proposals: ConfirmationProposal[] = skills
    // Only canonical competencies are proposed: raw dependencies and tooling stay in the internal inventory.
    .filter((s) => s.eligibility === "needs_confirmation" && s.kind === "competency")
    // A README mention alone is documentation, not use: it stays in the inventory but asks nothing.
    .filter((s) => s.evidence.some((r) => r.involvement !== "none" && r.sources.some((src) => src !== "docs")))
    .map((s) => {
      const relevant = s.evidence.filter((r) => r.involvement !== "none");
      const repos = relevant.map((r) => r.repo);
      const experiences = [...new Map(relevant.flatMap((r) => (r.experience ? [[r.experience.id, r.experience]] : [])) as [string, { id: string; title: string }][]).values()];
      const where = repos.slice(0, 3).join(", ") + (repos.length > 3 ? ` and ${repos.length - 3} more` : "");
      const basis = s.derivedFrom?.length ? ` (shown by ${s.derivedFrom.map(skillName).join(", ")})` : "";
      const question = s.involvement === "authored"
        ? `Your commits touch the ${s.name} work${basis} in ${where}. Add ${s.name} to your record${experiences.length ? ` under ${experiences.map((e) => e.title).join(" / ")}` : " (which project?)"}?`
        : s.involvement === "contributor"
          ? `You committed to ${where}, which uses ${s.name}, but GitHub can't tell whether you worked on that part. Did you?`
          : `In ${where}, the ${s.name} files were committed by teammates only. Did you work on ${s.name} there (pairing, review or another account), or should it stay off your record?`;
      return { key: `skill:${s.id}`, skill: s.id, name: s.name, domain: s.domain, involvement: s.involvement, proficiency: s.proficiency, confidence: s.confidence, repos, experiences, lastUsed: s.lastUsed, question };
    })
    .sort((a, b) => INV_RANK[b.involvement] - INV_RANK[a.involvement] || PROF_RANK[b.proficiency] - PROF_RANK[a.proficiency] || b.repos.length - a.repos.length);

  const byDomain: Record<string, number> = {};
  const competencies = skills.filter((s) => s.kind === "competency");
  for (const s of competencies) byDomain[s.domain] = (byDomain[s.domain] ?? 0) + 1;
  const deps = skills.filter((s) => s.kind === "dependency");
  return {
    version: INVENTORY_VERSION, generatedAt: opts.now().toISOString(),
    repos: {
      total: scans.length, scanned: scans.filter((s) => s.status === "complete" || s.status === "partial").length,
      withOwnCommits: scans.filter((s) => s.involvement.ownCommits > 0 || s.involvement.ownPulls > 0).length,
      viaPullRequests: scans.filter((s) => s.via === "pull_requests").length,
      partial: scans.filter((s) => s.status === "partial").length, empty: scans.filter((s) => s.status === "empty").length, failed: scans.filter((s) => s.status === "failed").length,
    },
    skills, proposals,
    summary: {
      skills: competencies.length, eligible: competencies.filter((s) => s.eligibility === "eligible").length,
      needsConfirmation: competencies.filter((s) => s.eligibility === "needs_confirmation").length, notEligible: competencies.filter((s) => s.eligibility === "not_eligible").length,
      recordOnly, derived: competencies.filter((s) => s.derivedFrom).length, byDomain,
      raw: { dependencies: deps.length, tooling: skills.filter((s) => s.kind === "tooling").length, dependenciesAuthored: deps.filter((s) => s.involvement === "authored").length },
    },
  };
}
