import { describe, expect, it } from "vitest";
import { contentHash, type LetterContent, type ResumeContent } from "../studio/content";
import { baseResume } from "../studio/master";
import type { JobContext } from "../studio/proposals";
import type { GenerateRequest, StudioProvider } from "../studio/providers";
import { sampleEvidence } from "../studio/test-fixtures";
import { benchmarkEvidence } from "../studio/benchmark-fixtures";
import { localAlignment } from "../studio/alignment";
import { atsCompatibility, rescoredAts } from "./ats-engine";
import { cacheKey } from "./cache";
import { HIRING_CATEGORIES, intelConfigFromEnv, levelScore, modelFor } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob } from "./job";
import { letterChecks, letterScore, toLetterReview } from "./letter";
import { applyLetterOperations, applyOperations, applyRecommendations, findConflicts, splitSentences, type ResumeOp } from "./operations";
import { runGeneration, runResumeReview } from "./pipeline";
import { resumeForReview, reviewOutputSchema, type ReviewOutput } from "./prompts";
import { hiringScore, layoutMetrics, toOperation, unifyRecommendations } from "./review";
import { overallScore, readiness } from "./scoring";

const job = (description: string, over: Partial<JobContext> = {}): JobContext => ({
  id: "job-1", title: "Software Developer Intern", company: "Acme Robotics", description, responsibilities: [], qualifications: [], postingUrl: null, hash: "jobhash1", locations: "Calgary, AB", ...over,
});
const JD = `About the role
You will build backend services and dashboards.
Requirements:
- Bachelor's or Master's degree in Computer Science, Software Engineering or a related field
- Proficiency in one or more programming languages such as Python, Java, or Kotlin
- Experience with SQL databases such as PostgreSQL or MySQL
Nice to have:
- AWS experience is an asset
- Experience with Docker`;

function resume(e = sampleEvidence(), description = JD): ResumeContent {
  return baseResume(e, interpretJob(job(description)).concepts, 1);
}

describe("job interpretation", () => {
  it("keeps alternatives, examples, conjunctions and preferred items distinct", () => {
    const i = interpretJob(job(`Requirements:\n- Python and SQL\n- Java or Kotlin\n- Languages such as Go, Rust or C++\n- Bachelor's or Master's degree in Computer Science\nPreferred:\n- AWS experience`));
    const by = (t: string) => i.requirements.find((r) => r.text.includes(t))!;
    expect(by("Python and SQL").relation).toBe("all_of");
    expect(by("Java or Kotlin").relation).toBe("any_of");
    expect(by("such as Go").relation).toBe("examples");
    expect(by("Bachelor").degreeLevel).toBe("bachelor");
    expect(by("AWS").importance).toBe("preferred");
  });
  it("detects role family and seniority", () => {
    expect(interpretJob(job("firmware on STM32 microcontrollers", { title: "Embedded Software Co-op" }))).toMatchObject({ roleFamily: "embedded", seniority: "coop" });
    expect(interpretJob(job("5+ years building distributed APIs", { title: "Senior Backend Engineer" }))).toMatchObject({ roleFamily: "backend", seniority: "senior" });
  });
  it("seniority: an incidental 'internship' in qualifications never makes a professional role an internship (Affirm)", () => {
    const s = (title: string, d: string) => interpretJob(job(d, { title })).seniority;
    expect(s("Software Engineer I, Backend", "What we look for\n- You have previous work or internship experience designing and launching backend systems")).toBe("new_grad");
    expect(s("Software Engineer", "You have previous work or internship experience with APIs.")).toBe("new_grad");
    expect(s("Software Engineering Intern", "Join us for a 16-month placement building APIs.")).toBe("intern");
    expect(s("Software Engineer", "This internship runs for 4 months over the summer.")).toBe("intern");
    expect(s("Software Engineer", "Our Summer 2027 internship program places students on product teams.")).toBe("intern");
    expect(s("Junior Software Engineer", "Internship experience is a plus.")).toBe("junior");
    expect(s("New Graduate Software Engineer", "Prior internship experience preferred.")).toBe("new_grad");
    expect(s("Senior Software Engineer", "You will mentor interns and run our internship program.")).toBe("senior");
    expect(s("Software Engineer II", "3+ years of experience; internship experience counts.")).toBe("intermediate");
  });
});

