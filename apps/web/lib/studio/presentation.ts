/**
 * Deterministic résumé presentation normalization (0 AI calls, 0 content-selection changes).
 *
 * Enforces owner-confirmed Jake's presentation rules while keeping Master Profile evidence untouched
 * (e.g. co-op enrollment remains in `experiences` for application eligibility checks):
 * 1. Canonical section order: (summary?) -> education -> experience -> projects -> skills -> (awards?).
 * 2. Education honours: always preserve "Dean's List" on the degree line (`Degree | Dean's List`).
 * 3. Remove the standalone co-op program / Schulich School of Engineering bullet from the rendered résumé.
 * 4. Move certifications (e.g. AWS Certified Cloud Practitioner) from Education into `Technical Skills -> Certifications`.
 * 5. Never alter adaptive Experience vs Projects placement (e.g. capstone/project entries placed in Experience stay there).
 */
import type { ResumeContent, ResumeSection } from "./content";
import type { Evidence } from "./master";

const CANONICAL_ORDER: readonly ResumeSection[] = [
  "summary",
  "education",
  "experience",
  "projects",
  "skills",
  "awards",
];

const DEANS_LIST_RE = /\bdean['’]s\s+list\b/i;
const COOP_SCHULICH_RE = /\bco-?op\s+program\b|\bschulich\s+school\s+of\s+engineering\b/i;
const CERT_TITLE_RE = /\b(certified|certification|certificate|aws\s+certified)\b/i;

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

  next.entries = keptEntries;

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

  // Canonical section order: (summary?) -> education -> experience -> projects -> skills -> (awards?)
  const populated = new Set<ResumeSection>();
  if (next.summary.text.trim()) populated.add("summary");
  if (next.entries.some((e) => e.section === "education")) populated.add("education");
  if (next.entries.some((e) => e.section === "experience")) populated.add("experience");
  if (next.entries.some((e) => e.section === "projects")) populated.add("projects");
  if (next.skills.some((g) => g.items.length > 0)) populated.add("skills");
  if (next.awards.length > 0) populated.add("awards");

  next.sectionOrder = CANONICAL_ORDER.filter((s) => populated.has(s));
  return next;
}
