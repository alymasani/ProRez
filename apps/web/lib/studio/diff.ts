import type { ResumeContent } from "./content";

export type EditorSectionId =
  | "approve"
  | "contact"
  | "summary"
  | "experience"
  | "projects"
  | "education"
  | "skills"
  | "awards"
  | "formatting"
  | "history"
  | "export";

export interface ResumeDiffItem {
  section: EditorSectionId;
  kind: "added" | "updated" | "removed";
  label: string;
  detail: string;
}

export interface ResumeVersionDiff {
  summaryChanged: boolean;
  addedSkills: string[];
  removedSkills: string[];
  skillsChanged: boolean;
  addedEntryIds: string[];
  addedBulletIds: string[];
  updatedBulletIds: string[];
  changedSections: EditorSectionId[];
  items: ResumeDiffItem[];
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const clip = (s: string, max = 120) => {
  const clean = s.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/** Computes content differences between two immutable résumé versions for editor highlighting. */
export function diffResumeVersions(prev: ResumeContent, curr: ResumeContent): ResumeVersionDiff {
  const changedSections: EditorSectionId[] = [];
  const items: ResumeDiffItem[] = [];
  const pushSection = (sec: EditorSectionId) => {
    if (!changedSections.includes(sec)) changedSections.push(sec);
  };

  // 1. Summary
  const prevSummary = prev.summary.text.trim();
  const currSummary = curr.summary.text.trim();
  const summaryChanged = prevSummary !== currSummary;
  if (summaryChanged) {
    pushSection("summary");
    items.push({
      section: "summary",
      kind: !prevSummary ? "added" : !currSummary ? "removed" : "updated",
      label: "Professional summary",
      detail: currSummary ? clip(currSummary) : "Summary cleared",
    });
  }

  // 2. Skills
  const prevSkillMap = new Map<string, string>();
  for (const g of prev.skills) {
    for (const item of g.items) {
      const k = norm(item);
      if (k && !prevSkillMap.has(k)) prevSkillMap.set(k, item.trim());
    }
  }
  const currSkillMap = new Map<string, string>();
  for (const g of curr.skills) {
    for (const item of g.items) {
      const k = norm(item);
      if (k && !currSkillMap.has(k)) currSkillMap.set(k, item.trim());
    }
  }
  const addedSkills: string[] = [];
  for (const [k, label] of currSkillMap) {
    if (!prevSkillMap.has(k)) addedSkills.push(label);
  }
  const removedSkills: string[] = [];
  for (const [k, label] of prevSkillMap) {
    if (!currSkillMap.has(k)) removedSkills.push(label);
  }
  const fmtSkills = (skills: ResumeContent["skills"]) =>
    skills.map((g) => `${g.group.trim()}: ${g.items.map((i) => i.trim()).join(", ")}`).join("\n");
  const skillsChanged = addedSkills.length > 0 || removedSkills.length > 0 || fmtSkills(prev.skills) !== fmtSkills(curr.skills);
  if (skillsChanged) {
    pushSection("skills");
    if (addedSkills.length) {
      items.push({
        section: "skills",
        kind: "added",
        label: "Technical skills",
        detail: `Added ${addedSkills.join(", ")}`,
      });
    }
    if (removedSkills.length) {
      items.push({
        section: "skills",
        kind: "removed",
        label: "Technical skills",
        detail: `Removed ${removedSkills.join(", ")}`,
      });
    }
    if (!addedSkills.length && !removedSkills.length) {
      items.push({
        section: "skills",
        kind: "updated",
        label: "Technical skills",
        detail: "Skill groups reordered or renamed",
      });
    }
  }

  // 3. Entries & bullets
  const prevEntries = new Map(prev.entries.map((e) => [e.experienceId, e]));
  const currEntries = new Map(curr.entries.map((e) => [e.experienceId, e]));
  const addedEntryIds: string[] = [];
  const addedBulletIds: string[] = [];
  const updatedBulletIds: string[] = [];

  for (const entry of curr.entries) {
    const prevEntry = prevEntries.get(entry.experienceId);
    if (!prevEntry) {
      addedEntryIds.push(entry.experienceId);
      for (const b of entry.bullets) addedBulletIds.push(b.id);
      pushSection(entry.section);
      items.push({
        section: entry.section,
        kind: "added",
        label: entry.title,
        detail: `${entry.bullets.length} bullet${entry.bullets.length === 1 ? "" : "s"} included`,
      });
      continue;
    }

    const prevById = new Map(prevEntry.bullets.map((b) => [b.id, b]));
    const prevNormTexts = new Set(prevEntry.bullets.map((b) => norm(b.text)));

    for (const b of entry.bullets) {
      const old = prevById.get(b.id);
      if (old) {
        if (norm(old.text) !== norm(b.text)) {
          updatedBulletIds.push(b.id);
          pushSection(entry.section);
          items.push({
            section: entry.section,
            kind: "updated",
            label: entry.title,
            detail: clip(b.text),
          });
        }
      } else if (!prevNormTexts.has(norm(b.text))) {
        addedBulletIds.push(b.id);
        pushSection(entry.section);
        items.push({
          section: entry.section,
          kind: "added",
          label: entry.title,
          detail: clip(b.text),
        });
      }
    }
  }

  for (const prevEntry of prev.entries) {
    if (!currEntries.has(prevEntry.experienceId)) {
      pushSection(prevEntry.section);
      items.push({
        section: prevEntry.section,
        kind: "removed",
        label: prevEntry.title,
        detail: "Removed from this résumé version",
      });
    }
  }

  // 4. Awards
  const prevAwards = new Set(prev.awards.map(norm));
  const currAwards = new Set(curr.awards.map(norm));
  const awardsChanged = prevAwards.size !== currAwards.size || [...currAwards].some((a) => !prevAwards.has(a));
  if (awardsChanged) {
    pushSection("awards");
    items.push({
      section: "awards",
      kind: "updated",
      label: "Certifications & awards",
      detail: `${curr.awards.length} item${curr.awards.length === 1 ? "" : "s"} included`,
    });
  }

  return {
    summaryChanged,
    addedSkills,
    removedSkills,
    skillsChanged,
    addedEntryIds,
    addedBulletIds,
    updatedBulletIds,
    changedSections,
    items,
  };
}