describe("legacy alignment display (M1 fix)", () => {
  it("does not report unused alternatives as gaps", () => {
    const e = sampleEvidence();
    const a = localAlignment(job(JD), "Python PostgreSQL", e);
    const java = a.requirements.find((r) => r.name === "Java");
    expect(java?.status).toBe("alternative");
    expect(a.requirements.find((r) => r.name === "Amazon Web Services")?.priority).toBe("preferred");
  });
});

describe("ATS compatibility engine", () => {
  const e = sampleEvidence();
  const c = resume(e);
  const base = { content: c, documentHash: contentHash(c), job: job(JD), evidence: e };
  it("scores alternatives once and never treats preferred as mandatory", () => {
    const r = atsCompatibility(base);
    const lang = r.mandatory.find((q) => q.text.includes("Python, Java"));
    expect(lang?.status).toBe("satisfied");
    expect(r.mandatory.some((q) => q.text.includes("AWS"))).toBe(false);
    expect(r.keywords.missing).not.toContain("Java");
    expect(r.keywords.missing).not.toContain("Kotlin");
  });
  it("marks file checks unavailable without a rendered file, and the parsing category as an estimate", () => {
    const r = atsCompatibility(base);
    expect(r.checks.filter((x) => x.group === "parsing").every((x) => x.status === "unavailable")).toBe(true);
    expect(r.categories.parsing.basis).toBe("estimate");
    expect(r.basis).toBe("structured_content");
    expect(r.unavailable).toContain("PDF text extraction");
  });
  it("reports broken extraction as a critical finding even when everything else is strong", () => {
    const r = atsCompatibility({ ...base, file: { basis: "rendered_file", text: "", pages: 1, checks: [{ id: "pdf_text", label: "PDF text extraction", status: "fail", detail: "3% of words extracted." }] } });
    expect(r.findings[0]).toMatchObject({ severity: "critical", area: "parsing" });
    expect(r.categories.parsing.score).toBeLessThan(50);
  });
  it("fills a broad skill requirement from its specific technology, and still not from an unsupported one", () => {
    const broad = { ...base, job: job("Requirements:\n- Experience with at least one programming language\n- Exposure to cloud platforms") };
    const claims = (items: string[]) => { const x = structuredClone(c); x.skills = [{ group: "Skills", items }]; x.entries = x.entries.filter((e) => e.section === "education"); x.summary.text = ""; return atsCompatibility({ ...broad, content: x, documentHash: contentHash(x) }).keywords; };
    expect(claims(["Python"]).missing).toEqual(["Cloud platforms"]);
    // AWS is not in this record, so naming it earns nothing.
    expect(claims(["Python", "AWS"])).toMatchObject({ missing: ["Cloud platforms"], unsupported: ["Amazon Web Services"] });
  });
  it("rescoring a stored ATS score changes the skills part only and runs once", () => {
    const fresh = atsCompatibility(base);
    const stored = { rubric: "ats-compat-v1", basis: "rendered_file" as const, score: 68, categories: { mandatory: 70, skills: 10, parsing: 100, structure: 100, preferred: 50, experienceEducation: 100, terminology: null } };
    const now = rescoredAts(stored, fresh);
    expect(now.categories).toEqual({ ...stored.categories, skills: fresh.categories.skills.score });
    expect(now).toMatchObject({ rescoredFrom: 68, score: Math.round(68 + (fresh.categories.skills.score! - 10) * 0.2) });
    expect(rescoredAts(now, fresh)).toBe(now);
  });
  it("does not let repeated keywords raise the score", () => {
    const stuffed = structuredClone(c);
    stuffed.skills = [...stuffed.skills, { group: "Extra", items: ["Python", "PostgreSQL"] }];
    stuffed.summary.text = `${stuffed.summary.text} Python Python Python PostgreSQL PostgreSQL Python.`;
    const a = atsCompatibility(base), b = atsCompatibility({ ...base, content: stuffed, documentHash: contentHash(stuffed) });
    expect(b.categories.skills.score!).toBeLessThanOrEqual(a.categories.skills.score!);
    expect(b.formattingRisks.join(" ")).toMatch(/repetition/i);
  });
  it("never counts an unsupported claim as satisfied", () => {
    const claimed = structuredClone(c);
    claimed.skills = [...claimed.skills, { group: "Cloud", items: ["AWS", "Kubernetes"] }];
    const r = atsCompatibility({ ...base, content: claimed, documentHash: contentHash(claimed) });
    expect(r.preferred.find((q) => q.text.includes("AWS"))?.status).toBe("unsupported");
    expect(r.keywords.unsupported.length).toBeGreaterThan(0);
  });
  it("separates omitted-but-supported qualifications from genuine gaps", () => {
    const noSql = structuredClone(c);
    noSql.skills = noSql.skills.map((g) => ({ ...g, items: g.items.filter((i) => !/postgres|sql/i.test(i)) }));
    noSql.entries = noSql.entries.map((en) => ({ ...en, technologies: en.technologies.replace(/PostgreSQL,?\s?/g, ""), bullets: en.bullets.filter((b) => !/postgres/i.test(b.text)) }));
    const r = atsCompatibility({ ...base, content: noSql, documentHash: contentHash(noSql) });
    expect(r.missingSupported.some((q) => /SQL/.test(q.text))).toBe(true);
    expect(r.genuineGaps.some((q) => /AWS/.test(q.text))).toBe(true);
    expect(r.genuineGaps.some((q) => /SQL/.test(q.text))).toBe(false);
  });
});

