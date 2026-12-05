/**
 * Page fitting for résumés. Estimates the printed height of a résumé from the
 * same block model the HTML/PDF renderer uses, per template, with constants
 * calibrated against headless Chromium layout (Letter, 96 px/in). Used to
 * choose how much verified content a generated version includes so it fits
 * its page limit, and by the user-triggered "Fit to N page(s)" action.
 * Nothing is rewritten: only whole, least-relevant bullets (and, last, the
 * least-relevant project) are left out of that version.
 */
import type { ResumeContent } from "./content";
import { resumeBlocks, TEMPLATES, DEFAULT_TEMPLATE, type TemplateId } from "./render";

/**
 * Heights in px measured from the previous element's bottom to this element's
 * bottom (so the gap above an element belongs to it), for one-line blocks;
 * `*Line` is each additional wrapped line. `cpl` = characters per line.
 */
interface Metrics {
  h1: number; contact: number; h2: number; entry1: number; entry2: number;
  liFirst: number; li: number; liLine: number;
  skill: number; skillLine: number; para: number; paraLine: number;
  cpl: number; skillCpl: number; paraCpl: number;
  /** The contact line is set smaller than body text in most templates. */
  contactCpl: number;
}

// Calibrated 2026-11-30 against headless Chromium on the stored résumés (all 5 templates);
// fit.test.ts and pdf.test.ts guard the result.
const METRICS: Record<TemplateId, Metrics> = {
  jakes: { h1: 36.6, contact: 16.7, h2: 31.5, entry1: 20.9, entry2: 36.4, liFirst: 18.7, li: 17.2, liLine: 16.1, skill: 19.1, skillLine: 15.9, para: 20.2, paraLine: 16.1, cpl: 112, skillCpl: 108, paraCpl: 112, contactCpl: 125 },
  modern: { h1: 32.2, contact: 20.1, h2: 33.6, entry1: 22.1, entry2: 38.5, liFirst: 19.4, li: 18.3, liLine: 16.9, skill: 19.1, skillLine: 16.3, para: 21, paraLine: 16.9, cpl: 121, skillCpl: 123, paraCpl: 121, contactCpl: 128 },
  classic: { h1: 36.4, contact: 19.3, h2: 30.8, entry1: 22, entry2: 38.9, liFirst: 19.1, li: 18.3, liLine: 17.3, skill: 19.1, skillLine: 16.7, para: 21, paraLine: 17.2, cpl: 121, skillCpl: 123, paraCpl: 121, contactCpl: 125 },
  minimal: { h1: 31.7, contact: 26.2, h2: 30.4, entry1: 22.7, entry2: 38.9, liFirst: 19.4, li: 18.2, liLine: 16.9, skill: 19.1, skillLine: 16.9, para: 21, paraLine: 17.2, cpl: 122, skillCpl: 127, paraCpl: 122, contactCpl: 122 },
  compact: { h1: 28.7, contact: 16.7, h2: 29, entry1: 18.3, entry2: 32.6, liFirst: 16.5, li: 15.5, liLine: 14.7, skill: 16.2, skillLine: 14.7, para: 18, paraLine: 14.7, cpl: 134, skillCpl: 126, paraCpl: 134, contactCpl: 140 },
};

const PAGE_H = 1056;
const inches = (v: string) => parseFloat(v) * 96;
/** Top and bottom print margins (px) from a CSS margin shorthand such as "0.45in 0.5in 0.4in". */
function verticalMargins(template: TemplateId): { top: number; bottom: number } {
  const p = TEMPLATES[template].margins.resume.trim().split(/\s+/);
  const top = inches(p[0]);
  const bottom = inches(p.length >= 3 ? p[2] : p[0]);
  return { top, bottom };
}

const lines = (len: number, cpl: number) => Math.max(1, Math.ceil(len / cpl));

