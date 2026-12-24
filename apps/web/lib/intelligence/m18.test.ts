import { describe, expect, it } from "vitest";
import { buildPreGenAtsContract, formatAtsGuidanceBlock } from "./ats-hint";
import { coverageOf, evidenceUtilization } from "./coverage";
import { filterOscillatingRecommendations, formatDecisionLedgerForPrompt, recordDecision } from "./decision-ledger";
import { compareResumeEvidence } from "./evidence-ledger";
import { directSwitches, runFreshGeneration } from "./fresh-generation";
import { defaultMakeProvider, runGeneration } from "./pipeline";
import { fitWithReserves } from "./reserve-fit";
import { atsReadinessPolicy } from "./scoring";
import { buildDocx } from "../studio/docx";
import { blocksText, blocksToHtml, resumeBlocks } from "../studio/render";
import type { ResumeContent } from "../studio/content";
import { entryFromExperience, type Evidence } from "../studio/master";
import { resumeContentChecks } from "../studio/ats";
import { guardLetter, guardResume } from "../studio/facts";
import { skillMentions } from "../recommend/engine";
import type { JobContext } from "../studio/proposals";

const sampleResume = (over: Partial<ResumeContent> = {}): ResumeContent => ({
  kind: "resume",
  header: { name: "Alex Engineer", headline: "Computer Engineering Student", phone: "555-0100", email: "alex@example.com", location: "Calgary, AB", links: [] },
  summary: { text: "", sourceIds: [], origin: "master" },
  skills: [{ group: "Languages", items: ["C++", "Python", "TypeScript"] }],
  entries: [
    {
      experienceId: "exp-soar",
      section: "experience",
      title: "Avionics Software Engineer",
      organization: "SOAR",
      location: "Calgary, AB",
      dates: "Oct. 2023 – Present",
      technologies: "C++, STM32, FreeRTOS",
      bullets: [
        { id: "b1", text: "Implemented an Unscented Kalman Filter for altitude, velocity, and apogee estimation on STM32.", sourceIds: ["acc:ukf"], origin: "ai" },
        { id: "b2", text: "Re-architected embedded apogee predictor from 270 KB heap search to fit 64 KB RTOS heap.", sourceIds: ["acc:apogee"], origin: "ai" },
      ],
    },
    {
      experienceId: "exp-boardly",
      section: "projects",
      title: "Boardly",
      organization: "",
      location: "",
      dates: "2025",
      technologies: "TypeScript, PostgreSQL",
      bullets: [
        { id: "b3", text: "Built a collaborative Kanban workspace with real-time PostgreSQL persistence and optimistic UI updates.", sourceIds: ["acc:boardly"], origin: "ai" },
      ],
    },
  ],
  awards: [],
  sectionOrder: ["education", "experience", "projects", "skills"],
  pageLimit: 1,
  ...over,
});

