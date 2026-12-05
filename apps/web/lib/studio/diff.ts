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

export type DiffKind = "added" | "rewritten" | "updated" | "removed" | "merged" | "split" | "reordered";

export interface ResumeDiffItem {
  section: EditorSectionId;
  kind: DiffKind;
  label: string;
  detail: string;
}

export interface ResumeVersionDiff {
  summaryChanged: boolean;
  addedSkills: string[];
  removedSkills: string[];
  skillsChanged: boolean;
  addedEntryIds: string[];
  removedEntryIds: string[];
  addedBulletIds: string[];
  /** Rewritten / merged / split bullets (matched by stable ID, evidence provenance, or strong text similarity). */
  updatedBulletIds: string[];
  mergedBulletIds: string[];
  splitBulletIds: string[];
  reorderedBulletIds: string[];
  removedBulletCount: number;
  changedSections: EditorSectionId[];
  items: ResumeDiffItem[];
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const clip = (s: string, max = 120) => {
  const clean = s.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
const accSources = (sourceIds: readonly string[]) => sourceIds.filter((id) => !id.startsWith("exp:"));
const tokens = (s: string) =>
  new Set(
    norm(s)
      .replace(/[^a-z0-9.%+-]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3),
  );
const numericTokens = (s: string) => new Set((norm(s).match(/\d+(?:[.,]\d+)?%?/g) ?? []).filter(Boolean));
const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
};

/** Indices in `seq` that are NOT part of a longest increasing subsequence (i.e. moved out of relative order). */
function outOfOrderPositions(seq: readonly number[]): Set<number> {
  if (seq.length <= 1) return new Set();
  const dp = new Array<number>(seq.length).fill(1);
  const parent = new Array<number>(seq.length).fill(-1);
  let bestLen = 1;
  let bestEnd = 0;
  for (let i = 0; i < seq.length; i++) {
    for (let j = 0; j < i; j++) {
      if (seq[j] < seq[i] && dp[j] + 1 > dp[i]) {
        dp[i] = dp[j] + 1;
        parent[i] = j;
      }
    }
    if (dp[i] > bestLen) {
      bestLen = dp[i];
      bestEnd = i;
    }
  }
  const inLis = new Set<number>();
  for (let k = bestEnd; k !== -1; k = parent[k]) inLis.add(k);
  const moved = new Set<number>();
  for (let i = 0; i < seq.length; i++) if (!inLis.has(i)) moved.add(i);
  return moved;
}

/**
 * Computes provenance-aware content differences between two immutable résumé versions (M14A A3).
 *
 * Distinguishes genuinely added accomplishments from rewritten, merged, split, reordered,
 * removed, and unchanged bullets using stable bullet IDs, accomplishment evidence provenance
 * (`sourceIds`), and lexical similarity fallback — never inferring "Added" solely from a fresh ID.
 */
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
      kind: !prevSummary ? "added" : !currSummary ? "removed" : "rewritten",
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
      items.push({ section: "skills", kind: "added", label: "Technical skills", detail: `Added ${addedSkills.join(", ")}` });
    }
    if (removedSkills.length) {
      items.push({ section: "skills", kind: "removed", label: "Technical skills", detail: `Removed ${removedSkills.join(", ")}` });
    }
    if (!addedSkills.length && !removedSkills.length) {
      items.push({ section: "skills", kind: "reordered", label: "Technical skills", detail: "Skill groups reordered or renamed" });
    }
  }

  // 3. Entries & bullets
  const prevEntries = new Map(prev.entries.map((e) => [e.experienceId, e]));
  const currEntries = new Map(curr.entries.map((e) => [e.experienceId, e]));
  const addedEntryIds: string[] = [];
  const removedEntryIds: string[] = [];
  const addedBulletIds: string[] = [];
  const updatedBulletIds: string[] = [];
  const mergedBulletIds: string[] = [];
  const splitBulletIds: string[] = [];
  const reorderedBulletIds: string[] = [];
  let removedBulletCount = 0;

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
        detail: `Included experience with ${entry.bullets.length} bullet${entry.bullets.length === 1 ? "" : "s"}`,
      });
      continue;
    }

    const prevBullets = prevEntry.bullets;
    const currBullets = entry.bullets;
    const matchedPrevIdx = new Set<number>();
    const currStatus = new Array<"unchanged" | "rewritten" | "merged" | "split" | "added" | null>(currBullets.length).fill(null);
    const currPrimaryPrevIdx = new Array<number>(currBullets.length).fill(-1);

    // Pass 1: exact ID match (1:1)
    const prevIndexById = new Map(prevBullets.map((b, i) => [b.id, i]));
    for (let ci = 0; ci < currBullets.length; ci++) {
      const pi = prevIndexById.get(currBullets[ci].id);
      if (pi === undefined || matchedPrevIdx.has(pi)) continue;
      matchedPrevIdx.add(pi);
      currPrimaryPrevIdx[ci] = pi;
      currStatus[ci] = norm(prevBullets[pi].text) === norm(currBullets[ci].text) ? "unchanged" : "rewritten";
    }

    // Pass 2: exact normalized text match for bullets whose ID changed
    for (let ci = 0; ci < currBullets.length; ci++) {
      if (currStatus[ci]) continue;
      const cn = norm(currBullets[ci].text);
      const pi = prevBullets.findIndex((pb, idx) => !matchedPrevIdx.has(idx) && norm(pb.text) === cn);
      if (pi >= 0) {
        matchedPrevIdx.add(pi);
        currPrimaryPrevIdx[ci] = pi;
        currStatus[ci] = "unchanged";
      }
    }

    // Pass 3: accomplishment provenance (`sourceIds`) — detects merges (N prev → 1 curr), splits (1 prev → N curr), and rewrites (1 → 1)
    const unmatchedCurrIndices = currBullets.map((_, i) => i).filter((i) => !currStatus[i]);
    const unmatchedPrevIndices = prevBullets.map((_, i) => i).filter((i) => !matchedPrevIdx.has(i));

    const prevAccSets = new Map<number, Set<string>>(unmatchedPrevIndices.map((pi) => [pi, new Set(accSources(prevBullets[pi].sourceIds))]));
    const currAccSets = new Map<number, Set<string>>(unmatchedCurrIndices.map((ci) => [ci, new Set(accSources(currBullets[ci].sourceIds))]));

    // Build bipartite provenance links between unmatched curr and unmatched prev bullets
    const currToPrevs = new Map<number, number[]>();
    const prevToCurrs = new Map<number, number[]>();
    for (const ci of unmatchedCurrIndices) {
      const cSet = currAccSets.get(ci)!;
      if (!cSet.size) continue;
      const hits: number[] = [];
      for (const pi of unmatchedPrevIndices) {
        const pSet = prevAccSets.get(pi)!;
        if (!pSet.size) continue;
        let overlap = false;
        for (const s of cSet) if (pSet.has(s)) { overlap = true; break; }
        if (overlap) {
          hits.push(pi);
          const list = prevToCurrs.get(pi) ?? [];
          list.push(ci);
          prevToCurrs.set(pi, list);
        }
      }
      if (hits.length) currToPrevs.set(ci, hits);
    }

    // 3a. Merged bullets (1 curr bullet combines accomplishment sources from >= 2 unmatched prev bullets)
    for (const [ci, pis] of currToPrevs) {
      const available = pis.filter((pi) => !matchedPrevIdx.has(pi));
      if (available.length >= 2) {
        for (const pi of available) matchedPrevIdx.add(pi);
        currPrimaryPrevIdx[ci] = available[0];
        currStatus[ci] = "merged";
      }
    }

    // 3b. Split bullets (1 unmatched prev bullet's accomplishment source is split across >= 2 unmatched curr bullets)
    for (const [pi, cis] of prevToCurrs) {
      if (matchedPrevIdx.has(pi)) continue;
      const available = cis.filter((ci) => !currStatus[ci]);
      if (available.length >= 2) {
        matchedPrevIdx.add(pi);
        for (const ci of available) {
          currPrimaryPrevIdx[ci] = pi;
          currStatus[ci] = "split";
        }
      }
    }

    // 3c. 1-to-1 provenance rewrites (highest provenance Jaccard first)
    const provPairs: { ci: number; pi: number; score: number }[] = [];
    for (const [ci, pis] of currToPrevs) {
      if (currStatus[ci]) continue;
      const cSet = currAccSets.get(ci)!;
      for (const pi of pis) {
        if (matchedPrevIdx.has(pi)) continue;
        const pSet = prevAccSets.get(pi)!;
        provPairs.push({ ci, pi, score: jaccard(cSet, pSet) });
      }
    }
    provPairs.sort((a, b) => b.score - a.score);
    for (const pair of provPairs) {
      if (currStatus[pair.ci] || matchedPrevIdx.has(pair.pi)) continue;
      matchedPrevIdx.add(pair.pi);
      currPrimaryPrevIdx[pair.ci] = pair.pi;
      currStatus[pair.ci] = "rewritten";
    }

    // Pass 4: lexical similarity fallback for remaining unmatched bullets (manual rewrites or missing sourceIds)
    const lexPairs: { ci: number; pi: number; score: number }[] = [];
    for (let ci = 0; ci < currBullets.length; ci++) {
      if (currStatus[ci]) continue;
      const cTok = tokens(currBullets[ci].text);
      const cNum = numericTokens(currBullets[ci].text);
      for (let pi = 0; pi < prevBullets.length; pi++) {
        if (matchedPrevIdx.has(pi)) continue;
        const pTok = tokens(prevBullets[pi].text);
        const sim = jaccard(cTok, pTok);
        const pNum = numericTokens(prevBullets[pi].text);
        let sharedNum = false;
        for (const n of cNum) if (pNum.has(n)) { sharedNum = true; break; }
        if (sim >= 0.45 || (sharedNum && sim >= 0.28)) {
          lexPairs.push({ ci, pi, score: sim + (sharedNum ? 0.1 : 0) });
        }
      }
    }
    lexPairs.sort((a, b) => b.score - a.score);
    for (const pair of lexPairs) {
      if (currStatus[pair.ci] || matchedPrevIdx.has(pair.pi)) continue;
      matchedPrevIdx.add(pair.pi);
      currPrimaryPrevIdx[pair.ci] = pair.pi;
      currStatus[pair.ci] = "rewritten";
    }

    // Pass 5: detect relative reordering among 1-to-1 matched bullets
    const matchedOrder: { ci: number; pi: number }[] = [];
    for (let ci = 0; ci < currBullets.length; ci++) {
      if (currPrimaryPrevIdx[ci] >= 0 && (currStatus[ci] === "unchanged" || currStatus[ci] === "rewritten")) {
        matchedOrder.push({ ci, pi: currPrimaryPrevIdx[ci] });
      }
    }
    const movedPos = outOfOrderPositions(matchedOrder.map((m) => m.pi));
    const reorderedCi = new Set<number>();
    for (const pos of movedPos) reorderedCi.add(matchedOrder[pos].ci);

    // Emit structured diff records per bullet
    let reorderedUnchanged = 0;
    for (let ci = 0; ci < currBullets.length; ci++) {
      const b = currBullets[ci];
      const status = currStatus[ci] ?? "added";
      if (reorderedCi.has(ci)) reorderedBulletIds.push(b.id);
      if (status === "unchanged") {
        if (reorderedCi.has(ci)) reorderedUnchanged++;
        continue;
      }
      pushSection(entry.section);
      if (status === "added") {
        addedBulletIds.push(b.id);
        items.push({ section: entry.section, kind: "added", label: entry.title, detail: clip(b.text) });
      } else if (status === "merged") {
        mergedBulletIds.push(b.id);
        updatedBulletIds.push(b.id);
        items.push({ section: entry.section, kind: "merged", label: entry.title, detail: clip(b.text) });
      } else if (status === "split") {
        splitBulletIds.push(b.id);
        updatedBulletIds.push(b.id);
        items.push({ section: entry.section, kind: "split", label: entry.title, detail: clip(b.text) });
      } else {
        updatedBulletIds.push(b.id);
        items.push({ section: entry.section, kind: "rewritten", label: entry.title, detail: clip(b.text) });
      }
    }

    if (reorderedUnchanged > 0) {
      pushSection(entry.section);
      items.push({
        section: entry.section,
        kind: "reordered",
        label: entry.title,
        detail: `${reorderedUnchanged} unchanged bullet${reorderedUnchanged === 1 ? "" : "s"} reordered`,
      });
    }

    // Emit removed bullets for this entry
    for (let pi = 0; pi < prevBullets.length; pi++) {
      if (matchedPrevIdx.has(pi)) continue;
      removedBulletCount++;
      pushSection(entry.section);
      items.push({
        section: entry.section,
        kind: "removed",
        label: entry.title,
        detail: clip(prevBullets[pi].text),
      });
    }
  }

  for (const prevEntry of prev.entries) {
    if (!currEntries.has(prevEntry.experienceId)) {
      removedEntryIds.push(prevEntry.experienceId);
      removedBulletCount += prevEntry.bullets.length;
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
    removedEntryIds,
    addedBulletIds,
    updatedBulletIds,
    mergedBulletIds,
    splitBulletIds,
    reorderedBulletIds,
    removedBulletCount,
    changedSections,
    items,
  };
}
