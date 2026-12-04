import { describe, expect, it } from "vitest";
import { baseResume } from "./master";
import { evidenceBlock, tailorPrompt } from "./proposals";
import { dealias, planFromItems, toStoredRecommendations } from "./recommendations";
import { sampleEvidence } from "./test-fixtures";

const ev = sampleEvidence();
const current = baseResume(ev, []);
const block = evidenceBlock(ev);
const a = (id: string) => block.aliases.toAlias.get(id)!;
const job = { id: "j", company: "Acme", title: "Data Intern", locations: "", description: "Python and PostgreSQL.", responsibilities: [], qualifications: [], hash: "h", postingUrl: null } as never;
const rec = (target: string, extra: Partial<{ evidence: string[] }> = {}) => ({ title: `Fix ${target}`, severity: "high" as const, target, problem: "Weak.", fix: "Lead with the 15 seconds result.", evidence: extra.evidence ?? [] });

describe("GPT-6 Luna recommended fixes", () => {
  it("maps targets to scopes and editor sections, and evidence aliases to ids", () => {
    const job1 = current.entries.find((e) => e.section === "experience")!;
    const edu = current.entries.find((e) => e.section === "education")!;
    const out = toStoredRecommendations({ recommendations: [rec("summary"), rec("skills"), rec("order"), rec(a(job1.experienceId), { evidence: [a("a1000000-0000-0000-0000-000000000001")] }), rec(a(edu.experienceId)), rec("E99")], gaps: [{ requirement: "Kubernetes", note: "" }] }, current, block.aliases, ev);
    expect(out.recommendations.map((r) => [r.scope, r.editorSection])).toEqual([
      ["summary", "summary"], ["skills", "skills"], ["all", "formatting"], [`entry:${job1.experienceId}`, "experience"], ["all", "education"], ["all", "experience"],
    ]);
    expect(out.recommendations[3].sectionLabel).toBe(job1.title);
    expect(out.recommendations[3].planItem).toEqual({ target: `entry:${job1.experienceId}`, action: "rewrite", directive: "Lead with the 15 seconds result.", evidenceIds: ["a1000000-0000-0000-0000-000000000001"] });
    expect(new Set(out.recommendations.map((r) => r.key)).size).toBeLessThan(out.recommendations.length + 1);
    expect(out.gaps).toHaveLength(1);
  });

  it("never scopes an AI edit to a locked entry", () => {
    const locked = { ...current, entries: current.entries.map((e) => (e.section === "experience" ? { ...e, locked: true } : e)) };
    const id = locked.entries.find((e) => e.section === "experience")!.experienceId;
    expect(toStoredRecommendations({ recommendations: [rec(a(id))], gaps: [] }, locked, block.aliases, ev).recommendations[0].scope).toBe("all");
  });

  it("re-aliases stored plan items against a new evidence block and drops unknown entries", () => {
    const id = current.entries.find((e) => e.section === "experience")!.experienceId;
    const plan = planFromItems([
      { target: `entry:${id}`, action: "rewrite", directive: "Lead with the metric.", evidenceIds: ["a1000000-0000-0000-0000-000000000001", "gone"] },
      { target: "entry:00000000-0000-0000-0000-000000000000", action: "rewrite", directive: "x", evidenceIds: [] },
      { target: "skills", action: "rewrite", directive: "Python first.", evidenceIds: [] },
    ], block.aliases);
    expect(plan.edits).toEqual([
      { target: a(id), action: "rewrite", directive: "Lead with the metric.", evidence: [a("a1000000-0000-0000-0000-000000000001")] },
      { target: "skills", action: "rewrite", directive: "Python first.", evidence: [] },
    ]);
  });

  it("asks for a review, not text, and passes the rule-based findings", () => {
    const { prompt } = tailorPrompt({ evidence: ev, job, current, scope: "all", mode: "recommend", findings: ["Writing quality: 4 of 19 bullets cite numbers"] });
    expect(prompt).toMatch(/Do NOT write any résumé text/);
    expect(prompt).toMatch(/<automatic_checks>\n- Writing quality: 4 of 19 bullets cite numbers\n<\/automatic_checks>/);
  });
});

describe("readable recommendation text", () => {
  it("replaces prompt aliases with titles and short quotes, and drops 'Cite …' asides", () => {
    const e = a("e1000000-0000-0000-0000-000000000001"), acc = a("a1000000-0000-0000-0000-000000000001");
    expect(dealias(`Open ${e} with its measured result. Cite ${e}, ${acc}, and ${a("a1000000-0000-0000-0000-000000000002")}.`, block.aliases, ev))
      .toBe("Open Software Developer Intern with its measured result.");
    expect(dealias(`Keep ${acc} first.`, block.aliases, ev)).toBe("Keep “Cut report generation time from 2 minutes to…” first.");
    expect(dealias("Unknown A999 stays.", block.aliases, ev)).toBe("Unknown A999 stays.");
  });
});
