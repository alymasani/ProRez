/**
 * Hiring Manager Review processing and the Unified Resume Improvement Engine
 * (Resume Intelligence 2.0, M4 + M7). The model assesses anchored levels and
 * proposes operations; everything numeric and everything that touches the
 * document is decided here, deterministically:
 *  - category scores and the weighted Hiring Manager Review score;
 *  - mapping locators/aliases to stable ids (unknown ones are dropped and reported);
 *  - fact-guarding every proposed edit, page-space impact, conflicts;
 *  - merging deterministic ATS / length findings into one consolidated list.
 */
import type { DomMeasurement } from "../studio/pdf";
import { describeFormat, toFormat, type FormatSettings, type Layout } from "../studio/format";
import { createHash } from "node:crypto";
import type { ResumeContent, ResumeSection } from "../studio/content";
import { resumeSections } from "../studio/content";
import { blocking, guardResume } from "../studio/facts";
import { bulletLineCapacity, estimateHeight, estimatePages, fitResumeToPages, pageBudget } from "../studio/fit";
import type { PdfLayout } from "../studio/pdf-layout";
import { entryFromExperience, type Evidence } from "../studio/master";
import type { Aliases } from "../studio/proposals";
import type { TemplateId } from "../studio/render";
import { applySafeMasterSkillFix } from "../studio/service";
import type { AtsCompatibilityReport } from "./ats-engine";
import { fillStatus, HIRING_CATEGORIES, HIRING_RUBRIC, levelScore, pageFillFromEnv, type FillStatus, type HiringCategory, type PageFillConfig } from "./config";
import { applyOperations, describeOp, findConflicts, type ResumeOp } from "./operations";
import type { Locators, ModelOp, ReviewOutput } from "./prompts";

// ---------------------------------------------------------------------------
// Layout metrics (deterministic; measured pages when a rendered file exists)
// ---------------------------------------------------------------------------

export interface LayoutMetrics {
  pages: number; pagesBasis: "measured" | "estimated"; pageTarget: number;
  /** Share of the last page's usable height that holds content (0–1). */
  fillOfLastPage: number;
  /** "measured" only when it comes from text positions in the rendered PDF, never because the page count was measured. */
  fillBasis: "measured" | "estimated";
  /** Fill relative to the page target and its status against the configured range (config.ts PageFillConfig). */
  targetFill: number; fillStatus: FillStatus; fillRange: { min: number; max: number };
  /** Measured only: lines that would still fit on the last page, whitespace above the bottom margin, per-page utilization, layout defects. */
  freeLines: number | null; bottomWhitespacePt: number | null; perPage: number[] | null;
  orphanedHeadings: string[]; clippedItems: number | null; overlappingItems: number | null; spillLines: number | null;
  bullets: number; longBullets: number; avgBulletChars: number; entries: number; skillsItems: number; template: TemplateId;
  /** Format the layout was measured with (M13D): estimates and fixes use the same settings. */
  format: FormatSettings;
  /** Bullets wrapping to 3+ lines: measured in Chromium when available (M13C), else estimated. */
  wrappedBullets: number; wrappedBasis: "measured" | "estimated";
  /** Multi-line bullets whose last line is under a quarter full (measured only; null when not measured). */
  shortLastLines: number | null;
}

