/**
 * Deterministic résumé presentation normalization (0 AI calls, 0 content-selection changes).
 *
 * Enforces owner-confirmed Jake's presentation rules while keeping Master Profile evidence untouched
 * (e.g. co-op enrollment remains in `experiences` for application eligibility checks):
 * 1. Canonical section order: (summary?) -> education -> experience -> projects -> skills.
 * 2. Education honours: always preserve "Dean's List" on the degree line (`Degree | Dean's List`).
 * 3. Remove the standalone co-op program / Schulich School of Engineering bullet from the rendered résumé.
 * 4. Move certifications (e.g. AWS Certified Cloud Practitioner) from Education into `Technical Skills -> Certifications`.
 * 5. Never alter adaptive Experience vs Projects placement (e.g. capstone/project entries placed in Experience stay there).
 * 6. Technical Skills rows are always Languages, Frameworks, Developer Tools, Libraries (longest first, then Certifications): skill-rows.ts.
 * 7. Experience is reverse-chronological: current roles first, then by end date, then by start date.
 * 8. No Awards section (owner format, 2026-12-24): Dean's List is on the degree line, a hackathon placing in its project title.
 */
import type { ResumeContent, ResumeSection } from "./content";
import type { Evidence } from "./master";
import { unifyProjectFormat } from "./project-format";
import { toSkillRows } from "./skill-rows";

const CANONICAL_ORDER: readonly ResumeSection[] = [
  "summary",
  "education",
  "experience",
  "projects",
  "skills",
];

