import { describe, expect, it } from "vitest";
import type { Bullet, ResumeContent, ResumeEntry } from "../studio/content";
import { TEMPLATE_CAPABILITIES } from "../studio/format";
import type { StructureCandidate } from "./bullet-structure";
import { bulletValue, chooseProfile, composeV2, redundant, valueContext } from "./composition-v2";

const STRONG = "Redesigned Power Automate workflows into single-responsibility child flows, reducing processing time from approximately 2 minutes to 15 seconds and memory consumption from 2–3 GB to under 600 MB.";
const WEAK = "Optimized Power Automate workflows, reducing runtime and memory usage.";

let n = 0;
const b = (text: string, id = `b${++n}`): Bullet => ({ id, text, sourceIds: [`acc:${id}`], origin: "ai" });
const filler = (k: string) => b(`Supported the ${k} team with routine tasks and documentation.`);
const DISTINCT: Record<string, string> = {
  a: "Cut CI build time from 14 to 6 minutes by caching Docker layers in GitHub Actions.",
  b: "Migrated 120 cron jobs to Kubernetes CronJobs, retiring 3 legacy VMs.",
  c: "Shipped a React dashboard used daily by 250 field technicians.",
  d: "Reduced S3 storage costs 35% with lifecycle rules and Parquet compaction.",
  e: "Wrote a Go CLI that validates 10,000 config files in under 2 seconds.",
  f: "Added OpenTelemetry tracing across 8 services, exposing a 400 ms N+1 query.",
  p: "Built a Rust ray tracer rendering 1080p scenes at 30 fps.",
  q: "Trained a scikit-learn classifier reaching 92% F1 on 50,000 labelled emails.",
  r: "Designed a Redis rate limiter handling 5,000 requests per second.",
};
const strong = (k: string) => b(DISTINCT[k]);
const entry = (id: string, section: ResumeEntry["section"], bullets: Bullet[], over: Partial<ResumeEntry> = {}): ResumeEntry => ({
  experienceId: id, section, title: id.toUpperCase(), organization: "", location: "", dates: "2025", technologies: "TypeScript", bullets, ...over,
});
const doc = (entries: ResumeEntry[]): ResumeContent => ({
  kind: "resume",
  header: { name: "Alex", headline: "", email: "a@example.com", phone: "555", location: "", links: [] },
  summary: { text: "", sourceIds: [], origin: "ai" },
  skills: [], entries, awards: [], sectionOrder: ["experience", "projects", "education"], pageLimit: 1,
});
const ctx = valueContext("Backend developer: TypeScript, PostgreSQL, Power Automate, latency, workflows", ["TypeScript", "PostgreSQL", "Power Automate"]);
const opts = { targetPages: 1, minFill: 0, maxFill: 1, value: ctx, template: TEMPLATE_CAPABILITIES.jakes };
/** Page model: N bullets fit; fill grows with bullet count. */
const pageOf = (cap: number) => (d: ResumeContent) => { const k = d.entries.reduce((s, e) => s + e.bullets.length, 0); return { pages: k > cap ? 2 : 1, fill: Math.min(1, k / cap) }; };
const texts = (d: ResumeContent) => d.entries.flatMap((e) => e.bullets.map((x) => x.text));

describe("composition v2: information value", () => {
  it("ranks the quantified, mechanism-bearing accomplishment above its vague summary", () => {
    const s = bulletValue(STRONG, ctx), w = bulletValue(WEAK, ctx);
    expect(s.metric && s.mechanism).toBe(true);
    expect(w.metric).toBe(false);
    expect(s.value).toBeGreaterThan(w.value);
  });
  it("recognises the same claim told twice, not two different claims about one system", () => {
    expect(redundant({ text: STRONG, sourceIds: ["a"] }, { text: STRONG.replace("Redesigned", "Rebuilt"), sourceIds: ["b"] })).toBe(true);
    expect(redundant({ text: STRONG, sourceIds: ["a"] }, { text: "Wrote integration tests for the Power Automate connector with Jest.", sourceIds: ["c"] })).toBe(false);
  });
});