export function layoutMetrics(content: ResumeContent, template: Layout, measuredPages: number | null, pdf: PdfLayout | null = null, fillCfg: Pick<PageFillConfig, "min" | "max"> = pageFillFromEnv(), dom: DomMeasurement | null = null): LayoutMetrics {
  const bullets = content.entries.flatMap((e) => e.bullets);
  const h = estimateHeight(content, template);
  const pages = pdf ? pdf.pages.length : measuredPages ?? estimatePages(content, template);
  const perPage = pageBudget(1, template);
  const estFill = Math.min(1, Math.max(0, (h - perPage * (pages - 1)) / perPage));
  const fill = pdf ? Math.min(1.05, pdf.lastPageUtilization) : estFill;
  const status = fillStatus(pages, fill, content.pageLimit, fillCfg);
  const cpl = bulletLineCapacity(content, template, 1).charsPerLine;
  return {
    pages, pagesBasis: pdf || measuredPages !== null ? "measured" : "estimated", pageTarget: content.pageLimit,
    fillOfLastPage: Math.round(fill * 100) / 100, fillBasis: pdf ? "measured" : "estimated",
    targetFill: status.fill, fillStatus: status.status, fillRange: { min: fillCfg.min, max: fillCfg.max },
    freeLines: pdf?.freeLines ?? null, bottomWhitespacePt: pdf?.pages.at(-1)?.bottomWhitespacePt ?? null, perPage: pdf ? pdf.pages.map((p) => p.utilization) : null,
    orphanedHeadings: pdf?.orphanedHeadings ?? [], clippedItems: pdf?.clippedItems ?? null, overlappingItems: pdf?.overlappingItems ?? null, spillLines: pdf?.spill?.lines ?? null,
    bullets: bullets.length, longBullets: bullets.filter((b) => b.text.length > 220).length,
    avgBulletChars: bullets.length ? Math.round(bullets.reduce((s, b) => s + b.text.length, 0) / bullets.length) : 0,
    entries: content.entries.length, skillsItems: content.skills.reduce((s, g) => s + g.items.length, 0), template: toFormat(template).template, format: toFormat(template),
    wrappedBullets: dom && dom.bullets.length === bullets.length ? dom.bullets.filter((b) => b.lines >= 3).length : bullets.filter((b) => Math.ceil(b.text.length / cpl) >= 3).length,
    wrappedBasis: dom && dom.bullets.length === bullets.length ? "measured" : "estimated",
    shortLastLines: dom && dom.bullets.length === bullets.length ? dom.bullets.filter((b) => b.lines > 1 && b.lastLineFill < 0.25).length : null,
  };
}

export function layoutLines(m: LayoutMetrics): string[] {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return [
    `Rendered pages: ${m.pages} (${m.pagesBasis === "measured" ? "measured on the rendered PDF" : "estimated from layout metrics"}); target ${m.pageTarget}.`,
    `Last page uses about ${pct(m.fillOfLastPage)} of its usable height (${m.fillBasis === "measured" ? "measured from text positions in the PDF" : "estimated"}); target range ${pct(m.fillRange.min)}–${pct(m.fillRange.max)} → ${m.fillStatus.replace("_", " ")}${m.freeLines !== null ? `, about ${m.freeLines} free line(s)` : ""}.`,
    `${m.entries} entries, ${m.bullets} bullets (average ${m.avgBulletChars} characters; ${m.wrappedBullets} ${m.wrappedBasis} to wrap to three or more lines${m.shortLastLines ? `; ${m.shortLastLines} with a nearly empty last line (measured)` : ""}), ${m.skillsItems} skills listed.`,
    ...(m.orphanedHeadings.length ? [`Heading stranded at a page end: ${m.orphanedHeadings.join(", ")}.`] : []),
    ...(m.spillLines ? [`Content spills ${m.spillLines} line(s) onto an extra page.`] : []),
    ...(m.clippedItems || m.overlappingItems ? [`Layout defects: ${m.clippedItems ?? 0} clipped and ${m.overlappingItems ?? 0} overlapping text item(s).`] : []),
    `Template: ${m.template} (single column, standard headings)${describeFormat(m.format) ? `; format: ${describeFormat(m.format)}` : ""}.`,
  ];
}

// ---------------------------------------------------------------------------
// Hiring Manager Review score
// ---------------------------------------------------------------------------