describe("evidence retrieval", () => {
  it("keeps strong evidence worded differently from the posting and never sends unverified work", () => {
    const e = sampleEvidence();
    const p = evidencePack(e, interpretJob(job(JD)), JD);
    expect(p.text).toContain("Cut report generation time");
    expect(p.text).not.toContain("142 tests");
    expect(p.text).toMatch(/\[verify\]/);
    expect([...p.aliases.toId.values()]).toContain("a1000000-0000-0000-0000-000000000001");
  });
});

describe("structured operations", () => {
  const c = resume();
  const exp = c.entries.find((e) => e.section === "experience")!;
  it("applies id-based edits and refuses locked or missing targets", () => {
    const r = applyOperations(c, [{ op: "replace_bullet", bulletId: exp.bullets[0].id, text: "Rewrote Python ETL jobs, cutting report time from 2 minutes to 15 seconds", sourceIds: [exp.bullets[0].sourceIds[0]] }]);
    expect(r.ok).toBe(true);
    expect(r.content.entries.find((e) => e.experienceId === exp.experienceId)!.bullets[0].text).toMatch(/^Rewrote/);
    const locked = structuredClone(c); locked.entries.find((e) => e.experienceId === exp.experienceId)!.locked = true;
    expect(applyOperations(locked, [{ op: "remove_bullet", bulletId: exp.bullets[0].id }]).ok).toBe(false);
    expect(applyOperations(c, [{ op: "remove_bullet", bulletId: "gone" }], { strict: true })).toMatchObject({ ok: false, content: c });
  });
  it("only accepts exact permutations when reordering (regression: live review crashed on repeated ids)", () => {
    const withDup = structuredClone(c);
    const dupe = withDup.entries.find((e) => e.section === "experience")!;
    withDup.entries.push({ ...structuredClone(dupe) });
    const ids = withDup.entries.filter((e) => e.section === "experience").map((e) => e.experienceId);
    const r = applyOperations(withDup, [{ op: "reorder_entries", section: "experience", experienceIds: [...new Set(ids)] }]);
    expect(r.ok).toBe(false);
    expect(r.content.entries.every(Boolean)).toBe(true);
    const sec = c.entries.filter((e) => e.section === "projects").map((e) => e.experienceId);
    if (sec.length >= 2) {
      const repeated = applyOperations(c, [{ op: "reorder_entries", section: "projects", experienceIds: [sec[0], sec[0], ...sec.slice(2)] }]);
      expect(repeated.ok).toBe(false);
      expect(repeated.content.entries.filter((e) => e.section === "projects")).toHaveLength(sec.length);
    }
    expect(applyOperations(c, [{ op: "reorder_bullets", experienceId: exp.experienceId, bulletIds: exp.bullets.map(() => exp.bullets[0].id) }]).ok).toBe(exp.bullets.length === 1);
    expect(applyOperations(c, [{ op: "merge_bullets", bulletIds: [exp.bullets[0].id, exp.bullets[0].id], text: "x", sourceIds: [] }]).ok).toBe(false);
  });
  it("merges, reorders and detects conflicts", () => {
    const [a, b] = exp.bullets;
    const merged = applyOperations(c, [{ op: "merge_bullets", bulletIds: [a.id, b.id], text: "Merged", sourceIds: [] }]);
    expect(merged.content.entries.find((e) => e.experienceId === exp.experienceId)!.bullets.map((x) => x.text)).toContain("Merged");
    const recs = [
      { id: "r1", title: "one", operations: [{ op: "replace_bullet", bulletId: a.id, text: "x", sourceIds: [] }] as ResumeOp[], conflictsWith: [] as string[] },
      { id: "r2", title: "two", operations: [{ op: "remove_bullet", bulletId: a.id }] as ResumeOp[], conflictsWith: [] as string[] },
      { id: "r3", title: "three", operations: [{ op: "update_skills", skills: [{ group: "Languages", items: ["Python"] }] }] as ResumeOp[], conflictsWith: [] as string[] },
    ];
    const conflicts = findConflicts(recs, c);
    expect(conflicts.get("r1")).toEqual(["r2"]);
    expect(conflicts.has("r3")).toBe(false);
    recs[0].conflictsWith = ["r2"]; recs[1].conflictsWith = ["r1"];
    expect(applyRecommendations(c, recs, ["r1", "r2"]).ok).toBe(false);
    expect(applyRecommendations(c, recs, ["r1", "r3"]).ok).toBe(true);
  });
});