describe("composition v2: cuts keep the strongest content, wherever it sits", () => {
  it("over the preference, removes the weakest bullet (not the last) and keeps it as a reserve", async () => {
    const d = doc([entry("e1", "experience", [strong("a"), b(WEAK), strong("b"), strong("c"), b(STRONG)])]);
    const r = await composeV2(d, [], pageOf(99), opts);
    expect(texts(r.resume)).toContain(STRONG);
    expect(texts(r.resume)).not.toContain(WEAK);
    expect(r.report.removed.map((x) => x.text)).toEqual([WEAK]);
  });

  it("overflow removes a repeated claim before any distinct accomplishment", async () => {
    const dupe = b(STRONG.replace("Redesigned", "Rebuilt"));
    const d = doc([entry("e1", "experience", [b(STRONG), strong("a"), strong("b")]), entry("e2", "experience", [dupe, strong("c")])]);
    const r = await composeV2(d, [], pageOf(4), opts);
    expect(r.measurement.pages).toBe(1);
    expect(r.report.actions.some((a) => /repeated claim/.test(a))).toBe(true);
    expect(texts(r.resume).filter((t) => /Power Automate/.test(t))).toHaveLength(1);
    expect(r.report.redundantPairs).toBe(0);
  });

  it("overflow takes low-value content before a quantified accomplishment", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), filler("x"), strong("a"), strong("b")]), entry("e2", "experience", [strong("c"), strong("d")])]);
    const r = await composeV2(d, [], pageOf(5), opts);
    expect(texts(r.resume)).toContain(STRONG);
    expect(texts(r.resume).some((t) => /routine tasks/.test(t))).toBe(false);
  });

  it("never rewrites or invents: every bullet shown is the writer's own text or a supplied verified candidate", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), filler("x"), strong("a")]), entry("p1", "projects", [strong("p")]), entry("p2", "projects", [strong("q"), strong("r")])]);
    const cands: StructureCandidate[] = [{ entryId: "p1", text: "Deployed the p1 API to AWS Lambda behind API Gateway, serving 40 requests per second.", sources: ["acc:p1x"], priority: 1, origin: "ai" }];
    const allowed = new Set([...texts(d), ...cands.map((c) => c.text)]);
    const r = await composeV2(d, cands, pageOf(5), opts);
    for (const t of texts(r.resume)) expect(allowed.has(t)).toBe(true);
  });
});

describe("composition v2: hard and soft constraints", () => {
  it("projects always end in one format (hard)", async () => {
    const d = doc([entry("e1", "experience", [strong("a"), strong("b")]), entry("p1", "projects", [strong("p")]), entry("p2", "projects", [strong("q"), b(WEAK), strong("r")])]);
    const r = await composeV2(d, [], pageOf(99), opts);
    const proj = r.report.projectBullets;
    expect(proj.every((k) => k === 1) || proj.every((k) => k >= 2)).toBe(true);
    expect(r.report.violations).toEqual([]);
  });

  it("an entry with one verified accomplishment is kept and noted (soft), never padded", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG)]), entry("e2", "experience", [strong("a"), strong("b")])]);
    const r = await composeV2(d, [], pageOf(99), opts);
    expect(r.resume.entries[0].bullets).toHaveLength(1);
    expect(r.report.soft[0]).toMatch(/no further relevant verified material/);
    expect(r.report.violations).toEqual([]);
  });

  it("free space takes a distinct valuable reserve, but not a repeat or a low-value one", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), strong("a")])]);
    const cands: StructureCandidate[] = [
      { entryId: "e1", text: STRONG.replace("Redesigned", "Rebuilt"), sources: ["acc:r1"], priority: 1, origin: "ai" },
      { entryId: "e1", text: "Attended weekly meetings.", sources: ["acc:r2"], priority: 2, origin: "ai" },
      { entryId: "e1", text: "Automated PostgreSQL backups with a TypeScript job, restoring a 40 GB database in 12 minutes.", sources: ["acc:r3"], priority: 3, origin: "ai" },
    ];
    const r = await composeV2(d, cands, pageOf(10), { ...opts, minFill: 0.9, maxFill: 1 });
    expect(texts(r.resume)).toContain(cands[2].text);
    expect(texts(r.resume)).not.toContain(cands[0].text);
    expect(texts(r.resume)).not.toContain(cands[1].text);
  });
});