export interface HiringCategoryResult { level: number; score: number; weight: number; label: string; rationale: string; locators: string[] }
export interface HiringReview {
  rubric: { id: string; version: number };
  score: number;
  categories: Record<HiringCategory, HiringCategoryResult>;
  assessment: string;
  strengths: { point: string; locators: string[] }[];
  weaknesses: { point: string; severity: "critical" | "major" | "minor"; locators: string[] }[];
  underrepresented: { point: string; evidence: { id: string; text: string }[] }[];
  prioritization: string[];
  writing: { issue: string; locators: string[] }[];
  technical: { issue: string; locators: string[] }[];
  uncertainty: string;
  visualBasis: "layout_metrics_measured" | "layout_metrics_estimated";
}

export function hiringScore(categories: Record<HiringCategory, { level: number }>): number {
  const W = HIRING_RUBRIC.weights;
  const total = HIRING_CATEGORIES.reduce((s, c) => s + W[c], 0);
  return Math.round(HIRING_CATEGORIES.reduce((s, c) => s + levelScore(categories[c].level) * W[c], 0) / total);
}

export function evidenceText(evidence: Evidence, id: string): string {
  if (id.startsWith("exp:")) { const x = evidence.experiences.find((e) => e.id === id.slice(4)); return x ? `${x.role || x.title}${x.organization ? ` — ${x.organization}` : ""}` : "(unknown record)"; }
  for (const x of evidence.experiences) { const a = x.accomplishments.find((y) => y.id === id); if (a) return a.text; }
  return "(unknown record)";
}

const aliasToId = (a: string, aliases: Aliases) => { const k = a.trim().toUpperCase(); const id = aliases.toId.get(k); return id ? (k.startsWith("E") ? `exp:${id}` : id) : null; };

export function toHiringReview(out: ReviewOutput, aliases: Aliases, evidence: Evidence, measured: boolean): HiringReview {
  const categories = Object.fromEntries(HIRING_CATEGORIES.map((c) => {
    const v = out.categories[c];
    return [c, { level: v.level, score: levelScore(v.level), weight: HIRING_RUBRIC.weights[c], label: HIRING_RUBRIC.labels[c], rationale: v.rationale, locators: v.locators }];
  })) as Record<HiringCategory, HiringCategoryResult>;
  return {
    rubric: { id: HIRING_RUBRIC.id, version: HIRING_RUBRIC.version }, score: hiringScore(categories), categories,
    assessment: out.assessment, strengths: out.strengths, weaknesses: out.weaknesses,
    underrepresented: out.underrepresented.map((u) => ({ point: u.point, evidence: u.evidence.map((a) => aliasToId(a, aliases)).filter((x): x is string => !!x).map((id) => ({ id, text: evidenceText(evidence, id) })) })),
    // Folded into weaknesses since hiring-review-v2 (never displayed separately); kept for the stored shape.
    prioritization: [], writing: [], technical: [], uncertainty: out.uncertainty,
    visualBasis: measured ? "layout_metrics_measured" : "layout_metrics_estimated",
  };
}

// ---------------------------------------------------------------------------
// Unified recommendations
// ---------------------------------------------------------------------------

export type Engine = "hiring" | "ats" | "length";
export interface Recommendation {
  id: string;
  documentId: string; documentVersion: number; jobHash: string;
  engines: Engine[];
  title: string; issueType: string; priority: "high" | "medium" | "low";
  explanation: string;
  section: string;
  operations: ResumeOp[];
  preview: { label: string; before: string[]; after: string[] }[];
  action: string | null;
  evidence: { id: string; text: string }[];
  improves: string[];
  tradeoffs: string | null;
  /** Estimated change in printed lines (negative frees space); an estimate, not a measurement. */
  spaceImpactLines: number | null;
  confirmations: string[];
  guardIssues: string[];
  autoApplicable: boolean;
  dependsOn: string[];
  conflictsWith: string[];
}
export interface UnifiedRecommendations { recommendations: Recommendation[]; dropped: string[] }

