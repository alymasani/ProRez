import { describe, expect, it } from "vitest";
import { buildDocx } from "./docx";
import { estimateHeight, estimatePages, pageBudget } from "./fit";
import {
  applicationFormat, approvedFormat, defaultFormat, formatKey, parseFormat, resolveFormat, TEMPLATE_CAPABILITIES, TEMPLATE_SPECS, templateCacheTag, versionFormat, type FormatSettings,
} from "./format";
import { baseResume } from "./master";
import { blocksToHtml, hiddenTechnologies, resumeBlocks, TEMPLATE_IDS, TEMPLATES, type TemplateId } from "./render";
import { largeEvidence, sampleEvidence } from "./test-fixtures";

const inches = (css: string) => css.trim().split(/\s+/).map((v) => parseFloat(v));
const expand = (v: number[]) => [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];

describe("M13D shared template specification", () => {
  it.each(TEMPLATE_IDS)("%s: CSS literals in render.ts agree with TEMPLATE_SPECS", (t) => {
    const spec = TEMPLATE_SPECS[t];
    const css = TEMPLATES[t].resumeCss((n) => `${n}pt`);
    expect(expand(inches(TEMPLATES[t].margins.resume))).toEqual([spec.resumeMarginsIn.top, spec.resumeMarginsIn.right, spec.resumeMarginsIn.bottom, spec.resumeMarginsIn.left]);
    expect(expand(inches(TEMPLATES[t].margins.letter))).toEqual([spec.letterMarginsIn.top, spec.letterMarginsIn.right, spec.letterMarginsIn.bottom, spec.letterMarginsIn.left]);
    expect(css).toContain(`li{font-size:${spec.bodyPt}pt;line-height:${spec.lineHeight}`);
    expect(css).toMatch(new RegExp(`h1\\{font-size:${spec.h1Pt}pt`));
    expect(css).toMatch(new RegExp(`h2\\{[^}]*font-size:${spec.h2Pt}pt`));
    expect(css).toContain(`margin:${spec.sectionGapPt}pt 0 ${spec.headingGapPt}pt`);
    expect(css).toMatch(new RegExp(`margin:0 0 ${spec.bulletGapPt}pt`));
    expect(TEMPLATES[t].letterCss).toContain(`body{font-size:${spec.letterBodyPt}pt;line-height:${spec.letterLineHeight}`);
  });

  it("DOCX uses each template's own margins and text size (no shared Word layout)", async () => {
    const r = baseResume(sampleEvidence(), []);
    const blocks = resumeBlocks(r);
    const { default: JSZip } = await import("jszip");
    const xml = async (t: TemplateId) => (await (await JSZip.loadAsync(buildDocx(blocks, { title: "x", author: "x", kind: "resume", template: t }))).file("word/document.xml")!.async("string"));
    const margins = await Promise.all(TEMPLATE_IDS.map(async (t) => (await xml(t)).match(/<w:pgMar[^>]*>/)?.[0]));
    expect(new Set(margins).size).toBeGreaterThan(2);
    const jakes = await xml("jakes"), compact = await xml("compact");
    const twips = (s: string) => Number(s.match(/w:top="(\d+)"/)?.[1]);
    expect(twips(jakes)).toBe(Math.round(TEMPLATE_SPECS.jakes.resumeMarginsIn.top * 1440));
    expect(twips(compact)).toBe(Math.round(TEMPLATE_SPECS.compact.resumeMarginsIn.top * 1440));
  });
});