function reviewOut(over: Partial<ReviewOutput> = {}): ReviewOutput {
  return reviewOutputSchema.parse({
    categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: 3, rationale: "adequate", locators: [] }])),
    assessment: "Solid intern résumé; outcomes undersold.", strengths: [], weaknesses: [], underrepresented: [], prioritization: [], writing: [], technical: [], uncertainty: "No page image.",
    recommendations: [], ...over,
  });
}

describe("hiring review and unified recommendations", () => {
  const e = sampleEvidence();
  const c = resume(e);
  const interp = interpretJob(job(JD));
  const pack = evidencePack(e, interp, JD, { current: c });
  const { locators } = resumeForReview(c);
  const ats = atsCompatibility({ content: c, documentHash: contentHash(c), job: job(JD), evidence: e });
  const layout = layoutMetrics(c, "jakes", 1);
  const unify = (out: ReviewOutput, content = c, lay = layout) => unifyRecommendations({ review: out, ats, layout: lay, content, evidence: e, aliases: pack.aliases, locators: resumeForReview(content).locators, document: { id: "v1", version: 1 }, jobHash: "jobhash1" });

  it("aggregates anchored levels deterministically", () => {
    const cats = Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level: 3 }])) as Parameters<typeof hiringScore>[0];
    expect(hiringScore(cats)).toBe(60);
    // hiring-review-v2: technical depth and impact weigh 15 each → 60 + 40 × 30 / 100.
    expect(hiringScore({ ...cats, technical_depth: { level: 5 }, impact: { level: 5 } })).toBe(72);
    expect(levelScore(1)).toBe(20);
  });
  it("maps locators to ids, rejects superficial or unknown targets, and fact-guards proposed text", () => {
    const expLoc = [...locators.toTarget.entries()].find(([, t]) => t.kind === "bullet")![0];
    const out = reviewOut({ recommendations: [
      { title: "Lead with the ETL speed-up", issueType: "weak_bullet", priority: "high", explanation: "The strongest outcome is buried.", improves: ["impact"], operations: [{ op: "replace_bullet", target: expLoc, targets: [], text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds", sources: [pack.aliases.toAlias.get("a1000000-0000-0000-0000-000000000001")!], bullets: [], skills: [] }], action: null, tradeoffs: null, confirmations: [] },
      { title: "Add more metrics", issueType: "weak_bullet", priority: "low", explanation: "x", improves: [], operations: [], action: "Add more metrics", tradeoffs: null, confirmations: [] },
      { title: "Invented scale", issueType: "weak_bullet", priority: "medium", explanation: "x", improves: [], operations: [{ op: "replace_bullet", target: expLoc, targets: [], text: "Rewrote ETL jobs serving 5000 users", sources: [pack.aliases.toAlias.get("a1000000-0000-0000-0000-000000000001")!], bullets: [], skills: [] }], action: null, tradeoffs: null, confirmations: [] },
      { title: "Ghost target", issueType: "weak_bullet", priority: "low", explanation: "x", improves: [], operations: [{ op: "remove_bullet", target: "X99.9", targets: [], text: null, sources: [], bullets: [], skills: [] }], action: null, tradeoffs: null, confirmations: [] },
    ] });
    const u = unify(out);
    const lead = u.recommendations.find((r) => r.title.startsWith("Lead"))!;
    expect(lead.autoApplicable).toBe(true);
    expect(lead.operations[0]).toMatchObject({ op: "replace_bullet" });
    const invented = u.recommendations.find((r) => r.title === "Invented scale")!;
    expect(invented.guardIssues.join(" ")).toMatch(/5000/);
    expect(invented.autoApplicable).toBe(false);
    expect(lead.conflictsWith).toContain(invented.id);
    expect(u.recommendations.some((r) => r.title === "Add more metrics")).toBe(false);
    expect(u.dropped.join(" ")).toMatch(/Ghost target/);
  });
  it("adds a deterministic trim recommendation when the measured page count is over target", () => {
    const long = structuredClone(c);
    for (const en of long.entries.filter((x) => x.section !== "education")) for (let i = 0; i < 6; i++) en.bullets.push({ id: `extra-${en.experienceId}-${i}`, text: `${en.bullets[0]?.text ?? "Built a service"} with additional detail about the implementation and validation work ${i}`, sourceIds: en.bullets[0]?.sourceIds ?? [], origin: "master" });
    for (const en of long.entries.filter((x) => x.section !== "education")) for (let i = 0; i < 8; i++) en.bullets.push({ id: `more-${en.experienceId}-${i}`, text: `Validated the ingestion and reporting pipeline end to end with repeatable regression checks and documented results for the team, case ${i}`, sourceIds: en.bullets[0]?.sourceIds ?? [], origin: "master" });
    for (const measured of [null, 3]) {
      const lay = layoutMetrics(long, "jakes", measured);
      expect(lay.pages).toBeGreaterThan(1);
      const u = unify(reviewOut(), long, lay);
      const trim = u.recommendations.find((r) => r.engines.includes("length"));
      expect(trim?.operations.length).toBeGreaterThan(0);
      expect(trim?.spaceImpactLines).toBeLessThan(0);
    }
    // A measured overflow the estimate misses still yields a calibrated trim.
    const u2 = unify(reviewOut(), c, layoutMetrics(c, "jakes", 2));
    expect(u2.recommendations.find((r) => r.engines.includes("length"))).toBeTruthy();
  });
  it("toOperation refuses evidence from another entry", () => {
    const loc = [...locators.toTarget.entries()].find(([, t]) => t.kind === "bullet" && t.experienceId === "e1000000-0000-0000-0000-000000000001")![0];
    const foreign = pack.aliases.toAlias.get("a1000000-0000-0000-0000-000000000004")!;
    expect(toOperation({ op: "replace_bullet", target: loc, targets: [], text: "Streamed data", sources: [foreign], bullets: [], skills: [] }, { content: c, locators, aliases: pack.aliases, evidence: e })).toMatch(/another entry/);
  });
});

describe("scores and readiness", () => {
  it("only combines current, complete analyses", () => {
    expect(overallScore({ score: 80, state: "current" }, { score: 70, state: "current" })).toMatchObject({ score: 74, status: "complete" });
    expect(overallScore({ score: 80, state: "current" }, { score: 70, state: "stale" })).toMatchObject({ score: null, status: "incomplete" });
    expect(overallScore({ score: 80, state: "current" }, { score: null, state: "missing" }).reason).toMatch(/not run/);
  });
  it("keeps hard failures separate from the score", () => {
    const r = readiness({ structureFailures: [], parsing: { status: "pass", detail: "" }, pages: { count: 2, target: 1, basis: "measured" }, exportIntegrity: { status: "pass", detail: "" }, blockingClaims: 0, acknowledgedClaims: 0, contradictions: [], pendingConfirmations: [], analysis: { ats: "current", hiring: "current" }, mandatoryGaps: ["5+ years of Go"] });
    expect(r.ready).toBe(false);
    expect(r.checks.find((c) => c.id === "pages")?.status).toBe("fail");
    expect(r.qualificationGaps).toEqual(["5+ years of Go"]);
  });
});

describe("cache keys", () => {
  const k = { userId: "u1", kind: "review" as const, documentHash: "d", jobHash: "j", evidenceHash: "e", template: "jakes", pageTarget: 1, model: { provider: "codex" as const, model: "gpt-6.2-sol", effort: "medium" as const } };
  it("changes with every material input and with the owner", () => {
    const base = cacheKey(k);
    expect(cacheKey({ ...k })).toBe(base);
    for (const over of [{ userId: "u2" }, { documentHash: "d2" }, { jobHash: "j2" }, { evidenceHash: "e2" }, { template: "modern" }, { pageTarget: 2 }, { model: { ...k.model, effort: "high" as const } }]) expect(cacheKey({ ...k, ...over })).not.toBe(base);
  });
});

describe("model allocation", () => {
  it("maps modes to models without silent escalation", () => {
    const cfg = intelConfigFromEnv({});
    expect(modelFor("professional", cfg, "generate")).toMatchObject({ provider: "codex", model: "gpt-6.3-astra", effort: "medium" }); // preferred since the Astra adoption
    expect(modelFor("deep", cfg, "hiringReview")).toMatchObject({ effort: "high" });
    expect(modelFor("quick", cfg, "generate").provider).toBe("auto");
    expect(cfg.defaultMode).toBe("professional");
  });
});

const letter = (paragraphs: string[]): LetterContent => ({
  kind: "cover_letter", header: sampleEvidence().header, date: "December 4, 2026", recipient: { company: "Acme Robotics", lines: [] }, greeting: "Dear Hiring Team,",
  paragraphs: paragraphs.map((t, i) => ({ id: `p${i}`, text: t, sourceIds: [], origin: "ai" as const })), closing: "Sincerely,", signature: "Sam Rivera", tone: "formal", length: "standard",
});

describe("cover letter checks and operations", () => {
  const e = sampleEvidence();
  const c = resume(e);
  const j = { title: "Software Developer Intern", company: "Acme Robotics", text: JD };
  it("flags repetition of résumé bullets, generic phrasing, unsupported company claims and contradictions", () => {
    const bullet = c.entries.find((x) => x.section === "experience")!.bullets[0].text;
    const l = letter([`I am writing to express my interest. I am passionate about Acme, which is known for its world-class culture.`, `${bullet}.`, `${bullet}.`, "I bring 6 years of experience."]);
    const checks = Object.fromEntries(letterChecks(l, c, e, j, [250, 350]).map((x) => [x.id, x.status]));
    expect(checks.repeats_resume).toBe("fail");
    expect(checks.generic).not.toBe("pass");
    expect(checks.company_claims).toBe("warn");
    expect(checks.contradictions).toBe("fail");
  });
  it("applies sentence edits only when the sentence is unchanged", () => {
    const l = letter(["First sentence here. Second sentence here."]);
    expect(splitSentences(l.paragraphs[0].text)).toHaveLength(2);
    expect(applyLetterOperations(l, [{ op: "replace_sentence", paragraphId: "p0", sentenceIndex: 1, expected: "Second sentence here.", text: "Better second.", sourceIds: [] }]).content.paragraphs[0].text).toBe("First sentence here. Better second.");
    expect(applyLetterOperations(l, [{ op: "replace_sentence", paragraphId: "p0", sentenceIndex: 1, expected: "Stale.", text: "x", sourceIds: [] }]).ok).toBe(false);
  });
  it("maps letter reviews to locators and scores deterministically", () => {
    const l = letter(["Opening paragraph with a point. Another sentence.", "Body paragraph."]);
    const out = { categories: Object.fromEntries(["alignment", "persuasiveness", "evidence", "authenticity", "writing_quality", "complements_resume", "structure"].map((k) => [k, { level: 4, rationale: "ok" }])), assessment: "Good.", issues: [], uncertainty: "",
      recommendations: [{ title: "Sharpen the opening", priority: "high" as const, level: "sentence" as const, explanation: "Generic.", operations: [{ op: "replace_sentence" as const, target: "P1.S1", targets: [], text: "Sharper opening.", sources: [] }], action: null, confirmations: [] }] };
    const r = toLetterReview(out as never, l, e, { toId: new Map(), toAlias: new Map() }, { id: "l1", version: 1, jobHash: "j" });
    expect(r.review.score).toBe(80);
    expect(letterScore(r.review.categories)).toBe(80);
    expect(r.recommendations[0].operations[0]).toMatchObject({ op: "replace_sentence", paragraphId: "p0", sentenceIndex: 0 });
  });
});

// ---------------------------------------------------------------------------
// Pipeline with test doubles (no real model calls)
// ---------------------------------------------------------------------------

function fakeProvider(reply: (req: GenerateRequest<unknown>) => unknown, calls: GenerateRequest<unknown>[] = []): StudioProvider {
  return {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>) {
      calls.push(req as GenerateRequest<unknown>);
      const raw = reply(req as GenerateRequest<unknown>);
      const usage = { provider: "codex", model: "gpt-6.2-sol", inputTokens: 1000, outputTokens: 200, cachedInputTokens: 400, reasoningTokens: 50, costUsd: 0, costNote: "plan" };
      const parsed = req.schema.safeParse(raw);
      return parsed.success ? { ok: true as const, value: parsed.data, usage } : { ok: false as const, error: "The model's output did not match the expected structure.", usage };
    },
  };
}