const SUPERFICIAL = /^(?:add|include|use) (?:more )?(?:metrics|numbers|keywords)\b|^improve (?:your |the )?(?:writing|experience|résumé|resume|wording)\b|^make (?:it|your (?:résumé|resume)) (?:stronger|better)\b|^(?:be more specific|quantify (?:your )?achievements)\.?$/i;

function sectionLabel(ops: readonly ResumeOp[], content: ResumeContent): string {
  const o = ops[0];
  if (!o) return "Whole résumé";
  const entryName = (id: string) => content.entries.find((e) => e.experienceId === id)?.title ?? "Entry";
  const entryOfBullet = (id: string) => content.entries.find((e) => e.bullets.some((b) => b.id === id));
  switch (o.op) {
    case "replace_bullet": case "remove_bullet": return entryOfBullet(o.bulletId)?.title ?? "Bullet";
    case "merge_bullets": return entryOfBullet(o.bulletIds[0])?.title ?? "Bullets";
    case "add_bullet": case "reorder_bullets": return entryName(o.experienceId);
    case "include_entry": return o.entry.section === "projects" ? "Projects" : "Experience";
    case "remove_entry": return entryName(o.experienceId);
    case "reorder_entries": return o.section === "projects" ? "Projects" : "Experience";
    case "reorder_sections": return "Section order";
    case "update_skills": return "Technical skills";
    case "replace_summary": return "Summary";
  }
}

const LINE_PX = 16;

