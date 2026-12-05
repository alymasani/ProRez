/**
 * M15F renderer-driven layout optimization.
 *
 * Measurement tiers: L0 calibrated metrics (compose.ts), L1 one batched DOM measurement of every
 * candidate in its real entry context (fonts, width, indentation), L2 complete-document DOM height,
 * L3 the exported PDF (authoritative: page count, clipping, extraction). Search uses L0–L2; L3 is
 * reserved for the final document. Zero model calls. The best valid document is kept through every
 * attempt; a rejected attempt never replaces it.
 */
import { createHash } from "node:crypto";
import type { ResumeContent } from "../studio/content";
import { toFormat, formatKey, type Layout } from "../studio/format";
import { inlineFonts, type DomMeasurement, type PdfRenderer } from "../studio/pdf";
import { blocksToHtml, documentTitle, resumeBlocks, TEMPLATES } from "../studio/render";
import type { Evidence } from "../studio/master";
import { assemble, bulletPx, techLine, type CostModel } from "./compose";
import { objective, type ScoredCandidate, type ScoringPolicy } from "./scoring";
import { pxToPt, type BulletCandidate, type ComponentMeasurement, type RequirementMatrix } from "./types";
import { entryFromExperience } from "../studio/master";

export const RENDERER_MEASURE_VERSION = "dom-m15-v1";

export function fontStatus(dom: DomMeasurement, layout: Layout): ComponentMeasurement["fontStatus"] {
  if (!dom.fonts) return "unknown";
  const dir = TEMPLATES[toFormat(layout).template];
  const faces = dom.fonts;
  if (!faces.length) return dir ? "fallback" : "unknown";
  if (faces.some((f) => f.status === "error")) return "fallback";
  return faces.some((f) => f.status === "loaded") ? "verified" : "unknown";
}

async function previewHtml(content: ResumeContent, layout: Layout, company: string): Promise<string> {
  const f = toFormat(layout);
  const fonts = await inlineFonts(f.template);
  return blocksToHtml(resumeBlocks(content, { technologies: f.technologies }), { title: documentTitle(content.header.name, "resume", company), kind: "resume", format: f, fonts, preview: true });
}

/** Physical cache: keyed by owner, exact text, entry context, format and renderer version (never shared across owners). */
export class MeasurementCache {
  private m = new Map<string, ComponentMeasurement>();
  hits = 0; misses = 0;
  key(owner: string, text: string, context: string, layout: Layout) { return createHash("sha256").update(JSON.stringify([RENDERER_MEASURE_VERSION, owner, text, context, formatKey(toFormat(layout))])).digest("hex"); }
  get(k: string) { const v = this.m.get(k); if (v) this.hits++; else this.misses++; return v; }
  set(k: string, v: ComponentMeasurement) { this.m.set(k, v); }
}

