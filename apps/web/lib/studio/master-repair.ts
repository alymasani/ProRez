/**
 * Safe correction for records written by the old importer, which filed university-affiliated roles
 * (for example SOAR, "University of Calgary") under the Education entry. Pure planning only; the
 * script `scripts/m16j-fix-misfiled-roles.ts` applies a plan (dry-run by default).
 *
 * A move is planned only when ALL hold: the parsed entry sits under Experience or Projects in the master file;
 * the target experience does not already exist as a non-education record; and the bullets to move currently sit
 * under an education/certification record and match a parsed bullet of that entry (same similarity rule the importer uses).
 * Nothing is deleted, rewritten or re-verified: only the owning experience and position change.
 */
import { similarity, type EvidenceExperience, type ParsedEntry, type ParsedMaster } from "./master";

export interface RoleFixMove { accomplishmentId: string; text: string; fromExperienceId: string; fromTitle: string }
export interface RoleFixItem {
  entry: Pick<ParsedEntry, "section" | "title" | "organization" | "dates" | "location" | "technologies">;
  /** Existing non-education record to move into, or null to create one the way the fixed importer would. */
  targetExperienceId: string | null;
  moves: RoleFixMove[];
}
export interface RoleFixPlan { items: RoleFixItem[]; unchanged: string[] }

const isEdu = (k: string) => k === "education" || k === "certification";
const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function planMisfiledRoleFix(parsed: ParsedMaster, experiences: readonly EvidenceExperience[]): RoleFixPlan {
  const items: RoleFixItem[] = [];
  const unchanged: string[] = [];
  const eduRecords = experiences.filter((x) => isEdu(x.kind));
  for (const entry of parsed.entries) {
    if (entry.section === "education" || !entry.bullets.length) continue;
    const moves: RoleFixMove[] = [];
    const taken = new Set<string>();
    for (const b of entry.bullets) {
      for (const edu of eduRecords) {
        const hit = edu.accomplishments.find((a) => !a.archived && !taken.has(a.id) && similarity(a.text, b.text) >= 0.6);
        if (hit) { taken.add(hit.id); moves.push({ accomplishmentId: hit.id, text: hit.text, fromExperienceId: edu.id, fromTitle: edu.title }); break; }
      }
    }
    if (!moves.length) { unchanged.push(entry.title); continue; }
    const t = norm(entry.title), o = norm(entry.organization);
    const existing = experiences.find((x) => !isEdu(x.kind) && norm(x.title) === t && (!o || !x.organization || norm(x.organization).includes(o) || o.includes(norm(x.organization))));
    items.push({ entry: { section: entry.section, title: entry.title, organization: entry.organization, dates: entry.dates, location: entry.location, technologies: entry.technologies }, targetExperienceId: existing?.id ?? null, moves });
  }
  return { items, unchanged };
}

/** The source_ref the importer gives a created entry, so a re-import after the fix finds (not duplicates) the repaired record. */
export const importRef = (e: Pick<ParsedEntry, "title" | "organization">) => `master-import:${norm(`${e.title} ${e.organization}`).slice(0, 80)}`;