/** Converts one model operation (locators, aliases) to a canonical id-based operation, or an error. */
export function toOperation(m: ModelOp, ctx: { content: ResumeContent; locators: Locators; aliases: Aliases; evidence: Evidence }): ResumeOp | string {
  const loc = (l: string) => ctx.locators.toTarget.get(l.trim().toUpperCase());
  const ids = (list: string[]) => list.map((a) => aliasToId(a, ctx.aliases));
  const srcs = ids(m.sources);
  if (srcs.some((s) => !s)) return `cites unknown evidence (${m.sources.join(", ")})`;
  const sourceIds = srcs as string[];
  const ownEvidence = (experienceId: string) => sourceIds.every((s) => s === `exp:${experienceId}` || ctx.evidence.experiences.find((x) => x.id === experienceId)?.accomplishments.some((a) => a.id === s));
  switch (m.op) {
    case "replace_bullet": case "remove_bullet": {
      const t = loc(m.target);
      if (!t || t.kind !== "bullet") return `unknown bullet ${m.target}`;
      if (m.op === "remove_bullet") return { op: "remove_bullet", bulletId: t.bulletId };
      if (!m.text?.trim()) return "replacement text missing";
      if (sourceIds.length && !ownEvidence(t.experienceId)) return "cites another entry's evidence";
      return { op: "replace_bullet", bulletId: t.bulletId, text: m.text.trim(), sourceIds };
    }
    case "add_bullet": {
      const t = loc(m.target);
      if (!t) return `unknown target ${m.target}`;
      if (!m.text?.trim() || !sourceIds.length) return "an added bullet needs text and evidence";
      if (!ownEvidence(t.experienceId)) return "cites another entry's evidence";
      return { op: "add_bullet", experienceId: t.experienceId, afterBulletId: t.kind === "bullet" ? t.bulletId : null, text: m.text.trim(), sourceIds };
    }
    case "merge_bullets": {
      const ts = m.targets.map(loc);
      if (ts.length < 2 || ts.some((t) => !t || t.kind !== "bullet")) return "merge needs two or more bullet locators";
      if (!m.text?.trim()) return "merged text missing";
      const bulletTs = ts as { kind: "bullet"; experienceId: string; bulletId: string }[];
      if (sourceIds.length && !ownEvidence(bulletTs[0].experienceId)) return "cites another entry's evidence";
      return { op: "merge_bullets", bulletIds: bulletTs.map((t) => t.bulletId), text: m.text.trim(), sourceIds };
    }
    case "reorder_bullets": {
      const t = loc(m.target);
      const ts = m.targets.map(loc);
      if (!t || ts.some((x) => !x || x.kind !== "bullet")) return "reorder needs the entry and its bullet locators";
      return { op: "reorder_bullets", experienceId: t.experienceId, bulletIds: (ts as { bulletId: string }[]).map((x) => x.bulletId) };
    }
    case "include_entry": {
      const id = ctx.aliases.toId.get(m.target.trim().toUpperCase());
      const x = id ? ctx.evidence.experiences.find((e) => e.id === id) : undefined;
      if (!x) return `unknown evidence entry ${m.target}`;
      const entry = entryFromExperience(x, []);
      if (!entry || entry.section === "education") return "only experience or project records can be added";
      const bullets = m.bullets.map((b) => ({ text: b.text.trim(), sourceIds: ids(b.sources) }));
      if (!bullets.length || bullets.some((b) => !b.text || !b.sourceIds.length || b.sourceIds.some((s) => !s))) return "an added entry needs evidenced bullets";
      const own = bullets.every((b) => b.sourceIds.every((s) => s === `exp:${x.id}` || x.accomplishments.some((a) => a.id === s)));
      if (!own) return "added entry cites another entry's evidence";
      const { bullets: _drop, ...head } = entry; void _drop;
      return { op: "include_entry", entry: head, bullets: bullets as { text: string; sourceIds: string[] }[], afterExperienceId: null };
    }
    case "remove_entry": {
      const t = loc(m.target);
      if (!t || t.kind !== "entry") return `unknown entry ${m.target}`;
      return { op: "remove_entry", experienceId: t.experienceId };
    }
    case "reorder_entries": {
      const ts = m.targets.map(loc);
      if (!ts.length || ts.some((t) => !t || t.kind !== "entry")) return "reorder needs entry locators";
      const ids2 = (ts as { experienceId: string }[]).map((t) => t.experienceId);
      const section = ctx.content.entries.find((e) => e.experienceId === ids2[0])?.section;
      if (section !== "experience" && section !== "projects") return "only experience or projects can be reordered";
      return { op: "reorder_entries", section, experienceIds: ids2 };
    }
    case "reorder_sections": {
      const order = m.targets.map((s) => s.trim().toLowerCase()).filter((s): s is ResumeSection => (resumeSections as readonly string[]).includes(s));
      if (!order.length) return "unknown section names";
      return { op: "reorder_sections", order };
    }
    case "update_skills": {
      const skills = m.skills.map((line) => { const [g, ...rest] = line.split(":"); return { group: g.trim(), items: rest.join(":").split(",").map((s) => s.trim()).filter(Boolean) }; }).filter((g) => g.group && g.items.length);
      if (!skills.length) return "skills lines missing";
      return { op: "update_skills", skills };
    }
    case "replace_summary": {
      if (!m.text?.trim()) return "summary text missing";
      return { op: "replace_summary", text: m.text.trim(), sourceIds };
    }
  }
}

const recId = (documentId: string, title: string, ops: readonly unknown[]) => `rec-${createHash("sha256").update(`${documentId}|${title}|${JSON.stringify(ops)}`).digest("hex").slice(0, 14)}`;

export interface UnifyInput {
  review: ReviewOutput | null;
  ats: AtsCompatibilityReport;
  layout: LayoutMetrics;
  content: ResumeContent;
  evidence: Evidence;
  aliases: Aliases;
  locators: Locators;
  document: { id: string; version: number };
  jobHash: string;
}