/** L1: one DOM measurement containing every uncached candidate under its own entry header. */
export async function measureComponents(input: { renderer: PdfRenderer; evidence: Evidence; matrix: RequirementMatrix; candidates: readonly BulletCandidate[]; layout: Layout; company: string; cache?: MeasurementCache }): Promise<{ measurements: Map<string, ComponentMeasurement>; batches: number; font: ComponentMeasurement["fontStatus"]; error: string | null }> {
  const out = new Map<string, ComponentMeasurement>();
  const fp = formatKey(toFormat(input.layout));
  const ctxOf = (c: BulletCandidate) => { const x = input.evidence.experiences.find((e) => e.id === c.experienceId); return x ? `${x.id}|${techLine(x, input.matrix)}` : c.experienceId; };
  const todo: BulletCandidate[] = [];
  for (const c of input.candidates) {
    const hit = input.cache?.get(input.cache.key(input.evidence.userId, c.text, ctxOf(c), input.layout));
    if (hit) out.set(c.id, { ...hit, candidateId: c.id }); else todo.push(c);
  }
  if (!todo.length || !input.renderer.measure) return { measurements: out, batches: 0, font: "unknown", error: input.renderer.measure ? null : "renderer has no DOM measurement" };
  const byEntry = new Map<string, BulletCandidate[]>();
  for (const c of todo) byEntry.set(c.experienceId, [...(byEntry.get(c.experienceId) ?? []), c]);
  const entries = [...byEntry].flatMap(([id, cs]) => {
    const x = input.evidence.experiences.find((e) => e.id === id);
    const base = x && entryFromExperience(x, []);
    return base ? [{ ...base, technologies: techLine(x, input.matrix), bullets: cs.map((c, i) => ({ id: `m${i}`, text: c.text, sourceIds: [], origin: "ai" as const })) }] : [];
  });
  const order = entries.flatMap((e) => byEntry.get(e.experienceId)!);
  const content: ResumeContent = { kind: "resume", header: { ...input.evidence.header, links: [] }, summary: { text: "", sourceIds: [], origin: "ai" }, skills: [], awards: [], entries, sectionOrder: ["experience", "projects"], pageLimit: 2 };
  try {
    const dom = await input.renderer.measure(await previewHtml(content, input.layout, input.company));
    if (dom.bullets.length !== order.length) return { measurements: out, batches: 1, font: fontStatus(dom, input.layout), error: `DOM returned ${dom.bullets.length} bullets for ${order.length} candidates` };
    const font = fontStatus(dom, input.layout);
    order.forEach((c, i) => {
      const b = dom.bullets[i];
      const m: ComponentMeasurement = { candidateId: c.id, formatFingerprint: fp, heightPt: pxToPt(b.heightPx), lineCount: b.lines, lastLineFill: Math.round(b.lastLineFill * 1000) / 1000, availableWidthPt: pxToPt(dom.contentWidthPx), horizontalOverflow: false, fontStatus: font, measurementBasis: "dom" };
      out.set(c.id, m);
      input.cache?.set(input.cache.key(input.evidence.userId, c.text, ctxOf(c), input.layout), m);
    });
    return { measurements: out, batches: 1, font, error: null };
  } catch (e) {
    return { measurements: out, batches: 1, font: "unknown", error: e instanceof Error ? e.message.slice(0, 200) : "measurement failed" };
  }
}

/** Short-trailing-line diagnostics (heuristic, not rules). */
export function trailingLine(m: ComponentMeasurement): "compress" | "reword" | "ok" | "efficient" {
  if (m.lineCount <= 1) return m.lastLineFill > 0.75 ? "efficient" : "ok";
  return m.lastLineFill < 0.2 ? "compress" : m.lastLineFill < 0.4 ? "reword" : m.lastLineFill <= 0.75 ? "ok" : "efficient";
}

// ---------------------------------------------------------------------------
// L2 document measurement and bounded local search (§8.3)
// ---------------------------------------------------------------------------

export interface DocMeasure { heightPx: number; basis: "dom" | "estimated"; overflowRows: number }
export type MeasureDoc = (c: ResumeContent) => Promise<DocMeasure>;

export function domDocMeasure(renderer: PdfRenderer, layout: Layout, company: string): MeasureDoc {
  return async (c) => {
    const dom = await renderer.measure!(await previewHtml(c, layout, company));
    return { heightPx: dom.contentHeightPx, basis: "dom", overflowRows: dom.overflowRows ?? 0 };
  };
}

export interface LocalAction { kind: "add" | "remove" | "swap" | "variant"; add?: string; remove?: string; why: string }
export interface Attempt { action: LocalAction; predictedPx: number; measuredPx: number | null; F: number; accepted: boolean; reason: string }
export interface LayoutOutcome {
  ids: string[]; F: number; /** F minus the fill-shortfall term (what layout selection maximizes). */ G: number; heightPx: number; capacityPx: number; utilization: number; basis: "dom" | "estimated";
  attempts: Attempt[]; measurements: number; offsetPx: number;
  flags: { evidenceLimited: boolean; layoutLimited: boolean; searchLimited: boolean; overflow: boolean };
}

export interface LocalSearchInput {
  evidence: Evidence; matrix: RequirementMatrix; policy: ScoringPolicy; scored: ReadonlyMap<string, ScoredCandidate>; cm: CostModel;
  ids: string[]; skills: { group: string; items: string[] }[]; awards: string[]; pages: 1 | 2;
  sectionOrder?: ResumeContent["sectionOrder"];
  measure: MeasureDoc | null; fill: { min: number; max: number }; maxAttempts?: number;
  required: ReadonlySet<string>; preferred: ReadonlySet<string>;
  /** Entries composition may use (others are excluded by preference or eligibility). */
  allowedEntries: ReadonlySet<string>;
}