describe("composition v2: structural profiles from coverage", () => {
  const d = () => doc([entry("e1", "experience", [strong("a"), strong("b"), strong("c"), strong("d"), b(STRONG)]), entry("e2", "experience", [strong("e"), strong("f")]), entry("p1", "projects", [strong("p")])]);
  it("project-focused when projects carry much of the coverage", () => {
    const score = (x: ResumeContent) => 40 + (x.entries.some((e) => e.section === "projects") ? 30 : 0);
    expect(chooseProfile(d(), score).id).toBe("project-focused");
  });
  it("specialist when two experiences carry the experience coverage and projects add little; 2–4 stays a hard bound", async () => {
    const score = (x: ResumeContent) => 10 + (x.entries.some((e) => e.experienceId === "e1") ? 50 : 0) + (x.entries.some((e) => e.section === "projects") ? 2 : 0);
    const p = chooseProfile(d(), score);
    expect(p).toMatchObject({ id: "specialist", flagshipId: "e1" });
    const r = await composeV2(d(), [], pageOf(99), { ...opts, score });
    expect(r.resume.entries[0].bullets).toHaveLength(4);
    expect(texts(r.resume)).toContain(STRONG);
    expect(r.report.removed).toHaveLength(1);
    expect(r.report.preferred.experience).toEqual([4, 4]);
  });
  it("balanced without a scorer, and records the template capability used", async () => {
    const r = await composeV2(d(), [], pageOf(99), opts);
    expect(r.report.profile.id).toBe("balanced");
    expect(r.report.template).toEqual({ id: "jakes", version: "jakes-1" });
    expect(r.resume.entries[0].bullets).toHaveLength(4);
    expect(texts(r.resume)).toContain(STRONG);
  });
});

describe("composition v2.1: profile allocations are preferences by coverage rank", () => {
  const three = () => doc([
    entry("e1", "experience", [strong("a"), strong("b")]),
    entry("e2", "experience", [strong("c"), strong("d")]),
    entry("e3", "experience", [strong("e"), strong("f")]),
    entry("p1", "projects", [strong("p"), strong("q")]),
  ]);
  // e2 carries the most coverage, then e1; projects add a little.
  const score = (x: ResumeContent) => 20 + (x.entries.some((e) => e.experienceId === "e2") ? 12 : 0) + (x.entries.some((e) => e.experienceId === "e1") ? 6 : 0) + (x.entries.some((e) => e.experienceId === "e3") ? 6 : 0) + (x.entries.some((e) => e.section === "projects") ? 8 : 0);
  it("the four built-in profiles carry the owner's illustrative allocations", async () => {
    const { profileDefinition } = await import("./composition-v2");
    expect(profileDefinition("balanced")).toMatchObject({ experience: [3, 3, 3], projects: [2, 2] });
    expect(profileDefinition("experience-focused")).toMatchObject({ experience: [4, 3, 3, 2], projects: [2] });
    expect(profileDefinition("project-focused")).toMatchObject({ experience: [3, 2], projects: [3, 3, 3] });
    expect(profileDefinition("specialist")).toMatchObject({ experience: [4, 4, 3], projects: "optional" });
  });
  it("free space goes first to the entry with the most coverage, up to its preference", async () => {
    const cands: StructureCandidate[] = [
      { entryId: "e3", text: "Profiled a PostgreSQL query plan with EXPLAIN, cutting a TypeScript report from 9 s to 700 ms.", sources: ["acc:x1"], priority: 1, origin: "ai" },
      { entryId: "e2", text: "Batched 40,000 PostgreSQL writes per minute through a TypeScript queue worker using COPY.", sources: ["acc:x2"], priority: 1, origin: "ai" },
    ];
    const r = await composeV2(three(), cands, pageOf(9), { ...opts, score, minFill: 0.99, maxFill: 1 });
    expect(r.report.profile.id).toBe("balanced");
    expect(r.report.profile.ranks).toMatchObject({ e2: 0 });
    expect(r.resume.entries.find((e) => e.experienceId === "e2")!.bullets).toHaveLength(3);
    expect(r.resume.entries.find((e) => e.experienceId === "e3")!.bullets).toHaveLength(2);
  });
  it("display order never changes, whatever the ranks", async () => {
    const r = await composeV2(three(), [], pageOf(99), { ...opts, score });
    expect(r.resume.entries.map((e) => e.experienceId)).toEqual(["e1", "e2", "e3", "p1"]);
  });
  it("a long, information-dense bullet survives an overflow that two weak short ones can pay for", async () => {
    const lines = (d: ResumeContent) => d.entries.reduce((s, e) => s + e.bullets.reduce((t, x) => t + Math.ceil(x.text.length / 90), 0), 0);
    const measure = (d: ResumeContent) => ({ pages: lines(d) > 7 ? 2 : 1, fill: Math.min(1, lines(d) / 7) });
    const d = doc([entry("e1", "experience", [b(STRONG), filler("ops"), filler("support"), strong("a")]), entry("e2", "experience", [strong("b"), strong("c"), filler("qa")])]);
    const r = await composeV2(d, [], measure, opts);
    expect(r.measurement.pages).toBe(1);
    expect(texts(r.resume)).toContain(STRONG);
    expect(r.report.removed.every((x) => x.text.startsWith("Supported the"))).toBe(true);
  });
  it("new profiles can be registered with their own rule, without touching the writer", async () => {
    const { registerProfile, unregisterProfile, profileRules } = await import("./composition-v2");
    registerProfile({ id: "test-research", label: "Research", experience: [3, 3], projects: [3, 3], projectMode: "prefer-detailed" }, { describe: "test only", matches: (s) => (s.projectCount >= 1 && s.projectShare >= 0.15 && s.projectShare < 0.2 ? "test rule" : null) }, { before: "project-focused" });
    expect(profileRules()[0].id).toBe("test-research");
    expect(chooseProfile(three(), score).id).toBe("test-research");
    unregisterProfile("test-research");
    expect(chooseProfile(three(), score).id).toBe("balanced");
  });
});