/** One consolidated, validated, conflict-annotated recommendation list. */
export function unifyRecommendations(input: UnifyInput): UnifiedRecommendations {
  const { content, evidence } = input;
  const dropped: string[] = [];
  const baseIssues = new Set(guardResume(content, evidence).map((i) => i.id));
  const baseHeight = estimateHeight(content, input.layout.format);
  const recs: Recommendation[] = [];

  const finish = (r: Omit<Recommendation, "id" | "documentId" | "documentVersion" | "jobHash" | "preview" | "section" | "spaceImpactLines" | "guardIssues" | "autoApplicable" | "dependsOn" | "conflictsWith">): Recommendation | null => {
    let spaceImpactLines: number | null = null, guardIssues: string[] = [];
    let autoApplicable = false;
    if (r.operations.length) {
      let applied: ReturnType<typeof applyOperations>;
      try { applied = applyOperations(content, r.operations, { idFactory: (() => { let n = 0; return () => `preview-${n++}`; })() }); }
      catch (e) { dropped.push(`"${r.title}": could not be applied (${e instanceof Error ? e.message.slice(0, 120) : "error"})`); return null; }
      if (!applied.ok) { dropped.push(`"${r.title}": ${applied.errors.join("; ")}`); return null; }
      spaceImpactLines = Math.round((estimateHeight(applied.content, input.layout.format) - baseHeight) / LINE_PX);
      guardIssues = blocking(guardResume(applied.content, evidence)).filter((i) => !baseIssues.has(i.id)).map((i) => `${i.location}: ${i.message}`);
      autoApplicable = guardIssues.length === 0 && r.confirmations.length === 0;
    }
    return {
      ...r, id: recId(input.document.id, r.title, r.operations), documentId: input.document.id, documentVersion: input.document.version, jobHash: input.jobHash,
      preview: r.operations.map((o) => describeOp(o, content)), section: sectionLabel(r.operations, content),
      spaceImpactLines, guardIssues, autoApplicable, dependsOn: [], conflictsWith: [],
    };
  };

  // 1. The reviewer's consolidated recommendations.
  for (const m of input.review?.recommendations ?? []) {
    if (!m.operations.length && (!m.action || SUPERFICIAL.test(m.action.trim()) || m.action.trim().length < 25)) { dropped.push(`"${m.title}": no concrete operation or action`); continue; }
    if (SUPERFICIAL.test(m.title.trim())) { dropped.push(`"${m.title}": superficial`); continue; }
    const ops: ResumeOp[] = [];
    const errs: string[] = [];
    for (const o of m.operations) { const c = toOperation(o, { content, locators: input.locators, aliases: input.aliases, evidence }); if (typeof c === "string") errs.push(c); else ops.push(c); }
    if (errs.length && !ops.length && !m.action) { dropped.push(`"${m.title}": ${errs.join("; ")}`); continue; }
    if (errs.length) dropped.push(`"${m.title}": ${errs.length} operation(s) dropped (${errs.join("; ")})`);
    const atsIds = m.improves.filter((x) => x.startsWith("ats-"));
    const evIds = [...new Set(ops.flatMap((o) => ("sourceIds" in o ? o.sourceIds : o.op === "include_entry" ? o.bullets.flatMap((b) => b.sourceIds) : [])))];
    const r = finish({
      engines: atsIds.length ? ["hiring", "ats"] : ["hiring"], title: m.title, issueType: m.issueType, priority: m.priority, explanation: m.explanation,
      operations: ops, action: m.action, evidence: evIds.map((id) => ({ id, text: evidenceText(evidence, id) })), improves: m.improves, tradeoffs: m.tradeoffs, confirmations: m.confirmations,
    });
    if (r) recs.push(r);
  }

  // 2. Deterministic: verified skills the posting asks for that the résumé omits (only if the reviewer did not already cover them).
  const skillNames = input.ats.missingSupported.filter((q) => q.kind === "skill").flatMap((q) => evidence.skills.filter((s) => q.text.toLowerCase().includes(s.name.toLowerCase())).map((s) => s.name));
  const coveredBySkillsOp = recs.some((r) => r.operations.some((o) => o.op === "update_skills"));
  if (skillNames.length && !coveredBySkillsOp) {
    const fix = applySafeMasterSkillFix(content, [...new Set(skillNames)], evidence);
    if (fix.ok) {
      const r = finish({
        engines: ["ats"], title: `Add verified skill${fix.added.length > 1 ? "s" : ""}: ${fix.added.join(", ")}`, issueType: "missing_supported_qualification",
        priority: input.ats.missingSupported.some((q) => q.importance === "required" && q.kind === "skill") ? "high" : "low",
        explanation: `The posting asks for ${fix.added.join(", ")}; your records support ${fix.added.length > 1 ? "them" : "it"} but the résumé does not list ${fix.added.length > 1 ? "them" : "it"}.`,
        operations: [{ op: "update_skills", skills: fix.content.skills }], action: null, evidence: [], improves: input.ats.missingSupported.filter((q) => q.kind === "skill").map((q) => `ats-missing-${q.id}`),
        tradeoffs: null, confirmations: [],
      });
      if (r) recs.push(r);
    }
  }

  // 3. Deterministic: over the page target and nothing above frees enough space.
  const over = input.layout.pages > input.layout.pageTarget;
  const freed = -recs.reduce((s, r) => s + Math.min(0, r.spaceImpactLines ?? 0), 0);
  // When a measured render disagrees with the estimate, calibrate the budget to the measurement:
  // the real height lies in ((pages-1), pages] pages, so scale the estimate by its midpoint.
  const target = pageBudget(input.layout.pageTarget, input.layout.format);
  const calibrated = input.layout.pagesBasis === "measured" && baseHeight <= target
    ? target * baseHeight / ((input.layout.pages - 0.5) * pageBudget(1, input.layout.format)) : target;
  const overflowLines = Math.max(over ? 1 : 0, Math.round((baseHeight - calibrated) / LINE_PX));
  if (over && freed < overflowLines) {
    const fit = fitResumeToPages(content, input.layout.format, input.layout.pageTarget, calibrated);
    const keptBullets = new Set(fit.content.entries.flatMap((e) => e.bullets.map((b) => b.id)));
    const ops: ResumeOp[] = [
      ...fit.removedEntries.map((id): ResumeOp => ({ op: "remove_entry", experienceId: id })),
      ...content.entries.filter((e) => !fit.removedEntries.includes(e.experienceId)).flatMap((e) => e.bullets.filter((b) => !keptBullets.has(b.id)).map((b): ResumeOp => ({ op: "remove_bullet", bulletId: b.id }))),
    ];
    if (ops.length) {
      const r = finish({
        engines: ["length"], title: `Trim to ${input.layout.pageTarget} page${input.layout.pageTarget === 1 ? "" : "s"}`, issueType: "space_efficiency", priority: "high",
        explanation: `The résumé ${input.layout.pagesBasis === "measured" ? "renders" : "is estimated to render"} at ${input.layout.pages} pages against a ${input.layout.pageTarget}-page target. This removes the lowest-priority bullets (last in each entry)${fit.removedEntries.length ? " and the last project" : ""}; nothing is rewritten.${fit.fits ? "" : " Even this does not fully fit; a content decision is needed."}`,
        operations: ops, action: null, evidence: [], improves: ["information_density", "visual_presentation"],
        tradeoffs: "Removes content mechanically; a reviewer-guided rewrite usually loses less. Prefer the reviewer's merge or cut recommendations when present.", confirmations: [],
      });
      if (r) recs.push(r);
    } else {
      recs.push({ ...finish({ engines: ["length"], title: "Over the page target: choose what to cut", issueType: "space_efficiency", priority: "high", explanation: "Locked content or minimum entry sizes prevent automatic trimming.", operations: [], action: "Unlock or remove an entry, shorten long bullets, or choose a two-page target.", evidence: [], improves: ["information_density"], tradeoffs: null, confirmations: [] })! });
    }
  }

  // 3b. Deterministic: clearly underfilled while verified accomplishments of the entries shown are left out
  // (only if no reviewer recommendation already adds content). Verbatim record text, so nothing is invented.
  const addsContent = recs.some((r) => r.operations.some((o) => o.op === "add_bullet" || o.op === "include_entry"));
  if (input.layout.fillStatus === "underfilled" && !addsContent) {
    const unused = unusedAccomplishments(content, evidence);
    const room = input.layout.freeLines ?? Math.max(0, Math.round((pageBudget(input.layout.pageTarget, input.layout.format) * input.layout.fillRange.min - baseHeight) / LINE_PX));
    const ops: ResumeOp[] = [];
    let lines = 0;
    for (const u of unused) {
      const cost = Math.ceil(u.text.length / bulletLineCapacity(content, input.layout.format, 1).charsPerLine);
      if (lines + cost > Math.max(0, room - 1)) continue;
      ops.push({ op: "add_bullet", experienceId: u.experienceId, afterBulletId: u.afterBulletId, text: u.text, sourceIds: [u.id] });
      lines += cost;
      if (ops.length >= 4) break;
    }
    if (ops.length) {
      const r = finish({
        engines: ["length"], title: `Use the free space: add ${ops.length} verified accomplishment${ops.length === 1 ? "" : "s"}`, issueType: "space_efficiency", priority: "medium",
        explanation: `The last page is about ${Math.round(input.layout.fillOfLastPage * 100)}% full (${input.layout.fillBasis}), below the ${Math.round(input.layout.fillRange.min * 100)}% target, while these verified accomplishments of entries already shown are left out. They are added exactly as written in your records; edit or reorder them afterwards.`,
        operations: ops, action: null, evidence: ops.flatMap((o) => ("sourceIds" in o ? o.sourceIds : [])).map((id) => ({ id, text: evidenceText(evidence, id) })),
        improves: ["information_density", "impact"], tradeoffs: "Record wording may be less tailored than a rewrite; ask the writer to revise if needed.", confirmations: [],
      });
      if (r) recs.push(r);
    }
  }

  // 4. Deterministic: parsing failures nobody can see in the preview.
  for (const f of input.ats.findings.filter((x) => x.severity === "critical")) {
    const r = finish({ engines: ["ats"], title: f.title, issueType: "formatting", priority: "high", explanation: f.detail, operations: [], action: f.action ?? "Re-render with a different template.", evidence: [], improves: [f.id], tradeoffs: null, confirmations: [] });
    if (r) recs.push(r);
  }

  // Dedupe identical operation sets, then annotate conflicts.
  const seen = new Set<string>();
  const unique = recs.filter((r) => { const k = r.operations.length ? JSON.stringify(r.operations) : r.title.toLowerCase(); if (seen.has(k)) { dropped.push(`"${r.title}": duplicate`); return false; } seen.add(k); return true; });
  const conflicts = findConflicts(unique, content);
  for (const r of unique) r.conflictsWith = conflicts.get(r.id) ?? [];
  const order = { high: 0, medium: 1, low: 2 };
  unique.sort((a, b) => order[a.priority] - order[b.priority]);
  return { recommendations: unique, dropped };
}

/** Verified accomplishments of the entries shown that no bullet cites, in entry order (for space use). */
export function unusedAccomplishments(content: ResumeContent, evidence: Evidence): { id: string; experienceId: string; afterBulletId: string | null; text: string }[] {
  const cited = new Set(content.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const out: { id: string; experienceId: string; afterBulletId: string | null; text: string }[] = [];
  for (const e of content.entries) {
    if (e.locked || e.section === "education") continue;
    const x = evidence.experiences.find((y) => y.id === e.experienceId);
    for (const a of x?.accomplishments ?? []) {
      if (a.archived || a.verification !== "verified" || cited.has(a.id)) continue;
      out.push({ id: a.id, experienceId: e.experienceId, afterBulletId: e.bullets.at(-1)?.id ?? null, text: a.text });
    }
  }
  return out;
}
