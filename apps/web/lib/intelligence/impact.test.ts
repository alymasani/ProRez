import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import { defaultFormat } from "../studio/format";
import { baseResume } from "../studio/master";
import { largeEvidence, sampleEvidence } from "../studio/test-fixtures";
import { assessCandidate } from "./impact";

const job = { description: "Required: Python ETL pipelines and PostgreSQL. Preferred: React dashboards.", qualifications: [], company: "Example", postingUrl: "", hash: "jh" };
const layout = defaultFormat("jakes");
const ev = sampleEvidence();
const base = () => baseResume(ev, []);
const run = (before: ResumeContent, after: ResumeContent, evidence = ev) => assessCandidate({ before, after, evidence, job, context: null, layout });
const mapBullets = (c: ResumeContent, f: (t: string) => string | null): ResumeContent => ({
  ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.flatMap((b) => { const t = f(b.text); return t === null ? [] : [{ ...b, text: t }]; }) })),
});

describe("M13E pre-application candidate validation", () => {
  it("an unchanged candidate has no regressions", () => {
    const r = run(base(), base());
    expect(r.regressions).toEqual([]);
    expect(r.material).toBe(false);
    expect(r.basis).toBe("predicted_structured_content");
  });

  it("removing an accomplishment with a measured result is a material regression", () => {
    const b = base();
    const r = run(b, mapBullets(b, (t) => (t.includes("15 seconds") ? null : t)));
    expect(r.lostAccomplishments.some((x) => x.strong)).toBe(true);
    expect(r.regressions.find((x) => x.id === "accomplishments")?.severity).toBe("material");
    expect(r.material).toBe(true);
  });

  it("a rewrite that drops the number from the same evidence is caught", () => {
    const b = base();
    const r = run(b, mapBullets(b, (t) => t.replace("from 2 minutes to 15 seconds", "significantly")));
    expect(r.lostMetrics.length).toBeGreaterThan(0);
    expect(r.regressions.some((x) => x.id === "metrics")).toBe(true);
  });

  it("removing a posting term is reported, with the predicted ATS change", () => {
    const b = base();
    const stripped = mapBullets(b, (t) => t.replace(/PostgreSQL/g, "a database"));
    const r = run(b, { ...stripped, entries: stripped.entries.map((e) => ({ ...e, technologies: (e.technologies ?? "").replace(/,?\s*PostgreSQL/g, "") })), skills: b.skills.map((g) => ({ ...g, items: g.items.filter((i) => i !== "PostgreSQL") })) });
    expect(r.removedTerms.length + (r.ats.delta !== null && r.ats.delta < 0 ? 1 : 0)).toBeGreaterThan(0);
    expect(r.ats.rubric).toBe("ats-compat-v1");
  });

  it("predicts overflow when the candidate runs past the page target", () => {
    const big = largeEvidence();
    const b = baseResume(big, []);
    const long = { ...b, entries: b.entries.map((e) => ({ ...e, bullets: [...e.bullets, ...e.bullets.map((x) => ({ ...x, id: `${x.id}-dup` }))] })) };
    const r = run(b, long, big);
    expect(r.pages.after).toBeGreaterThan(r.pages.target);
    expect(r.regressions.find((x) => x.id === "overflow")?.severity).toBe("material");
  });

  it("a decrease is not automatically a rejection: small changes are minor", () => {
    const b = base();
    const r = run(b, mapBullets(b, (t) => (t.startsWith("Built Power BI") ? "Built Power BI dashboards on PostgreSQL data used by 3 teams across finance" : t)));
    expect(r.regressions.every((x) => x.severity === "minor")).toBe(true);
  });
});
