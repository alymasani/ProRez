/**
 * Document formatting (M13D): one numeric specification per template, shared by
 * the HTML/PDF renderer (override CSS), the DOCX writer and the page-fit
 * estimator, plus bounded per-document format settings.
 *
 * Hierarchy (most specific wins):
 *   1. version snapshot   approval.format on an approved version (never changes afterwards)
 *   2. application format letterPreferences.applicationFormats[applicationId]
 *   3. global default     letterPreferences.template (+ standard settings)
 *
 * Client-safe (no Node imports). The CSS literals in render.ts are the
 * calibrated source for the browser; format.test.ts checks they agree with
 * TEMPLATE_SPECS so the DOCX and estimator read the same numbers.
 */
import { z } from "zod";

export const TEMPLATE_IDS = ["jakes", "modern", "classic", "minimal", "compact"] as const;
export type TemplateId = typeof TEMPLATE_IDS[number];
export const DEFAULT_TEMPLATE: TemplateId = "jakes";
export const isTemplate = (v: unknown): v is TemplateId => typeof v === "string" && (TEMPLATE_IDS as readonly string[]).includes(v);

export interface Margins { top: number; right: number; bottom: number; left: number }
export interface TemplateSpec {
  /** Page margins in inches. */
  resumeMarginsIn: Margins; letterMarginsIn: Margins;
  /** Bullet / body text size (pt) and its line height (multiple). */
  bodyPt: number; lineHeight: number;
  h1Pt: number; h2Pt: number; contactPt: number; subPt: number;
  /** Space above / below a section heading, above an entry, below a bullet (pt). */
  sectionGapPt: number; headingGapPt: number; entryGapPt: number; bulletGapPt: number;
  /** Entry indent from the left text edge (in); Word's bullet indent follows it. */
  indentIn: number;
  letterBodyPt: number; letterLineHeight: number;
  centredHeader: boolean;
}

const m = (top: number, right: number, bottom: number, left = right): Margins => ({ top, right, bottom, left });
export const TEMPLATE_SPECS: Record<TemplateId, TemplateSpec> = {
  jakes: { resumeMarginsIn: m(0.45, 0.5, 0.4), letterMarginsIn: m(0.9, 1, 0.9), bodyPt: 9.9, lineHeight: 1.22, h1Pt: 25, h2Pt: 12.4, contactPt: 9.6, subPt: 9.6, sectionGapPt: 7, headingGapPt: 3.5, entryGapPt: 2.5, bulletGapPt: 0.8, indentIn: 0.11, letterBodyPt: 11.5, letterLineHeight: 1.42, centredHeader: true },
  modern: { resumeMarginsIn: m(0.5, 0.55, 0.45), letterMarginsIn: m(0.9, 1, 0.9), bodyPt: 10, lineHeight: 1.27, h1Pt: 23, h2Pt: 11, contactPt: 9.5, subPt: 9.7, sectionGapPt: 9, headingGapPt: 3, entryGapPt: 3.5, bulletGapPt: 1, indentIn: 0, letterBodyPt: 11, letterLineHeight: 1.45, centredHeader: false },
  classic: { resumeMarginsIn: m(0.5, 0.6, 0.45), letterMarginsIn: m(0.9, 1, 0.9), bodyPt: 10.8, lineHeight: 1.2, h1Pt: 26, h2Pt: 12.6, contactPt: 10.4, subPt: 10.6, sectionGapPt: 8, headingGapPt: 2.5, entryGapPt: 3, bulletGapPt: 0.8, indentIn: 0, letterBodyPt: 12, letterLineHeight: 1.4, centredHeader: true },
  minimal: { resumeMarginsIn: m(0.5, 0.55, 0.45), letterMarginsIn: m(0.9, 1, 0.9), bodyPt: 9.9, lineHeight: 1.28, h1Pt: 22, h2Pt: 10.8, contactPt: 9.3, subPt: 9.5, sectionGapPt: 9, headingGapPt: 3.5, entryGapPt: 4, bulletGapPt: 1, indentIn: 0, letterBodyPt: 11, letterLineHeight: 1.45, centredHeader: false },
  compact: { resumeMarginsIn: m(0.38, 0.45, 0.35), letterMarginsIn: m(0.85, 0.95, 0.85), bodyPt: 9.5, lineHeight: 1.16, h1Pt: 20.5, h2Pt: 10.2, contactPt: 9.1, subPt: 9.2, sectionGapPt: 6, headingGapPt: 2.5, entryGapPt: 2.2, bulletGapPt: 0.6, indentIn: 0, letterBodyPt: 10.5, letterLineHeight: 1.38, centredHeader: true },
};

