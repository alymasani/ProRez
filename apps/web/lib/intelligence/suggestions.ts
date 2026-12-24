/**
 * Which review recommendations are worth the owner's time (owner decision, 2026-12-24): a suggestion is an edit that can be
 * applied now, is supported by the record, changes the page and keeps the owner's résumé format. Questions ("confirm…",
 * "verify…"), unsupported claims and edits the format rules would undo are not suggestions. Used when a review is written
 * and again when a stored one is shown, so older reviews follow the same rule.
 */
import type { ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import { applyTargetedPresentationRules, mostRecentFirst } from "../studio/presentation";
import { projectFormat } from "../studio/project-format";
import { toSkillRows } from "../studio/skill-rows";
import { applyOperations, describeOp } from "./operations";
import type { Recommendation } from "./review";

export function usefulSuggestions(recs: readonly Recommendation[], content: ResumeContent, evidence: Pick<Evidence, "experiences" | "awards"> | null): { kept: Recommendation[]; hidden: { title: string; reason: string }[] } {
  const kept: Recommendation[] = [], hidden: { title: string; reason: string }[] = [];
  const mixed = projectFormat(content) === "mixed";
  for (const r of recs) {
    const hide = (reason: string) => { hidden.push({ title: r.title, reason }); };
    // Unreadable file or page overflow: nothing to apply, but the owner must know.
    if (!r.operations.length && !r.engines.includes("hiring")) { kept.push(r); continue; }
    if (!r.operations.length || r.confirmations.length || r.class === "needs_clarification") { hide("asks a question instead of changing the résumé"); continue; }
    if (!r.autoApplicable) { hide("not supported by the record"); continue; }
    const operations = r.operations.map((o) => (o.op === "update_skills" ? { ...o, skills: toSkillRows(o.skills) } : o));
    // The section order and the experience order are the owner's, also in a version saved before the current format.
    if (operations.some((o) => o.op === "reorder_sections")) { hide("the owner's section order is fixed"); continue; }
    let n = 0;
    const applied = applyOperations(content, operations, { idFactory: () => `preview-${n++}` });
    if (!applied.ok) { hide("no longer fits this version"); continue; }
    const order = (c: ResumeContent) => c.entries.map((e) => e.experienceId).join();
    if (operations.some((o) => o.op === "reorder_entries" && o.section === "experience") && order(applied.content) !== order({ ...applied.content, entries: mostRecentFirst(applied.content.entries) })) { hide("experience is listed most recent first"); continue; }
    // Two to four bullets per job: no edit may push an entry past four (or further past it).
    const before = new Map(content.entries.map((e) => [e.experienceId, e.bullets.length]));
    if (applied.content.entries.some((e) => e.bullets.length > Math.max(4, before.get(e.experienceId) ?? 0))) { hide("would put more than four bullets on one entry"); continue; }
    if (!mixed && projectFormat(applied.content) === "mixed") { hide("would mix one-bullet and multi-bullet projects"); continue; }
    if (JSON.stringify(applyTargetedPresentationRules(content, applied.content, evidence)) === JSON.stringify(content)) { hide("the résumé format rules would undo it"); continue; }
    kept.push({ ...r, operations, preview: operations.map((o) => describeOp(o, content)) });
  }
  const ids = new Set(kept.map((r) => r.id));
  return { kept: kept.map((r) => ({ ...r, conflictsWith: r.conflictsWith.filter((x) => ids.has(x)), dependsOn: (r.dependsOn ?? []).filter((x) => ids.has(x)) })), hidden };
}