export function predictPx(cm: CostModel, ids: readonly string[], scored: ReadonlyMap<string, ScoredCandidate>, extraPx: number): number {
  const per = new Map<string, string[]>();
  for (const id of ids) { const s = scored.get(id); if (s) per.set(s.c.experienceId, [...(per.get(s.c.experienceId) ?? []), id]); }
  const sections = new Set<string>();
  let h = cm.basePx + extraPx;
  for (const [e, list] of per) {
    h += cm.entryHeaderPx.get(e) ?? cm.m.entry2;
    list.forEach((id, i) => { h += bulletPx(cm, id, i === 0); });
    sections.add(cm.sectionOf.get(e) ?? "projects");
  }
  return h + sections.size * cm.sectionPx;
}

export async function localSearch(x: LocalSearchInput, extraPx: number): Promise<LayoutOutcome> {
  const max = x.maxAttempts ?? 40;
  const capacity = x.cm.usablePx * x.pages - (x.pages - 1) * 40;
  const doc = (ids: string[]) => assemble({ evidence: x.evidence, matrix: x.matrix, ids, scored: x.scored, skills: x.skills, awards: x.awards, pages: x.pages, sectionOrder: x.sectionOrder });
  const disc = (ids: string[]) => { const c = doc(ids); return [c.skills.flatMap((g) => g.items).join(", "), ...c.entries.map((e) => e.technologies)].join(" | "); };
  const F = (ids: string[]) => {
    const entries = new Set(ids.map((id) => x.scored.get(id)!.c.experienceId));
    return objective({ candidateIds: ids, discoverableText: disc(ids), preferredEntries: [...entries].filter((e) => x.preferred.has(e)).length, protectedEntries: x.required }, x.scored, x.matrix, x.policy).F;
  };
  const predict = (ids: string[]) => predictPx(x.cm, ids, x.scored, extraPx);
  let measurements = 0;
  const measure = async (ids: string[]): Promise<DocMeasure> => {
    if (!x.measure) return { heightPx: predict(ids), basis: "estimated", overflowRows: 0 };
    measurements++;
    return x.measure(doc(ids));
  };

  let cur = [...x.ids];
  let curM = await measure(cur);
  let curF = F(cur);
  const offset = curM.basis === "dom" ? curM.heightPx - predict(cur) : 0;
  const fits = (h: number) => h <= capacity * 0.995;
  // Effective layout objective: F minus a shortfall term below fill.min (policy.fillShortfall; 0 disables).
  const G = (f: number, h: number) => f - x.policy.fillShortfall * Math.max(0, x.fill.min - h / capacity);

  let best = { ids: cur, F: curF, G: G(curF, curM.heightPx), m: curM, valid: fits(curM.heightPx) };
  const attempts: Attempt[] = [];
  const tried = new Set<string>();
  const floorAt = (h: number) => (h < capacity * x.fill.min ? Math.min(x.policy.utilityFloor, x.policy.underfillFloor) : x.policy.utilityFloor);
  const unused = (h = curM.heightPx) => [...x.scored.values()].filter((s) => !cur.includes(s.c.id) && x.allowedEntries.has(s.c.experienceId) && s.U >= floorAt(h) && s.R > 0 && cur.every((id) => !x.scored.get(id)!.c.sourceEvidenceIds.some((src) => s.c.sourceEvidenceIds.includes(src))));
  let layoutLimited = false;

  for (let n = 0; n < max; n++) {
    const h = curM.heightPx;
    const actions: { a: LocalAction; ids: string[]; pred: number; F: number }[] = [];
    if (!fits(h)) {
      // Recover space at the lowest value lost per px recovered.
      for (const id of cur) {
        const e = x.scored.get(id)!.c.experienceId;
        if (x.required.has(e) && cur.filter((i) => x.scored.get(i)!.c.experienceId === e).length === 1) continue;
        const ids = cur.filter((i) => i !== id);
        actions.push({ a: { kind: "remove", remove: id, why: "recover space" }, ids, pred: predict(ids) + offset, F: F(ids) });
        for (const alt of [...x.scored.values()].filter((s) => s.c.accomplishmentGroupId === x.scored.get(id)!.c.accomplishmentGroupId && s.c.id !== id && (x.cm.lines.get(s.c.id) ?? 9) < (x.cm.lines.get(id) ?? 0))) {
          const ids2 = [...ids, alt.c.id];
          actions.push({ a: { kind: "variant", remove: id, add: alt.c.id, why: "shorter variant" }, ids: ids2, pred: predict(ids2) + offset, F: F(ids2) });
        }
      }
      actions.sort((p, q) => ((curF - p.F) / Math.max(1, h - p.pred)) - ((curF - q.F) / Math.max(1, h - q.pred)) || p.a.remove!.localeCompare(q.a.remove!));
    } else {
      const room = capacity * x.fill.max - h;
      for (const s of unused()) {
        const ids = [...cur, s.c.id];
        actions.push({ a: { kind: "add", add: s.c.id, why: "use free space" }, ids, pred: predict(ids) + offset, F: F(ids) });
      }
      for (const id of cur) for (const s of [...x.scored.values()].filter((t) => t.c.accomplishmentGroupId === x.scored.get(id)!.c.accomplishmentGroupId && t.c.id !== id)) {
        const ids = [...cur.filter((i) => i !== id), s.c.id];
        actions.push({ a: { kind: "variant", remove: id, add: s.c.id, why: "richer or tighter variant" }, ids, pred: predict(ids) + offset, F: F(ids) });
      }
      const weakest = [...cur].sort((a, b) => x.scored.get(a)!.U - x.scored.get(b)!.U)[0];
      if (weakest) for (const s of unused().slice(0, 30)) {
        const ids = [...cur.filter((i) => i !== weakest), s.c.id];
        actions.push({ a: { kind: "swap", remove: weakest, add: s.c.id, why: "stronger evidence for the same space" }, ids, pred: predict(ids) + offset, F: F(ids) });
      }
      const g0 = G(curF, h);
      const improving = actions.filter((p) => G(p.F, p.pred) > g0 + 1e-6);
      if (improving.length && improving.every((p) => p.pred > h + room + 1)) layoutLimited = true;
      actions.splice(0, actions.length, ...improving.filter((p) => p.pred <= capacity * x.fill.max + 2));
      actions.sort((p, q) => G(q.F, q.pred) - G(p.F, p.pred) || p.pred - q.pred || p.ids.join().localeCompare(q.ids.join()));
    }
    const requiredPresent = [...x.required].filter((e) => cur.some((id) => x.scored.get(id)!.c.experienceId === e));
    const keepsRequired = (ids: string[]) => requiredPresent.every((e) => ids.some((id) => x.scored.get(id)!.c.experienceId === e));
    const next = actions.find((p) => keepsRequired(p.ids) && !tried.has([...p.ids].sort().join()));
    if (!next) break;
    tried.add([...next.ids].sort().join());
    const m = await measure(next.ids);
    const ok = fits(m.heightPx) && (fits(h) ? G(next.F, m.heightPx) > G(curF, h) + 1e-6 && m.heightPx <= capacity * x.fill.max + 2 : true);
    attempts.push({ action: next.a, predictedPx: Math.round(next.pred), measuredPx: Math.round(m.heightPx), F: next.F, accepted: ok || !fits(h), reason: ok ? "accepted" : fits(h) ? "did not fit after measurement" : "partial space recovery" });
    if (ok || !fits(h)) { cur = next.ids; curM = m; curF = next.F; }
    const gc = G(curF, curM.heightPx);
    if (fits(curM.heightPx) && (!best.valid || gc > best.G + 1e-6)) best = { ids: cur, F: curF, G: gc, m: curM, valid: true };
  }
  cur = best.ids;
  const evidenceLimited = !unused(best.m.heightPx).some((s) => !best.ids.includes(s.c.id));
  return {
    ids: best.ids, F: best.F, G: Math.round(best.G * 1000) / 1000, heightPx: Math.round(best.m.heightPx), capacityPx: Math.round(capacity), utilization: Math.round((best.m.heightPx / capacity) * 1000) / 1000, basis: best.m.basis,
    attempts, measurements, offsetPx: Math.round(offset),
    flags: { evidenceLimited, layoutLimited: layoutLimited && !evidenceLimited, searchLimited: attempts.length >= max, overflow: !best.valid },
  };
}