/**
 * Template capability contract (presentation layer). Composition reads capabilities from here, never template
 * constants, so a new template plugs in by declaring what it supports. Only "supported" templates are offered for
 * owner documents; the others are kept for older approvals ("legacy"). Typography and spacing stay in TEMPLATE_SPECS.
 */
export type TemplateSection = "summary" | "experience" | "projects" | "education" | "skills" | "awards";
export interface TemplateCapabilities {
  id: TemplateId;
  version: string;
  status: "supported" | "legacy";
  sections: readonly TemplateSection[];
  page: { size: "letter"; targets: readonly (1 | 2)[] };
  columns: 1;
  /** Reorders sections per job (sectionOrder). */
  sectionOrder: boolean;
  /** Can render a one-bullet project inline ("Title: text") when compactProjects is on. */
  inlineProjects: boolean;
  /** Layout is measured in Chromium from the same HTML that is printed (no estimation-only fitting). */
  measurement: "chromium";
  /** The only bounded owner adjustments (formatSchema); composition never changes them to fit a page. */
  adjustments: readonly ("density" | "fontScale" | "lineSpacing" | "sectionSpacing" | "bulletSpacing" | "marginScale")[];
  /** Overflow is resolved by content selection only. */
  overflow: "content-selection";
  /** Single text column, real text (no images or tables for content), standard section headings. */
  atsReadable: true;
  /** Composition profiles this template can present ("any": profiles only allocate bullets, which every template renders). */
  structureProfiles: "any" | readonly string[];
}
const BASE_CAPS = {
  sections: ["summary", "experience", "projects", "education", "skills", "awards"], page: { size: "letter", targets: [1, 2] }, columns: 1,
  sectionOrder: true, measurement: "chromium", adjustments: ["density", "fontScale", "lineSpacing", "sectionSpacing", "bulletSpacing", "marginScale"],
  overflow: "content-selection", atsReadable: true, structureProfiles: "any",
} as const;
export const TEMPLATE_CAPABILITIES: Record<TemplateId, TemplateCapabilities> = {
  jakes: { ...BASE_CAPS, id: "jakes", version: "jakes-1", status: "supported", inlineProjects: true },
  modern: { ...BASE_CAPS, id: "modern", version: "modern-1", status: "legacy", inlineProjects: true },
  classic: { ...BASE_CAPS, id: "classic", version: "classic-1", status: "legacy", inlineProjects: true },
  minimal: { ...BASE_CAPS, id: "minimal", version: "minimal-1", status: "legacy", inlineProjects: true },
  compact: { ...BASE_CAPS, id: "compact", version: "compact-1", status: "legacy", inlineProjects: true },
};

/**
 * Template part of review and critique cache keys. Bump a template's capability version whenever its rendered output
 * changes, so cached reviews of the old rendering go stale. A template's first version ("<id>-1") adds nothing, which keeps
 * every key written before 2026-12-13 byte-identical (no review is re-run because this tag was introduced).
 */
export function templateCacheTag(f: FormatSettings): string {
  const v = TEMPLATE_CAPABILITIES[f.template].version;
  return v === `${f.template}-1` ? formatKey(f) : `${formatKey(f)}@${v}`;
}

/** CSS margin shorthand from a spec (top right bottom left), in inches. */
export const marginCss = (mm: Margins, scale = 1) => [mm.top, mm.right, mm.bottom, mm.left].map((v) => `${+(v * scale).toFixed(3)}in`).join(" ");

// ---------------------------------------------------------------------------
// Format settings (bounded user controls; only template and density have UI in M13)
// ---------------------------------------------------------------------------

export const FORMAT_VERSION = 1;
export const DENSITY_SCALE = 0.94;
const bounded = (lo: number, hi: number) => z.number().min(lo).max(hi);
export const formatSchema = z.object({
  template: z.enum(TEMPLATE_IDS),
  /** "compact" = text and spacing scaled by DENSITY_SCALE (the former silent export fallback, now explicit). */
  density: z.enum(["standard", "compact"]).default("standard"),
  fontScale: bounded(0.9, 1.1).default(1),
  lineSpacing: bounded(0.9, 1.15).default(1),
  sectionSpacing: bounded(0.5, 1.5).default(1),
  bulletSpacing: bounded(0.5, 2).default(1),
  marginScale: bounded(0.8, 1.2).default(1),
  /** "full": every technology on an entry line (wraps if long). "fit": legacy single-line truncation (pre-M13 approvals). */
  technologies: z.enum(["full", "fit"]).default("full"),
  /** M18D.5: render single-bullet projects inline ("**Boardly:** ..."). */
  compactProjects: z.boolean().default(() => process.env.PROREZ_COMPACT_PROJECTS === "true"),
});
export type FormatSettings = z.infer<typeof formatSchema>;