describe("M18C — ATS pre-gen contract, utilization diagnostic, and readiness policy", () => {
  it("builds a zero-call deterministic pre-gen contract and formats guidance-only prompt block", () => {
    const job: JobContext = {
      id: "j1",
      postingUrl: "https://example.com/jobs/1",
      hash: "h1",
      title: "Embedded Software Intern",
      company: "Kepler",
      locations: "Toronto, ON",
      description: "Required: C++, FreeRTOS, STM32. Preferred: Python, Rust.",
      qualifications: ["Experience with C++ and FreeRTOS on STM32", "Preferred: Rust or Python"],
      responsibilities: ["Develop embedded telemetry software"],
    };
    const evidence = {
      hash: "ev1",
      skills: [{ name: "C++", verification: "user_confirmed" }, { name: "Python", verification: "user_confirmed" }],
      experiences: [
        {
          id: "exp-soar",
          source: "manual",
          title: "SOAR",
          organization: "SOAR",
          description: "Avionics",
          technologies: ["C++", "STM32", "FreeRTOS"],
          accomplishments: [{ id: "ukf", text: "Implemented STM32 FreeRTOS sensor pipeline", archived: false, verification: "verified" }],
        },
      ],
    } as unknown as Evidence;
    const contract = buildPreGenAtsContract({ job, evidence });
    expect(contract.source).toBe("deterministic_preliminary");
    const block = formatAtsGuidanceBlock(contract);
    expect(block).toContain('<ats_guidance source="deterministic_preliminary" role="guidance_only">');
    expect(block).toContain("NEVER treat this as a hard filter");
  });

  it("computes evidenceUtilization directly from QualificationCoverage and handles 0 record coverage safely", () => {
    const row = (requirementId: string, unit: string, category: string, weight: number, credit: number, level: "direct" | null) => ({
      requirementId, requirement: unit, category, group: "mandatory" as const, unit, constraint: false, weight, credit, level,
      shown: credit > 0 ? [unit] : [], recordOnly: [] as string[], lost: [] as string[], sources: [] as string[], terms: [unit], duplicateOf: null, points: weight * credit, note: "",
    });
    const cov = coverageOf(
      [row("r1", "C++", "mandatory_qualification", 3, 1, "direct"), row("r2", "RTOS", "mandatory_qualification", 3, 0, null), row("r3", "Rust", "preferred", 1, 0, null)],
      [row("r1", "C++", "mandatory_qualification", 3, 1, "direct"), row("r2", "RTOS", "mandatory_qualification", 3, 1, "direct"), row("r3", "Rust", "preferred", 1, 0, null)],
    );
    const diag = evidenceUtilization(cov, { pageConstrained: true });
    expect(diag.omittedSupportedUnits).toHaveLength(1);
    expect(diag.omittedSupportedUnits[0].unit).toBe("RTOS");
    expect(diag.genuineOrUnverifiedGaps).toHaveLength(1);
    expect(diag.utilizationRatio).toBeGreaterThan(0);
    expect(diag.ceilingKind).toBe("estimated_record_ceiling");

    const emptyCov = coverageOf([row("r1", "Rust", "mandatory_qualification", 3, 0, null)], [row("r1", "Rust", "mandatory_qualification", 3, 0, null)]);
    expect(evidenceUtilization(emptyCov).utilizationRatio).toBeNull();
  });

  it("flags concealedAtsWeakness when HM score is strong but required ATS coverage is weak", () => {
    const res = atsReadinessPolicy({
      machineReadable: true,
      eligibilityBlocked: false,
      requiredCoveragePct: 55,
      preferredCoveragePct: 60,
      supportedTerminologyPct: 70,
      evidenceUtilizationRatio: 0.65,
      hiringScore: 86,
    });
    expect(res.concealedAtsWeakness).toBe(true);
    expect(res.meetsAspirationalTarget).toBe(false);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});

describe("M18D — Compact projects, cross-version evidence ledger, and deterministic reserve fitting", () => {
  it("renders single-bullet projects in compact inline format across HTML, text, and DOCX", () => {
    const doc = sampleResume();
    const blocks = resumeBlocks(doc, { compactSingleBulletProjects: true });
    const projectBullet = blocks.find((b) => b.t === "bullet" && b.lead === "Boardly");
    expect(projectBullet).toBeDefined();

    const html = blocksToHtml(blocks, { title: "Resume", kind: "resume" });
    expect(html).toContain("<li><b>Boardly:</b> Built a collaborative Kanban workspace");

    const plain = blocksText(blocks);
    expect(plain).toContain("Boardly: Built a collaborative Kanban workspace");

    const docx = buildDocx(blocks, { title: "Resume", author: "Alex", kind: "resume" });
    expect(docx.byteLength).toBeGreaterThan(500);
  });

  it("detects high-value quantified and unquantified evidence losses across versions", () => {
    const v1 = sampleResume();
    const v2 = sampleResume({
      entries: [
        {
          ...v1.entries[0],
          bullets: [v1.entries[0].bullets[1]], // dropped unquantified SOAR UKF bullet!
        },
        v1.entries[1],
      ],
    });
    const report = compareResumeEvidence(v1, v2);
    expect(report.materialLoss).toBe(true);
    expect(report.removedSources).toEqual(["acc:ukf"]);
    expect(report.highValueLosses[0].hadTechnicalDepth).toBe(true);
  });

  it("deterministically fits overflow and underfill using reserves with 0 model calls", async () => {
    const doc = sampleResume();
    const res = await fitWithReserves(
      doc,
      [
        { entryId: "exp-soar", text: "Calibrated IMU sensors in Python using regression fits.", sources: ["acc:cal"], priority: 1 },
      ],
      (d) => {
        const count = d.entries.reduce((s, e) => s + e.bullets.length, 0);
        return { pages: count > 4 ? 2 : 1, fill: count * 0.25 };
      },
      { targetPages: 1, minFill: 0.9, maxFill: 1.0 },
    );
    expect(res.modelCalls).toBe(0);
    expect(res.actions.length).toBe(1);
    expect(res.resume.entries[0].bullets.some((b) => b.sourceIds.includes("acc:cal"))).toBe(true);
  });
});

describe("M18E — Accepted-decision ledger prevents critique oscillation", () => {
  it("suppresses oscillating recommendations unless substantiveOverride is true", () => {
    const ledger = recordDecision([], {
      recommendationId: "rec-1",
      versionId: "v2",
      affectedSources: ["acc:apogee"],
      action: "accepted",
      tradeOff: "Kept apogee predictor over generic project bullet",
      coverageDelta: 4,
    });
    const { kept, suppressed } = filterOscillatingRecommendations(
      [
        { id: "rec-2", title: "Remove apogee predictor", rationale: "Minor space", affectedSources: ["acc:apogee"] },
        { id: "rec-3", title: "Fix factual contradiction", rationale: "Critical", affectedSources: ["acc:apogee"], substantiveOverride: true },
      ],
      ledger,
    );
    expect(suppressed).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(kept[0].id).toBe("rec-3");
    expect(formatDecisionLedgerForPrompt(ledger)).toContain("<accepted_decisions>");
  });
});

describe("M18 End-to-End Pipeline Integration — runFreshGeneration with ATS guidance & fact-guarded reserves", () => {
  it("injects <ats_guidance> into Direct V2.1 prompt, filters hallucinated reserves via fact guard, and fits verified reserves with 0 extra calls", async () => {
    const ev: Evidence = {
      userId: "u1",
      masterVersion: 1,
      hash: "ev-int-hash",
      header: { name: "Alex Engineer", headline: "Computer Engineering Student", email: "alex@example.com", phone: "555-0100", location: "Calgary, AB", links: [] },
      summary: "",
      awards: [],
      letterPreferences: {},
      skills: [{ skillId: "sk1", name: "TypeScript", category: "Languages", verification: "user_confirmed" }],
      experiences: [
        {
          id: "exp-1",
          kind: "employment",
          source: "manual",
          title: "Software Developer Intern",
          role: "Software Developer Intern",
          organization: "Acme Corp",
          location: "Calgary, AB",
          startDate: new Date("2025-05-01"),
          endDate: new Date("2025-08-31"),
          isCurrent: false,
          description: "Backend services",
          technologies: ["TypeScript", "PostgreSQL"],
          accomplishments: [
            { id: "acc-1", text: "Built backend services in TypeScript with PostgreSQL persistence.", verification: "verified", archived: false, note: "", position: 0 },
            { id: "acc-2", text: "Added automated integration tests covering API routes and migrations.", verification: "verified", archived: false, note: "", position: 1 },
          ],
        },
      ],
    };
    const job: JobContext = {
      id: "job-int",
      postingUrl: "https://example.com/jobs/intern",
      hash: "job-int-hash",
      title: "Software Engineering Intern",
      company: "Kepler",
      locations: "Toronto, ON",
      description: "This 4-month summer internship develops backend TypeScript and PostgreSQL systems.",
      qualifications: ["TypeScript and PostgreSQL experience", "REST APIs"],
      responsibilities: ["Build reliable backend services"],
    };
    const capturedPrompts: string[] = [];
    const mockProvider = () => ({
      name: "fixture" as const,
      model: "mock",
      async generate<T>(req: { prompt: string }) {
        capturedPrompts.push(req.prompt);
        const firstExp = req.prompt.match(/\b(E\d+)\b/)?.[1] ?? "E1";
        const accMatches = [...req.prompt.matchAll(/\b(A\d+)\b/g)].map((m) => m[1]);
        const a1 = accMatches[0] ?? "A1";
        const a2 = accMatches[1] ?? a1;
        return {
          ok: true as const,
          value: {
            strategy: { roleFocus: "Backend TypeScript & Postgres", lead: [a1], excluded: [], spacePlan: "1 page", risks: [] },
            summary: { include: false, text: null, sources: [], reason: "Internship default: omit summary" },
            sectionOrder: ["education", "experience", "projects", "skills"],
            entries: [
              {
                entry: firstExp,
                reason: "Direct backend experience",
                technologies: ["TypeScript", "PostgreSQL"],
                bullets: [{ text: "Built backend services in TypeScript with PostgreSQL persistence.", sources: [a1] }],
              },
            ],
            skills: [{ group: "Languages", items: ["TypeScript"] }],
            awards: [],
            gaps: [],
            reserves: [
              { entry: firstExp, text: "Implemented automated tests with 9999% fabricated speedup.", sources: [a2], priority: 1 },
            ],
          } as unknown as T,
          usage: { provider: "fixture", model: "mock", effort: null, inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, reasoningTokens: 0, costUsd: 0, costNote: "mock", durationMs: 10 },
        };
      },
    });
    const res = await runFreshGeneration({
      evidence: ev,
      job,
      mode: "professional",
      choice: { provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "Mock" },
      makeProvider: mockProvider,
      template: "jakes",
      pageLimit: 1,
      renderer: null,
      fill: { id: "m18-test", min: 0.85, max: 0.97, maxCorrectivePasses: 0 },
      direct: directSwitches("v2", { atsGuidance: true }),
    });
    expect(res.ok).toBe(true);
    expect(capturedPrompts).toHaveLength(1);
    expect(capturedPrompts[0]).toContain('<ats_guidance source="deterministic_preliminary" role="guidance_only">');
    expect(capturedPrompts[0]).toContain("No summary section (owner format): set summary.include=false");
    if (res.ok) {
      // The fabricated 9999% reserve bullet must have been blocked by guardResume() and never added.
      const allText = res.content.entries.flatMap((e) => e.bullets.map((b) => b.text)).join(" ");
      expect(allText).not.toContain("9999%");
    }
  });

  it("routes explicit claude-code choice directly without falling back to Gemini", () => {
    const make = defaultMakeProvider();
    const p = make({ provider: "claude-code", model: "sonnet", effort: "medium", label: "Claude Sonnet" });
    expect(p.name).toBe("claude-code");
    expect(p.model).toBe("sonnet");
  });

  it("Kepler V1->V2 regression: Operation 2 suppresses unrequested internship summary and flags unexplained high-value UKF loss", async () => {
    const base = sampleResume();
    const ev: Evidence = {
      userId: "u1",
      masterVersion: 1,
      hash: "ev-kepler",
      header: base.header,
      summary: "",
      awards: [],
      letterPreferences: {},
      skills: [{ skillId: "sk1", name: "C++", category: "Languages", verification: "user_confirmed" }],
      experiences: [
        {
          id: "exp-soar",
          kind: "employment",
          source: "manual",
          title: "Avionics Software Engineer",
          role: "Avionics Software Engineer",
          organization: "SOAR",
          location: "Calgary, AB",
          startDate: new Date("2023-10-01"),
          endDate: null,
          isCurrent: true,
          description: "Student aerospace design team",
          technologies: ["C++", "STM32", "FreeRTOS"],
          accomplishments: [
            { id: "acc:ukf", text: "Implemented an Unscented Kalman Filter for altitude, velocity, and apogee estimation on STM32.", verification: "verified", archived: false, note: "", position: 0 },
            { id: "acc:apogee", text: "Re-architected embedded apogee predictor from 270 KB heap search to fit 64 KB RTOS heap.", verification: "verified", archived: false, note: "", position: 1 },
          ],
        },
      ],
    };
    const job: JobContext = {
      id: "job-kepler",
      postingUrl: "https://example.com/kepler",
      hash: "kepler-h",
      title: "Systems Engineering Intern (May 2027)",
      company: "Kepler Communications",
      locations: "Toronto, ON",
      description: "This 8-16 month internship supports satellite architecture, design, and verification.",
      qualifications: ["C++ or Python", "Embedded or aerospace systems"],
      responsibilities: ["Support satellite systems engineering"],
    };
    // Simulate legacy Op 2 trying to inject an unrequested generic summary AND dropping UKF.
    const regressiveProvider = () => ({
      name: "fixture" as const,
      model: "mock",
      async generate<T>(req: { prompt: string }) {
        const expAlias = req.prompt.match(/\b(E\d+)\b/)?.[1] ?? "E1";
        const accMatches = [...req.prompt.matchAll(/\b(A\d+)\b/g)].map((m) => m[1]);
        const apogeeAlias = accMatches[1] ?? accMatches[0] ?? "A1";
        return {
          ok: true as const,
          value: {
            strategy: { roleFocus: "Systems", lead: [apogeeAlias], excluded: [], spacePlan: "1 pg", risks: [] },
            summary: { text: "Motivated engineering student seeking an internship.", sources: [apogeeAlias] },
            order: [expAlias],
            entries: [{ entry: expAlias, bullets: [{ text: "Re-architected embedded apogee predictor from 270 KB heap search to fit 64 KB RTOS heap.", sources: [apogeeAlias] }] }],
            skills: [{ group: "Languages", items: ["C++"] }],
            gaps: [],
          } as unknown as T,
          usage: { provider: "fixture", model: "mock", effort: null, inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, reasoningTokens: 0, costUsd: 0, costNote: "mock", durationMs: 10 },
        };
      },
    });
    const res = await runGeneration({
      base,
      evidence: ev,
      job,
      mode: "professional",
      choice: { provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "Mock" },
      makeProvider: regressiveProvider,
      template: "jakes",
      renderer: null,
      fill: { id: "m18-op2", min: 0.85, max: 0.97, maxCorrectivePasses: 0 },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      // Unrequested internship summary must be stripped from the proposal!
      expect(res.proposal.changes.some((c) => c.type === "summary")).toBe(false);
      // M18 Task 5: Active regression prevention must restore the dropped high-value SOAR UKF bullet into the proposal!
      const bulletChange = res.proposal.changes.find((c) => c.type === "bullets" && c.experienceId === "exp-soar");
      expect(bulletChange?.items?.some((it) => it.sourceIds.includes("acc:ukf"))).toBe(true);
      // And when unexplainedMaterialLoss is passed to atsReadinessPolicy, aspirational readiness is blocked.
      const policy = atsReadinessPolicy({
        machineReadable: true,
        eligibilityBlocked: false,
        requiredCoveragePct: 92,
        preferredCoveragePct: 90,
        supportedTerminologyPct: 90,
        evidenceUtilizationRatio: 0.9,
        hiringScore: 92,
        unexplainedMaterialLoss: true,
      });
      expect(policy.meetsAspirationalTarget).toBe(false);
      expect(policy.warnings.some((w) => w.includes("Unexplained material evidence loss"))).toBe(true);
    }
  });

  it("renders project entries using project title rather than role", () => {
    const entry = entryFromExperience(
      {
        id: "exp-prorez",
        kind: "project",
        source: "manual",
        title: "ProRez — Personal Career Intelligence Platform",
        role: "Creator & Software Architect",
        organization: "Independent Product",
        location: "Calgary, AB",
        startDate: new Date("2026-01-01"),
        endDate: null,
        isCurrent: true,
        description: "Personal career intelligence platform.",
        technologies: ["TypeScript", "Next.js", "PostgreSQL"],
        accomplishments: [],
      },
      [{ id: "acc:pr1", text: "Architected multi-provider orchestration pipeline.", verification: "verified", archived: false, note: "", position: 0 }],
    );
    expect(entry).not.toBeNull();
    expect(entry?.section).toBe("projects");
    expect(entry?.title).toBe("ProRez — Personal Career Intelligence Platform");
  });

  it("allows technical subject matter (ProRez, ChatGPT, OpenAI, Claude, Anthropic, LLMs) while blocking document-generation metadata", () => {
    const clean = sampleResume({
      entries: [
        {
          experienceId: "exp-prorez",
          section: "projects",
          title: "ProRez — Personal Career Intelligence Platform",
          organization: "Independent Product",
          location: "Calgary, AB",
          dates: "Jan. 2026 – Present",
          technologies: "TypeScript, Next.js, PostgreSQL",
          bullets: [
            { id: "b1", text: "Architected ProRez multi-provider orchestration with OpenAI, Anthropic Claude, and ChatGPT evaluation workflows.", sourceIds: ["acc:pr1"], origin: "ai" },
            { id: "b2", text: "Benchmarked large language models for deterministic JSON extraction and verification.", sourceIds: ["acc:pr1"], origin: "ai" },
          ],
        },
      ],
    });
    expect(resumeContentChecks(clean).find((c) => c.id === "branding")?.status).toBe("pass");
    const ev: Evidence = {
      userId: "u1", masterVersion: 1, hash: "h", header: clean.header, summary: "", awards: [], letterPreferences: {},
      skills: [
        { skillId: "typescript", name: "TypeScript", category: "Languages", verification: "user_confirmed" },
        { skillId: "next", name: "Next.js", category: "Frontend", verification: "user_confirmed" },
        { skillId: "postgresql", name: "PostgreSQL", category: "Databases", verification: "user_confirmed" },
      ],
      experiences: [{
        id: "exp-prorez", kind: "project", source: "manual", title: "ProRez — Personal Career Intelligence Platform",
        role: "Creator", organization: "Independent Product", location: "Calgary, AB",
        startDate: new Date("2026-01-01"), endDate: null, isCurrent: true, description: "", technologies: ["TypeScript", "Next.js", "PostgreSQL"],
        accomplishments: [{ id: "acc:pr1", text: "Architected ProRez multi-provider orchestration with OpenAI, Anthropic Claude, ChatGPT, and large language models.", verification: "verified", archived: false, note: "", position: 0 }],
      }],
    };
    expect(guardResume(clean, ev).filter((i) => i.kind === "branding")).toHaveLength(0);

    for (const metaText of [
      "Generated by ChatGPT.",
      "Generated by ProRez.",
      "As an AI language model, I am pleased to apply.",
      "AI-generated resume tailored to this role.",
    ]) {
      const leaked = sampleResume({ summary: { text: metaText, sourceIds: [], origin: "ai" } });
      expect(resumeContentChecks(leaked).find((c) => c.id === "branding")?.status).toBe("fail");
      expect(guardResume(leaked, ev).some((i) => i.kind === "branding" && i.severity === "blocking")).toBe(true);
    }
  });

  it("does not match Windows OS on sliding/time windows while still matching genuine Windows OS mentions", () => {
    for (const nonOs of [
      "Evaluated sensor anomalies across sliding windows and time windows.",
      "Configured debounce windows and retry windows for alert cancellation.",
      "Sliding Windows for real-time telemetry aggregation.",
    ]) {
      expect(skillMentions(nonOs).some((m) => m.skillId === "windows")).toBe(false);
    }
    for (const realOs of [
      "Deployed background services on Windows 11 and Windows Server.",
      "Cross-platform CLI supporting Linux and Windows.",
      "Experience with linux or windows environments.",
      "Microsoft Windows kernel debugging.",
    ]) {
      expect(skillMentions(realOs).some((m) => m.skillId === "windows")).toBe(true);
    }
  });

  it("accepts grounded Voice Profile motivation paraphrases while still flagging invented motivations", () => {
    const base = sampleResume();
    const voiceProfile = {
      version: 1,
      items: [
        { id: "v1", kind: "motivation", text: "Finds satisfaction in persisting through unsuccessful attempts until discovering a breakthrough.", status: "owner_confirmed", scope: "reusable", scopeKey: null, evidenceIds: [], source: "owner", updatedAt: "2026-12-09" },
        { id: "v2", kind: "motivation", text: "Enjoys understanding root causes and engineering mechanisms behind difficult problems.", status: "owner_confirmed", scope: "reusable", scopeKey: null, evidenceIds: [], source: "owner", updatedAt: "2026-12-09" },
      ],
      style: {},
      samples: [],
    };
    const ev: Evidence = {
      userId: "u1", masterVersion: 1, hash: "h", header: base.header, summary: "", awards: [],
      letterPreferences: { voiceProfile } as Evidence["letterPreferences"],
      skills: [], experiences: [],
    };
    const mkLetter = (text: string) => ({
      kind: "cover_letter" as const, header: base.header, date: "December 11, 2026",
      recipient: { company: "Affirm", lines: ["Hiring Team"] }, greeting: "Dear Affirm Hiring Team,",
      paragraphs: [{ id: "p1", text, sourceIds: [], origin: "ai" as const }],
      closing: "Sincerely,", signature: base.header.name, tone: "concise" as const, length: "standard" as const,
    });
    const job = { title: "Software Engineer I, Backend", company: "Affirm", text: "Build reliable backend services." };

    // Grounded paraphrase of Voice Profile v1.0 (even when opts.motivations is omitted, falls back to evidence.letterPreferences)
    const grounded = guardLetter(mkLetter("I enjoy working through failed attempts until I understand the mechanism well enough to fix the problem."), ev, job);
    expect(grounded.filter((i) => i.kind === "unsupported_motivation")).toHaveLength(0);

    // Invented company motivation must still be flagged as warning
    const invented = guardLetter(mkLetter("I am drawn to Affirm's mission to deliver honest financial products to consumers."), ev, job);
    expect(invented.some((i) => i.kind === "unsupported_motivation" && i.severity === "warning")).toBe(true);

    // Strong invented personal history must still be blocking
    const fabricatedHistory = guardLetter(mkLetter("I have always dreamed of building fintech payment systems since high school."), ev, job);
    expect(fabricatedHistory.some((i) => i.kind === "unsupported_motivation" && i.severity === "blocking")).toBe(true);
  });
});