describe("M13D format settings", () => {
  it("formatKey is the template id for standard settings and names every deviation", () => {
    expect(formatKey(defaultFormat("jakes"))).toBe("jakes");
    // Review cache keys: a template's first capability version adds nothing (existing keys unchanged); a bump does.
    expect(templateCacheTag(defaultFormat("jakes"))).toBe("jakes");
    const caps = TEMPLATE_CAPABILITIES.jakes;
    (TEMPLATE_CAPABILITIES as Record<string, typeof caps>).jakes = { ...caps, version: "jakes-2" };
    try { expect(templateCacheTag(defaultFormat("jakes"))).toBe("jakes@jakes-2"); } finally { (TEMPLATE_CAPABILITIES as Record<string, typeof caps>).jakes = caps; }
    expect(formatKey({ ...defaultFormat("modern"), density: "compact" })).toBe("modern|dense");
    expect(formatKey({ ...defaultFormat("jakes"), technologies: "fit", marginScale: 0.9 })).toBe("jakes|marginScale=0.9|tech=fit");
  });

  it("rejects out-of-range controls (bounded settings)", () => {
    expect(parseFormat({ template: "jakes", fontScale: 0.5 })).toEqual(defaultFormat("jakes"));
    expect(parseFormat({ template: "nope" }, "classic").template).toBe("classic");
  });

  it("hierarchy: global default → application format → approved snapshot", () => {
    const prefs = { template: "classic", applicationFormats: { a1: { template: "modern", density: "compact" } } };
    expect(resolveFormat(prefs, "a2")).toMatchObject({ template: "classic", density: "standard", source: "default" });
    expect(resolveFormat(prefs, "a1")).toMatchObject({ template: "modern", density: "compact", source: "application" });
    expect(applicationFormat(prefs, "a1")).not.toHaveProperty("source");
    const snapshot: FormatSettings = defaultFormat("minimal");
    expect(versionFormat(prefs, "a1", { approvedAt: new Date(), approval: { format: snapshot } })).toEqual(snapshot);
    expect(versionFormat(prefs, "a1", { approvedAt: null, approval: null }).template).toBe("modern");
    // Approved before snapshots existed: the then-current single-line technologies layout.
    expect(approvedFormat({ confirmed: [] }, defaultFormat("jakes")).technologies).toBe("fit");
  });

  it("switching template or density never changes résumé content", () => {
    const r = baseResume(largeEvidence(), []);
    const before = JSON.stringify(r);
    for (const t of TEMPLATE_IDS) for (const density of ["standard", "compact"] as const) {
      blocksToHtml(resumeBlocks(r), { title: "x", kind: "resume", format: { ...defaultFormat(t), density } });
      estimatePages(r, { ...defaultFormat(t), density });
    }
    expect(JSON.stringify(r)).toBe(before);
  });

  it("an approved format renders identically every time (reproducible export input)", () => {
    const r = baseResume(sampleEvidence(), []);
    const snap = approvedFormat({ format: { ...defaultFormat("compact"), density: "compact" } }, defaultFormat("jakes"));
    const html = () => blocksToHtml(resumeBlocks(r, { technologies: snap.technologies }), { title: "x", kind: "resume", format: snap });
    expect(html()).toBe(html());
    expect(html()).not.toBe(blocksToHtml(resumeBlocks(r), { title: "x", kind: "resume", template: "compact" }));
  });

  it("compact density is explicit in the rendered CSS and in the estimate", () => {
    const r = baseResume(largeEvidence(), []);
    const std = defaultFormat("jakes"), dense: FormatSettings = { ...std, density: "compact" };
    const a = blocksToHtml(resumeBlocks(r), { title: "x", kind: "resume", format: std });
    const b = blocksToHtml(resumeBlocks(r), { title: "x", kind: "resume", format: dense });
    expect(a).not.toBe(b);
    // Legacy dense flag and the explicit format agree.
    expect(blocksToHtml(resumeBlocks(r), { title: "x", kind: "resume", template: "jakes", dense: true })).toBe(b);
    expect(estimateHeight(r, dense)).toBeLessThan(estimateHeight(r, std));
    expect(pageBudget(1, { ...std, marginScale: 0.8 })).toBeGreaterThan(pageBudget(1, std));
  });
});

describe("M13D technologies are never silently truncated", () => {
  it("full mode keeps every technology; fit mode reports what it hides", () => {
    const r = baseResume(sampleEvidence(), []);
    const long = "Python, TypeScript, Go, Rust, Kubernetes, Terraform, PostgreSQL, Redis, Kafka, Airflow, Spark, Databricks, Snowflake, dbt, gRPC";
    r.entries[0] = { ...r.entries[0], technologies: long };
    const text = (mode: "full" | "fit") => JSON.stringify(resumeBlocks(r, { technologies: mode }));
    for (const t of long.split(", ")) expect(text("full")).toContain(t);
    const hidden = hiddenTechnologies(r);
    expect(hidden.length).toBeGreaterThan(0);
    for (const h of hidden.flatMap((x) => x.hidden)) expect(text("fit")).not.toContain(`, ${h}`);
    // Wrapped technology lines cost height in the estimate.
    expect(estimateHeight(r, defaultFormat("jakes"))).toBeGreaterThan(estimateHeight(r, { ...defaultFormat("jakes"), technologies: "fit" }));
  });
});
