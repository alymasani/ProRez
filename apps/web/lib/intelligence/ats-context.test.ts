import { describe, expect, it } from "vitest";
import type { ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import { sampleEvidence } from "../studio/test-fixtures";
import { contentHash } from "../studio/content";
import { atsCompatibility } from "./ats-engine";
import { containsTerm, contextualAts, contextKey, interpretationKey, validateContext, type AtsContext, type AtsContextOutput } from "./ats-context";
import { ATS_CONTEXT_RUBRIC } from "./config";

const ev = sampleEvidence();
const A1 = "a1000000-0000-0000-0000-000000000001", A2 = "a1000000-0000-0000-0000-000000000002", A4 = "a1000000-0000-0000-0000-000000000004";
const E1 = "e1000000-0000-0000-0000-000000000001", E2 = "e1000000-0000-0000-0000-000000000002";
const toId = new Map([["A1", A1], ["A2", A2], ["A4", A4], ["E1", E1], ["E2", E2]]);
const POSTING = `Software Developer (Data Platform)
Required: Python for ETL pipelines. Experience with PostgreSQL or MySQL. Bachelor's degree in Computer Science or related field. Experience with Kubernetes.
Nice to have: Flurbo (our internal workflow engine). React. Java.`;

const req = (o: Partial<AtsContextOutput["requirements"][number]> & { id: string; text: string }): AtsContextOutput["requirements"][number] => ({
  importance: "mandatory", kind: "technology", terms: [], alternatives: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null, ...o,
});
const raw: AtsContextOutput = {
  roleSummary: "Data platform developer",
  requirements: [
    req({ id: "R1", text: "Python for ETL pipelines", terms: ["Python", "ETL"], matches: [{ evidence: "A1", level: "direct", explanation: "Rewrote Python ETL jobs", confidence: 0.9 }] }),
    req({ id: "R2", text: "Experience with PostgreSQL or MySQL", alternatives: [["PostgreSQL", "MySQL"]], matches: [{ evidence: "A2", level: "direct", explanation: "Dashboards on PostgreSQL", confidence: 0.9 }] }),
    req({ id: "R3", text: "Bachelor's degree in Computer Science or related field", kind: "education", terms: ["Computer Science"], matches: [{ evidence: "E2", level: "transferable", explanation: "course project", confidence: 0.4 }] }),
    req({ id: "R4", text: "Experience with Kubernetes", terms: ["Kubernetes"], matches: [{ evidence: "A4", level: "transferable", explanation: "service deployment", confidence: 0.3 }], gap: "No Kubernetes in the records" }),
    req({ id: "R5", text: "Flurbo (our internal workflow engine)", importance: "preferred", terms: ["Flurbo"], known: false, uncertainty: "Internal tool; unknown" }),
    req({ id: "R6", text: "React", importance: "preferred", terms: ["React"], matches: [{ evidence: "S:React", level: "direct", explanation: "claimed skill", confidence: 0.6 }, { evidence: "A4", level: "direct", explanation: "React dashboard", confidence: 0.9 }] }),
    req({ id: "R7", text: "Java", importance: "preferred", terms: ["Java"], matches: [{ evidence: "A4", level: "direct", explanation: "misread", confidence: 0.5 }, { evidence: "A99", level: "direct", explanation: "hallucinated alias", confidence: 0.9 }] }),
    req({ id: "R8", text: "Deep expertise in quantum annealing hardware", importance: "preferred", terms: ["quantum annealing"] }),
  ],
};

function ctx(): AtsContext {
  const v = validateContext(raw, { posting: POSTING, toId, evidence: ev });
  const ik = interpretationKey({ userId: ev.userId, jobHash: "j", model: { provider: "codex", model: "m", effort: "medium" } });
  return { version: "ats-context-v1", interpretationKey: ik, key: contextKey(ik, ev.hash), model: { provider: "codex", model: "m", effort: "medium", label: "m (medium)" }, ...v, reusedInterpretation: false, createdAt: "2026-12-04T00:00:00Z" };
}
const job = { description: POSTING, qualifications: [], company: "Example", postingUrl: "", hash: "j" };
const resume = (): ResumeContent => baseResume(ev, []);
const run = (content: ResumeContent, file: { text: string } | null = null) =>
  contextualAts({ content, documentHash: contentHash(content), job, evidence: ev, file: file ? { basis: "rendered_file", text: file.text, pages: 1, checks: [] } : null }, ctx());

describe("M13A validation of the model's interpretation", () => {
  const c = ctx();
  const r = (id: string) => c.requirements.find((x) => x.id === id)!;

  it("drops unknown evidence aliases and terms that are not in the posting", () => {
    expect(r("R7").matches.map((m) => m.ref.id)).toEqual([A4]);
    expect(c.validation.droppedMatches).toBeGreaterThanOrEqual(2); // A99 + transferable on a credential
  });
  it("downgrades a 'direct' match whose evidence lacks the posting term (misleading similarity: Java vs a React/C++ project)", () => {
    expect(r("R7").matches[0]).toMatchObject({ level: "contextual", downgraded: expect.stringContaining("literally") });
    expect(r("R1").matches[0].level).toBe("direct");
  });
  it("treats a claimed skill alone as a mention, never proficiency", () => {
    expect(r("R6").matches.find((m) => m.ref.type === "skill")?.level).toBe("mention_only");
  });
  it("never accepts transferable evidence for a credential", () => {
    expect(r("R3").matches).toEqual([]);
  });
  it("keeps unknown technologies explicit and marks ungrounded requirements", () => {
    expect(r("R5")).toMatchObject({ known: false, grounded: true, terms: ["Flurbo"] });
    expect(r("R8").grounded).toBe(false);
    expect(r("R8").terms).toEqual([]);
  });
  it("matches literal terms on word boundaries (C++ and Node.js survive; Java is not JavaScript)", () => {
    expect(containsTerm("Built a C++ service", "C++")).toBe(true);
    expect(containsTerm("Wrote JavaScript", "Java")).toBe(false);
    expect(containsTerm("Node.js APIs", "node.js")).toBe(true);
  });
});

describe("M13A deterministic scoring with the evidence boundary", () => {
  it("uses the contextual rubric weights and labels every category", () => {
    const rep = run(resume());
    expect(rep.rubric.id).toBe(ATS_CONTEXT_RUBRIC.id);
    expect(Object.values(rep.categories).reduce((s, c) => s + c.weight, 0)).toBe(100);
    expect(rep.categories.experienceEducation.weight).toBe(0);
    expect(rep.contextual.unknownTechnologies).toContain("Flurbo");
    expect(rep.contextual.ungrounded).toHaveLength(1);
  });

  it("alternatives: either term satisfies the requirement once", () => {
    const rep = run(resume());
    expect(rep.mandatory.find((q) => q.id === "R2")?.status).toBe("satisfied");
  });

  it("transferable experience never satisfies a mandatory requirement; the gap stays explicit", () => {
    const rep = run(resume());
    const k8s = rep.mandatory.find((q) => q.id === "R4")!;
    expect(k8s.status === "unsupported" || k8s.status === "not_demonstrated").toBe(true);
    expect(rep.findings.some((f) => f.requirementId === "R4" && f.area === "mandatory")).toBe(true);
  });

  it("master-only evidence produces a recommendation and no credit", () => {
    const r = resume();
    const without: ResumeContent = { ...r, entries: r.entries.map((e) => ({ ...e, bullets: e.bullets.filter((b) => !b.sourceIds.includes(A1)) })) };
    const before = run(r), after = run(without);
    expect(after.mandatory.find((q) => q.id === "R1")?.status).toBe("not_demonstrated");
    expect(after.missingSupported.map((q) => q.id)).toContain("R1");
    expect(after.categories.mandatory.score!).toBeLessThan(before.categories.mandatory.score!);
  });

  it("credits only what the rendered file shows: hidden content earns nothing and is reported", () => {
    const r = resume();
    const bullet = r.entries.flatMap((e) => e.bullets).find((b) => b.sourceIds.includes(A1))!;
    const full = [r.header.name, ...r.entries.flatMap((e) => [e.title, e.organization, ...e.bullets.map((b) => b.text)]), ...r.skills.flatMap((g) => g.items)].join("\n");
    const shown = run(r, { text: full });
    const hidden = run(r, { text: full.replace(bullet.text, "") });
    expect(shown.mandatory.find((q) => q.id === "R1")?.status).toBe("satisfied");
    expect(hidden.mandatory.find((q) => q.id === "R1")?.status).not.toBe("satisfied");
    expect(hidden.findings.some((f) => f.title.includes("not in the rendered file"))).toBe(true);
  });

  it("terminology counts exact posting words in the readable text, not repetition", () => {
    const r = resume();
    const a = run(r);
    const stuffed: ResumeContent = { ...r, summary: { ...r.summary, text: `${r.summary.text} Python Python Python Python ETL ETL` } };
    expect(run(stuffed).categories.terminology.score).toBe(a.categories.terminology.score);
  });

  it("never equals the v1 rubric (scores are not comparable)", () => {
    const r = resume();
    const v1 = atsCompatibility({ content: r, documentHash: contentHash(r), job, evidence: ev });
    expect(v1.rubric.id).not.toBe(run(r).rubric.id);
    expect(v1.categories.terminology.weight).toBe(0);
  });

  it("evidence-only change keeps the interpretation key and changes the relationship key", () => {
    const m = { provider: "codex" as const, model: "m", effort: "medium" as const };
    const ik = interpretationKey({ userId: "u", jobHash: "j", model: m });
    expect(interpretationKey({ userId: "u", jobHash: "j", model: m })).toBe(ik);
    expect(contextKey(ik, "e1")).not.toBe(contextKey(ik, "e2"));
    expect(interpretationKey({ userId: "u2", jobHash: "j", model: m })).not.toBe(ik);
  });
});