/** Estimated printed content height in px (one continuous column, no page breaks). */
export function estimateHeight(content: ResumeContent, template: TemplateId = DEFAULT_TEMPLATE): number {
  const m = METRICS[template];
  let h = 0;
  let inList = false;
  for (const b of resumeBlocks(content)) {
    if (b.t !== "bullet") inList = false;
    switch (b.t) {
      case "name": h += m.h1; break;
      case "contact": h += m.contact + (lines(b.parts.join(" | ").length, m.contactCpl) - 1) * m.paraLine; break;
      case "heading": h += m.h2; break;
      case "entry": h += b.subLeft || b.subRight ? m.entry2 : m.entry1; break;
      case "bullet": h += (inList ? m.li : m.liFirst) + (lines(b.text.length, m.cpl) - 1) * m.liLine; inList = true; break;
      case "skill": h += m.skill + (lines(b.label.length + 2 + b.text.length, m.skillCpl) - 1) * m.skillLine; break;
      case "para": h += m.para + (lines(b.text.length, m.paraCpl) - 1) * m.paraLine; break;
      case "gap": break;
    }
  }
  return h;
}

/** Usable height for `pages` pages; later pages lose some space to keep-together page breaks. */
export function pageBudget(pages: number, template: TemplateId = DEFAULT_TEMPLATE): number {
  const { top, bottom } = verticalMargins(template);
  const usable = PAGE_H - top - bottom;
  // ~1.5% (about one line) safety on estimation error; 40 px per extra page for keep-together breaks.
  return usable * pages * 0.985 - (pages - 1) * 40;
}

export function estimatePages(content: ResumeContent, template: TemplateId = DEFAULT_TEMPLATE): number {
  const h = estimateHeight(content, template);
  for (let p = 1; p < 6; p++) if (h <= pageBudget(p, template)) return p;
  return 6;
}

export interface FitResult { content: ResumeContent; removedBullets: number; removedEntries: string[]; fits: boolean }

/**
 * Leaves out the least relevant content until the résumé fits its page limit.
 * Bullets are assumed to be in priority order within each entry (the last one
 * goes first); each job keeps at least 2 bullets and each project 1; projects
 * beyond the first two can be dropped last. Locked entries and sections are
 * never touched. Returns `fits: false` if that is not enough.
 */
export function fitResumeToPages(content: ResumeContent, template: TemplateId = DEFAULT_TEMPLATE, pages: number = content.pageLimit, budgetPx?: number): FitResult {
  // budgetPx: an explicit height budget, e.g. calibrated against a measured render that disagrees with the estimate.
  const budget = budgetPx ?? pageBudget(pages, template);
  let c: ResumeContent = { ...content, entries: content.entries.map((e) => ({ ...e, bullets: [...e.bullets] })) };
  let removedBullets = 0;
  const removedEntries: string[] = [];
  const minBullets = (section: string) => (section === "experience" ? 2 : 1);

  while (estimateHeight(c, template) > budget) {
    // 1. Trim the last unlocked bullet from the entry with the most bullets (projects before jobs on ties).
    const candidates = c.entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => (e.section === "experience" || e.section === "projects") && !e.locked && e.bullets.length > minBullets(e.section) && e.bullets.some((b) => !b.locked))
      .sort((a, b) => b.e.bullets.length - a.e.bullets.length || Number(b.e.section === "projects") - Number(a.e.section === "projects") || b.i - a.i);
    if (candidates.length) {
      const { i } = candidates[0];
      const bullets = c.entries[i].bullets;
      let k = bullets.length - 1;
      while (k >= 0 && bullets[k].locked) k--;
      c.entries[i] = { ...c.entries[i], bullets: bullets.filter((_, j) => j !== k) };
      removedBullets++;
      continue;
    }
    // 2. Drop the last unlocked project while more than two remain.
    const projects = c.entries.filter((e) => e.section === "projects");
    const drop = [...projects].reverse().find((e) => !e.locked && !e.bullets.some((b) => b.locked));
    if (projects.length > 2 && drop) {
      c = { ...c, entries: c.entries.filter((e) => e !== drop) };
      removedEntries.push(drop.experienceId);
      continue;
    }
    break;
  }
  return { content: c, removedBullets, removedEntries, fits: estimateHeight(c, template) <= budget };
}