const DEANS_LIST_RE = /\bdean['’]s\s+list\b/i;
const COOP_SCHULICH_RE = /\bco-?op\s+program\b|\bschulich\s+school\s+of\s+engineering\b/i;
const CERT_TITLE_RE = /\b(certified|certification|certificate|aws\s+certified)\b/i;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Sortable [end, start] of a printed date range such as "May 2025 – Aug. 2026"; undated entries sort last. */
function printedRange(dates: string): [number, number] {
  const at = (s: string) => {
    if (/present|current/i.test(s)) return Infinity;
    const year = /\b(?:19|20)\d{2}\b/.exec(s)?.[0];
    return year ? Number(year) * 12 + Math.max(0, MONTHS.findIndex((m) => new RegExp(`\\b${m}`, "i").test(s))) : -1;
  };
  const [from, to = from] = dates.split(/\s*[–—]\s*|\s+-\s+/);
  return [at(to), at(from)];
}

/** Experience entries most recent first; every other section keeps its order and position. */
export function mostRecentFirst(entries: ResumeContent["entries"]): ResumeContent["entries"] {
  const compare = (a: number, b: number) => (a === b ? 0 : b - a);
  const sorted = entries.filter((e) => e.section === "experience").map((e) => ({ e, r: printedRange(e.dates) }))
    .sort((a, b) => compare(a.r[0], b.r[0]) || compare(a.r[1], b.r[1])).map((x) => x.e);
  let i = 0;
  return entries.map((e) => (e.section === "experience" ? sorted[i++] : e));
}

export function applyResumePresentationRules(
  content: ResumeContent,
  evidence?: Pick<Evidence, "experiences" | "awards"> | null,
): ResumeContent {
  const next: ResumeContent = structuredClone(content);
  const expById = new Map((evidence?.experiences ?? []).map((e) => [e.id, e]));

  const certNames: string[] = [];
  const keptEntries: ResumeContent["entries"] = [];

  for (const entry of next.entries) {
    if (entry.section === "education") {
      const masterExp = entry.experienceId ? expById.get(entry.experienceId) : undefined;
      const isCertification =
        masterExp?.kind === "certification" ||
        (entry.bullets.length === 0 && !entry.location.trim() && CERT_TITLE_RE.test(entry.title));

      if (isCertification) {
        const label = entry.title.trim();
        if (label && !certNames.some((c) => c.toLowerCase() === label.toLowerCase())) {
          certNames.push(label);
        }
        continue;
      }

      // Always preserve verified Dean's List on the degree line (`Degree | Dean's List`) when present in entry or master education.
      const hasDeansListInEntry =
        DEANS_LIST_RE.test(entry.title) || entry.bullets.some((b) => DEANS_LIST_RE.test(b.text));
      const hasDeansListInMaster =
        Boolean(masterExp && (
          DEANS_LIST_RE.test(masterExp.title) ||
          masterExp.accomplishments.some((a) => !a.archived && a.verification !== "unverified" && DEANS_LIST_RE.test(a.text))
        )) ||
        Boolean(evidence?.awards?.some((a) => a.verification !== "unverified" && DEANS_LIST_RE.test(a.text)));

      if ((hasDeansListInEntry || hasDeansListInMaster) && !DEANS_LIST_RE.test(entry.title)) {
        entry.title = `${entry.title.trim()} | Dean's List`;
      }

      // Remove co-op program / Schulich bullet and redundant metadata-only Dean's List bullets from the résumé
      // (co-op enrollment remains intact in Master Profile `experiences` for application eligibility).
      entry.bullets = entry.bullets.filter((b) => {
        const t = b.text.trim();
        if (COOP_SCHULICH_RE.test(t)) return false;
        if (DEANS_LIST_RE.test(t) && (/^dean['’]s\s+list$/i.test(t) || /\bexpected\b.*\|.*dean['’]s\s+list/i.test(t))) {
          return false;
        }
        return true;
      });
    }

    // Preserve adaptive experience vs projects placement untouched.
    keptEntries.push(entry);
  }

  next.entries = mostRecentFirst(keptEntries);

  // Move extracted certifications under Technical Skills -> Certifications (deduplicated).
  if (certNames.length > 0) {
    const existingGroup = next.skills.find((g) => g.group.trim().toLowerCase() === "certifications");
    if (existingGroup) {
      for (const cert of certNames) {
        if (!existingGroup.items.some((i) => i.trim().toLowerCase() === cert.toLowerCase())) {
          existingGroup.items.push(cert);
        }
      }
    } else {
      next.skills.push({ group: "Certifications", items: certNames });
    }
  }

  next.skills = toSkillRows(next.skills);
  next.awards = [];

  // Canonical section order: (summary?) -> education -> experience -> projects -> skills
  const populated = new Set<ResumeSection>();
  if (next.summary.text.trim()) populated.add("summary");
  if (next.entries.some((e) => e.section === "education")) populated.add("education");
  if (next.entries.some((e) => e.section === "experience")) populated.add("experience");
  if (next.entries.some((e) => e.section === "projects")) populated.add("projects");
  if (next.skills.some((g) => g.items.length > 0)) populated.add("skills");

  next.sectionOrder = CANONICAL_ORDER.filter((s) => populated.has(s));
  return next;
}

/**
 * Formatting for a TARGETED edit (an accepted recommendation, proposal or corrective pass). A document already in the
 * owner's format stays in it. An older document keeps its own format: the edit changes what the owner accepted and nothing
 * else (no removed Awards, moved certifications, regrouped skills or reordered entries). Only a new generation migrates.
 * One rule has no exception: an AI edit never leaves one-bullet and multi-bullet projects mixed (project-format.ts).
 */
export function applyTargetedPresentationRules(base: ResumeContent, edited: ResumeContent, evidence?: Pick<Evidence, "experiences" | "awards"> | null): ResumeContent {
  const conforms = JSON.stringify(applyResumePresentationRules(base, evidence)) === JSON.stringify(base);
  return unifyProjectFormat(conforms ? applyResumePresentationRules(edited, evidence) : edited, { base, evidence });
}

/**
 * Restoring copies an older version as it was, except that an AI-written Summary never returns once the version in use has
 * none (owner rule: no Summary). One the owner typed, or one still on the page, is kept.
 */
export function restoredContent(old: ResumeContent, current: ResumeContent | null): ResumeContent {
  if (!old.summary.text.trim() || old.summary.origin === "manual" || !current || current.summary.text.trim()) return old;
  return { ...old, summary: { ...old.summary, text: "", sourceIds: [] }, sectionOrder: old.sectionOrder?.filter((s) => s !== "summary") };
}

/** The owner's résumé format has no summary section; only an owner request for this résumé that asks for one allows it. */
export function summaryRequested(instruction: string | null | undefined): boolean {
  const t = instruction ?? "";
  return /\bsummary\b/i.test(t) && !/\b(?:no|not|don'?t|without|remove|omit|skip|drop|delete|avoid)\b[^.\n]{0,40}\bsummary\b/i.test(t);
}