describe("pipeline (mocked provider)", () => {
  const e = benchmarkEvidence();
  const j = job("Requirements:\n- C or C++ firmware for microcontrollers\n- Experience with RTOS\nNice to have:\n- CAN bus", { title: "Embedded Software Intern" });
  const base = baseResume(e, interpretJob(j).concepts, 1);
  const choice = modelFor("professional", intelConfigFromEnv({}), "generate");

  it("runs the review in one model call, records the actual model, and never fakes success", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    const ok = await runResumeReview({ resume: { id: "v1", version: 1, content: base }, evidence: e, job: j, mode: "professional", choice, makeProvider: () => fakeProvider(() => reviewOut(), calls), template: "jakes", renderer: null });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain("<job_posting>");
    expect(calls[0].prompt).not.toContain("writer's self-assessment");
    expect(ok.result.usage).toMatchObject({ model: "gpt-6.2-sol", effort: "medium", calls: 1, inputTokens: 1000, cachedInputTokens: 400 });
    expect(ok.result.layout.pagesBasis).toBe("estimated");
    const bad = await runResumeReview({ resume: { id: "v1", version: 1, content: base }, evidence: e, job: j, mode: "professional", choice, makeProvider: () => fakeProvider(() => ({ nonsense: true })), template: "jakes", renderer: null });
    expect(bad.ok).toBe(false);
  });

  it("generation maps output through the fact guard and condenses at most once", async () => {
    const pack = evidencePack(e, interpretJob(j), j.description, { current: base });
    const A = (id: string) => pack.aliases.toAlias.get(id)!;
    const E = (id: string) => pack.aliases.toAlias.get(id)!;
    const emb = "11111111-1111-1111-1111-111111111101";
    const out = {
      summary: null, order: [E(emb)], skills: null, gaps: [{ requirement: "CAN bus (preferred)", note: "supported" }],
      entries: [{ entry: E(emb), reason: "core", bullets: [{ text: "Implemented DMA-driven SPI sensor drivers in C on STM32 under FreeRTOS, cutting polling overhead by 40%", sources: [A("a-emb-1")] }, { text: "Deployed to 10,000 production devices", sources: [A("a-emb-2")] }] }],
      strategy: { roleFocus: "Embedded C firmware", lead: [A("a-emb-1")], excluded: [], spacePlan: "Experience first", risks: [] },
    };
    const calls: GenerateRequest<unknown>[] = [];
    const r = await runGeneration({ base, evidence: e, job: j, mode: "professional", choice, makeProvider: () => fakeProvider(() => out, calls), template: "jakes", renderer: null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(calls.length).toBeLessThanOrEqual(2);
    const change = r.proposal.changes.find((c) => c.experienceId === emb)!;
    expect(change.issues.some((i) => i.severity === "blocking" && /10,?000/.test(i.text + i.message))).toBe(true);
    expect(r.strategy.roleFocus).toBe("Embedded C firmware");
    expect(r.usage.model).toBe("gpt-6.2-sol");
  });
});

describe("sentence split", () => {
  it("keeps every word around dots inside names and numbers", () => {
    const text = "Using TypeScript and Next.js 16, I implemented versioned settings. It cut load time by 3.5 seconds! Did it work?";
    expect(splitSentences(text)).toEqual(["Using TypeScript and Next.js 16, I implemented versioned settings.", "It cut load time by 3.5 seconds!", "Did it work?"]);
    expect(splitSentences(text).join(" ")).toBe(text);
  });
});