describe("composition v2.2: structural minimums never keep irrelevant experience or add off-topic filler", () => {
  // Job: backend TypeScript/PostgreSQL. "Applied K-means…" is real but off-topic for this job.
  const OFF = "Applied K-means clustering in R to segment retail shoppers for a marketing team.";
  const OFF2 = "Designed Instagram campaign creatives in Canva for a summer promotion.";
  const ON = "Tuned PostgreSQL indexes behind a TypeScript workflows API, cutting p95 latency from 900 ms to 120 ms.";
  const docOf = () => doc([
    entry("e1", "experience", [b(STRONG), strong("a"), strong("b")]),
    entry("e2", "experience", [b(OFF)]),
  ]);
  // Coverage: only e1 carries job requirements.
  const score = (x: ResumeContent) => 10 + (x.entries.some((e) => e.experienceId === "e1") ? 40 : 0);
  it("an off-topic entry below the minimum is omitted, not padded with its other off-topic material", async () => {
    const cands: StructureCandidate[] = [{ entryId: "e2", text: OFF2, sources: ["acc:o2"], priority: 1, origin: "master" }];
    const r = await composeV2(docOf(), cands, pageOf(99), { ...opts, score });
    expect(r.resume.entries.map((e) => e.experienceId)).toEqual(["e1"]);
    expect(texts(r.resume)).not.toContain(OFF2);
    expect(r.report.removed.map((x) => x.text)).toContain(OFF);
    expect(r.report.actions.join(" ")).toMatch(/omitted/);
  });
  it("a relevant entry below the minimum is raised only with relevant material", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), strong("a")]), entry("e2", "experience", [b(ON)])]);
    const cands: StructureCandidate[] = [
      { entryId: "e2", text: OFF2, sources: ["acc:o2"], priority: 1, origin: "master" },
      { entryId: "e2", text: "Wrote TypeScript integration tests for the PostgreSQL workflows service using Jest.", sources: ["acc:o3"], priority: 2, origin: "master" },
    ];
    const r = await composeV2(d, cands, pageOf(99), { ...opts, score: (x) => 10 + (texts(x).includes(ON) ? 20 : 0) + (texts(x).includes(STRONG) ? 20 : 0) });
    const e2 = r.resume.entries.find((e) => e.experienceId === "e2")!;
    expect(e2.bullets.map((x) => x.text)).toEqual([ON, cands[1].text]);
  });
  it("without a trusted coverage scorer nothing is omitted (kept, noted)", async () => {
    const r = await composeV2(docOf(), [], pageOf(99), { ...opts, score, profileFromScore: false });
    expect(r.resume.entries.map((e) => e.experienceId)).toEqual(["e1", "e2"]);
    expect(r.report.soft.join(" ")).toMatch(/kept, not padded/);
  });
  it("on overflow, an entry that adds no coverage goes before a relevant bullet", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), strong("a"), strong("b")]), entry("e2", "experience", [b(OFF), b(OFF2)])]);
    const r = await composeV2(d, [], pageOf(3), { ...opts, score });
    expect(r.measurement.pages).toBe(1);
    expect(r.resume.entries.map((e) => e.experienceId)).toEqual(["e1"]);
    expect(texts(r.resume)).toContain(STRONG);
  });
  it("free space prefers the job-relevant reserve over an off-topic one with a metric", async () => {
    const d = doc([entry("e1", "experience", [b(STRONG), strong("a")])]);
    const cands: StructureCandidate[] = [
      { entryId: "e1", text: "Grew an Instagram audience 40% in 3 months with weekly Canva posts.", sources: ["acc:m1"], priority: 1, origin: "ai" },
      { entryId: "e1", text: ON, sources: ["acc:m2"], priority: 2, origin: "ai" },
    ];
    const r = await composeV2(d, cands, pageOf(3), { ...opts, minFill: 0.99, maxFill: 1 });
    expect(texts(r.resume)).toContain(ON);
    expect(texts(r.resume)).not.toContain(cands[0].text);
  });
});

