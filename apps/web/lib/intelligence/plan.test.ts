import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import { defaultFormat } from "../studio/format";
import { baseResume } from "../studio/master";
import { largeEvidence, sampleEvidence } from "../studio/test-fixtures";
import type { AtsContext } from "./ats-context";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { evidenceInventory, evidenceStrength, planLines, planResume, retentionLedger } from "./plan";

const job = { id: "j", title: "Backend Engineer", company: "Example", description: "Required: Python, ETL pipelines, PostgreSQL. Preferred: React dashboards.", responsibilities: [], qualifications: [], postingUrl: "", hash: "jh" } as never;
const layout = defaultFormat("jakes");

function setup(evidence = largeEvidence(), context: AtsContext | null = null) {
  const pack = evidencePack(evidence, interpretJob(job), "Python ETL PostgreSQL React", { pageLimit: 1 });
  const items = evidenceInventory({ evidence, ranked: pack.ranked, aliases: pack.aliases, context, layout });
  return { evidence, pack, items, base: baseResume(evidence, []) };
}

describe("M13B evidence inventory and plan", () => {
  it("scores measurable results above vague statements", () => {
    expect(evidenceStrength("Cut report generation from 2 minutes to 15 seconds by rewriting Python ETL jobs", ["Python"])).toBeGreaterThan(evidenceStrength("Helped with various tasks", []));
  });

  it("fills the estimated capacity without per-section quotas; projects compete with jobs", () => {
    const { items, base } = setup();
    const plan = planResume(items, base, layout, 0.91);
    const cost = plan.selected.reduce((s, i) => s + i.lineCost, 0);
    expect(cost).toBeLessThanOrEqual(plan.capacityLines);
    expect(plan.selected.length).toBeGreaterThan(4);
    expect(plan.optional.length).toBeGreaterThan(0); // overflow candidates exist: the large record does not fit
    const kinds = new Set(plan.selected.map((i) => i.kind));
    expect(kinds.has("employment")).toBe(true);
    // No rigid quota: the highest-scored item is always planned whatever its kind.
    expect(plan.selected[0].id).toBe(items.find((i) => i.alias && i.relevance >= 0.25)!.id);
  });

  it("insufficient evidence: everything relevant is planned and nothing is invented to fill the page", () => {
    const { items, base } = setup(sampleEvidence());
    const plan = planResume(items, base, layout, 0.91);
    expect(plan.optional).toHaveLength(0);
    expect(plan.selected.length + plan.notRelevant.length).toBe(items.length);
    expect(items.every((i) => i.text.length > 0)).toBe(true);
  });

  it("contextual matches raise relevance (mandatory direct > preferred mention)", () => {
    const ev = sampleEvidence();
    const ctx = {
      requirements: [
        { id: "R1", text: "Python ETL", importance: "mandatory", kind: "technology", terms: ["Python"], alternatives: [], years: null, known: true, grounded: true, gap: null, uncertainty: null, action: null,
          matches: [{ ref: { type: "accomplishment", id: "a1000000-0000-0000-0000-000000000001", label: "", text: "" }, level: "direct", explanation: "", confidence: 0.9 }] },
        { id: "R2", text: "React", importance: "preferred", kind: "technology", terms: ["React"], alternatives: [], years: null, known: true, grounded: true, gap: null, uncertainty: null, action: null,
          matches: [{ ref: { type: "accomplishment", id: "a1000000-0000-0000-0000-000000000004", label: "", text: "" }, level: "mention_only", explanation: "", confidence: 0.5 }] },
      ],
    } as unknown as AtsContext;
    const { items } = setup(ev, ctx);
    const a1 = items.find((i) => i.id === "a1000000-0000-0000-0000-000000000001")!, a4 = items.find((i) => i.id === "a1000000-0000-0000-0000-000000000004")!;
    expect(a1.supports[0]).toMatchObject({ requirement: "R1", level: "direct" });
    expect(a1.relevance).toBeGreaterThan(a4.relevance);
  });

  it("plan lines cite aliases, line costs and metrics to keep", () => {
    const { items, base } = setup();
    const lines = planLines(planResume(items, base, layout, 0.91));
    expect(lines[0]).toContain("capacity");
    expect(lines.some((l) => /^- A\d+/.test(l))).toBe(true);
    expect(lines.some((l) => l.startsWith("Keep the measured results"))).toBe(true);
  });
});

describe("M13B retention ledger", () => {
  it("classifies included, omitted for space or relevance, and lost in revision or rendering", () => {
    const { items, base } = setup();
    const plan = planResume(items, base, layout, 0.91);
    const [p1, p2, p3] = plan.selected;
    const bullet = (id: string, text: string) => ({ id: `b-${id}`, text, sourceIds: [id], origin: "ai" as const });
    const entry = base.entries.find((e) => e.section === "experience")!;
    const mk = (bs: ReturnType<typeof bullet>[]): ResumeContent => ({ ...base, entries: [{ ...entry, bullets: bs }] });
    const first = mk([bullet(p1.id, p1.text), bullet(p2.id, p2.text), bullet(p3.id, p3.text)]);
    const final = mk([bullet(p1.id, p1.text), bullet(p3.id, "Hidden from the render entirely")]);
    const ledger = retentionLedger({ plan, first, final, renderedText: `${p1.text}` });
    const status = (id: string) => ledger.entries.find((e) => e.id === id)?.status;
    expect(status(p1.id)).toBe("included");
    expect(status(p2.id)).toBe("lost_in_revision");
    expect(status(p3.id)).toBe("lost_in_rendering");
    expect(ledger.counts.omitted_space).toBe(plan.selected.length - 3 + plan.optional.length);
    expect(ledger.counts.omitted_relevance).toBe(plan.notRelevant.length);
    expect(ledger.counts.inventory).toBe(items.length);
    if (p2.hasMetric) expect(ledger.strongDropped).toContain(p2.alias);
  });
});