export const defaultFormat = (template: TemplateId = DEFAULT_TEMPLATE): FormatSettings =>
  ({ template, density: "standard", fontScale: 1, lineSpacing: 1, sectionSpacing: 1, bulletSpacing: 1, marginScale: 1, technologies: "full", compactProjects: process.env.PROREZ_COMPACT_PROJECTS === "true" });

/** Validated settings, or the default for the template when the value is missing or invalid. */
export function parseFormat(v: unknown, fallbackTemplate: TemplateId = DEFAULT_TEMPLATE): FormatSettings {
  const r = formatSchema.safeParse(v);
  if (r.success) return r.data;
  const t = (v as { template?: unknown } | null)?.template;
  return defaultFormat(isTemplate(t) ? t : fallbackTemplate);
}

/** Stable identity of everything that changes the layout (cache keys, staleness, export dedupe). */
export function formatKey(f: FormatSettings): string {
  const d = defaultFormat(f.template);
  const parts: string[] = [f.template];
  if (f.density !== d.density) parts.push(`dense`);
  for (const k of ["fontScale", "lineSpacing", "sectionSpacing", "bulletSpacing", "marginScale"] as const) if (f[k] !== d[k]) parts.push(`${k}=${f[k]}`);
  if (f.technologies !== d.technologies) parts.push(`tech=${f.technologies}`);
  if (f.compactProjects) parts.push("compactProjects");
  return parts.join("|");
}
/** A template id (standard settings) or full format settings. */
export type Layout = TemplateId | FormatSettings;
export const toFormat = (l: Layout): FormatSettings => (typeof l === "string" ? defaultFormat(l) : l);
export const layoutKey = (l: Layout): string => formatKey(toFormat(l));
export const isDefaultLayout = (f: FormatSettings) => formatKey(f) === f.template;

/** Font-size multiplier (font scale × density). */
export const textScale = (f: Pick<FormatSettings, "fontScale" | "density">) => f.fontScale * (f.density === "compact" ? DENSITY_SCALE : 1);

export function describeFormat(f: FormatSettings): string {
  const bits: string[] = [];
  if (f.density === "compact") bits.push("compact text");
  if (f.fontScale !== 1) bits.push(`text ×${f.fontScale}`);
  if (f.lineSpacing !== 1) bits.push(`line spacing ×${f.lineSpacing}`);
  if (f.sectionSpacing !== 1) bits.push(`section spacing ×${f.sectionSpacing}`);
  if (f.bulletSpacing !== 1) bits.push(`bullet spacing ×${f.bulletSpacing}`);
  if (f.marginScale !== 1) bits.push(`margins ×${f.marginScale}`);
  if (f.technologies === "fit") bits.push("technologies truncated to one line (legacy)");
  if (f.compactProjects) bits.push("compact single-bullet projects");
  return bits.join(", ");
}

// ---------------------------------------------------------------------------
// Hierarchy
// ---------------------------------------------------------------------------

export interface FormatPreferences { template?: unknown; applicationFormats?: Record<string, unknown> }

/** Global default → application format. Versions add their own snapshot on approval (see snapshotFormat). */
export function resolveFormat(prefs: FormatPreferences | null | undefined, applicationId?: string | null): FormatSettings & { source: "application" | "default" } {
  const global = isTemplate(prefs?.template) ? prefs!.template : DEFAULT_TEMPLATE;
  const app = applicationId ? prefs?.applicationFormats?.[applicationId] : undefined;
  if (app) return { ...parseFormat(app, global), source: "application" };
  return { ...defaultFormat(global), source: "default" };
}

/** resolveFormat without the source tag (what gets stored and rendered). */
export function applicationFormat(prefs: FormatPreferences | null | undefined, applicationId?: string | null): FormatSettings {
  const r = resolveFormat(prefs, applicationId);
  return formatSchema.parse({ ...r, source: undefined });
}

/** The format a version is measured and exported with: its approval snapshot when approved, else the application format. */
export function versionFormat(prefs: FormatPreferences | null | undefined, applicationId: string | null | undefined, version: { approvedAt?: Date | string | null; approval?: unknown } | null): FormatSettings {
  const app = applicationFormat(prefs, applicationId);
  return version?.approvedAt ? approvedFormat(version.approval, app) : app;
}

/** The format an approved version is exported with: its snapshot, or for pre-M13 approvals the legacy layout. */
export function approvedFormat(approval: unknown, current: FormatSettings): FormatSettings {
  const snap = (approval as { format?: unknown } | null)?.format;
  if (snap) return parseFormat(snap, current.template);
  // Approved before format snapshots existed: keep the then-current layout behaviour (single-line technologies).
  return { ...current, technologies: "fit" };
}