describe("composition v2.1: coarse scorers guide cuts but not the profile", () => {
  it("with profileFromScore false the profile stays balanced while the score still protects coverage", async () => {
    const d = doc([entry("e1", "experience", [strong("a"), strong("b"), strong("c")]), entry("e2", "experience", [strong("d"), strong("e"), strong("f")])]);
    // Only bullet "c" carries a job requirement: cutting it would lose coverage.
    const score = (x: ResumeContent) => (texts(x).includes(DISTINCT.c) ? 50 : 10);
    const r = await composeV2(d, [], pageOf(5), { ...opts, score, profileFromScore: false });
    expect(r.report.profile.id).toBe("balanced");
    expect(r.report.profile.reason).toMatch(/no cached job interpretation/);
    expect(texts(r.resume)).toContain(DISTINCT.c);
    expect(r.measurement.pages).toBe(1);
  });
});

describe("rollout defaults", () => {
  it("structure-v1 and the unchanged writer prompt stay the default; each change has its own flag and version", async () => {
    const { compositionFromEnv, structurePromptFromEnv, STRUCTURE_PROMPT_VERSION } = await import("./config");
    expect(compositionFromEnv({})).toBe("structure-v1");
    expect(compositionFromEnv({ PROREZ_INTEL_COMPOSITION: "structure-v2" })).toBe("structure-v2");
    expect(structurePromptFromEnv({})).toBe(false);
    expect(structurePromptFromEnv({ PROREZ_INTEL_STRUCTURE_PROMPT: "on" })).toBe(false);
    expect(structurePromptFromEnv({ PROREZ_INTEL_STRUCTURE_PROMPT: STRUCTURE_PROMPT_VERSION })).toBe(true);
  });
  it("the structure-preference prompt replaces the mixed-format allocation advice only when enabled", async () => {
    const { freshGeneratePrompt, STRUCTURE_PREFERENCES } = await import("./fresh-generation");
    const { interpretJob } = await import("./job");
    const { M12_POSTINGS } = await import("../studio/benchmark-fixtures");
    const job = M12_POSTINGS[0].job;
    const base = { evidenceText: "E1", job, interp: { ...interpretJob(job), seniority: "intern" as const }, educationSummary: "", pageTarget: 1, space: { lines: 40, entryHeaderLines: 2, charsPerLine: 100 }, plan: [] };
    const off = freshGeneratePrompt(base as Parameters<typeof freshGeneratePrompt>[0]);
    const on = freshGeneratePrompt({ ...base, structurePreferences: true } as Parameters<typeof freshGeneratePrompt>[0]);
    expect(off).toContain("1 inline accomplishment for a compact project, 2–3 for a featured project");
    expect(off).not.toContain(STRUCTURE_PREFERENCES);
    expect(on).toContain(STRUCTURE_PREFERENCES);
    expect(on).not.toContain("1 inline accomplishment for a compact project");
    expect(on).toContain("Never pad, split one achievement into two bullets, or drop a technical mechanism or measured outcome");
  });
});
