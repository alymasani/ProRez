import { summaryRequested } from "../studio/presentation";
import { describe, expect, it } from "vitest";
import { defaultFormat } from "../studio/format";
import type { Evidence } from "../studio/master";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../studio/providers";
import { independentEvidencePack, scoreAccomplishmentForJob } from "./evidence";
import {
  assembleFreshResume,
  freshResumeOutputSchema,
  runFreshGeneration,
  type FreshResumeOutput,
} from "./fresh-generation";
import { interpretJob } from "./job";
import { buildEducationEntries, evidenceInventory, freshScaffold, planFreshResume } from "./plan";
import { intelConfigFromEnv, modelFor } from "./config";

function richEvidence(): Evidence {
  return {
    userId: "user-m14b-test",
    masterVersion: 1,
    hash: "ev-hash-m14b-test",
    header: {
      name: "Sam Rivera",
      headline: "Software Engineering Student",
      email: "sam@example.com",
      phone: "+1 403 555 0100",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "https://github.com/samrivera" }],
    },
    summary: "Generic master summary that should never leak into independent generation.",
    letterPreferences: {},
    skills: [
      { skillId: "sk-py", name: "Python", category: "Languages", verification: "user_confirmed" },
      { skillId: "sk-sql", name: "PostgreSQL", category: "Databases", verification: "user_confirmed" },
      { skillId: "sk-spark", name: "Apache Spark", category: "Data", verification: "user_confirmed" },
      { skillId: "sk-dbt", name: "dbt", category: "Data", verification: "user_confirmed" },
      { skillId: "sk-c", name: "C", category: "Languages", verification: "user_confirmed" },
      { skillId: "sk-cpp", name: "C++", category: "Languages", verification: "user_confirmed" },
      { skillId: "sk-rtos", name: "FreeRTOS", category: "Embedded", verification: "user_confirmed" },
      { skillId: "sk-can", name: "CAN Bus", category: "Embedded", verification: "user_confirmed" },
      { skillId: "sk-unverified", name: "Kubernetes", category: "Cloud", verification: "unverified" },
    ],
    awards: [
      { text: "Dean's List 2025", verification: "verified" },
      { text: "Unverified Hackathon Rumor", verification: "unverified" },
    ],
    experiences: [
      {
        id: "exp-edu",
        kind: "education",
        title: "BSc Software Engineering",
        organization: "Example University",
        role: "BSc Software Engineering",
        location: "Calgary, AB",
        startDate: new Date("2022-09-01T00:00:00Z"),
        endDate: new Date("2027-05-31T00:00:00Z"),
        isCurrent: false,
        technologies: [],
        description: "",
        source: "manual",
        accomplishments: [
          { id: "acc-edu-dup", text: "Expected Graduation: May 2027", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-edu-gpa", text: "GPA 3.92/4.00; relevant coursework in Distributed Systems and Database Internals", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
      {
        id: "exp-data-job",
        kind: "employment",
        title: "Data & Software Intern",
        organization: "Northwind Energy",
        role: "Data & Software Intern",
        location: "Calgary, AB",
        startDate: new Date("2025-05-01T00:00:00Z"),
        endDate: new Date("2025-08-31T00:00:00Z"),
        isCurrent: false,
        technologies: ["Python", "PostgreSQL", "Apache Spark", "dbt"],
        description: "Built production analytics ETL pipelines and telemetry warehouses.",
        source: "manual",
        accomplishments: [
          { id: "acc-d1", text: "Cut daily ETL pipeline runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-d2", text: "Authored 18 incremental dbt models with automated schema tests serving 4 operations teams", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-d3", text: "Built Spark batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs", verification: "verified", note: "", archived: false, position: 2 },
          { id: "acc-d4", text: "Maintained internal wiki documentation for onboarding interns", verification: "verified", note: "", archived: false, position: 3 },
          { id: "acc-d-unver", text: "Deployed Kubernetes multi-region cluster", verification: "unverified", note: "", archived: false, position: 4 },
        ],
      },
      {
        id: "exp-embedded-club",
        kind: "project",
        title: "Avionics Flight Computer Firmware",
        organization: "University Rocketry Team",
        role: "Firmware Lead",
        location: "Calgary, AB",
        startDate: new Date("2024-09-01T00:00:00Z"),
        endDate: null,
        isCurrent: true,
        technologies: ["C", "C++", "FreeRTOS", "CAN Bus"],
        description: "Real-time STM32 avionics telemetry and recovery firmware.",
        source: "manual",
        accomplishments: [
          { id: "acc-e1", text: "Engineered FreeRTOS telemetry firmware in C/C++ sampling IMU and barometric sensors at 1 kHz with 0.2 ms jitter", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-e2", text: "Implemented CAN Bus packet framing and CRC validation across 4 avionics boards during static fire tests", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-e3", text: "Reduced flash memory footprint by 28% through zero-allocation ring buffers and DMA transfers", verification: "verified", note: "", archived: false, position: 2 },
        ],
      },
      {
        id: "exp-mixed-proj",
        kind: "project",
        title: "Campus Transit Companion",
        organization: "Personal Project",
        role: "Creator",
        location: "",
        startDate: new Date("2025-01-01T00:00:00Z"),
        endDate: new Date("2025-04-30T00:00:00Z"),
        isCurrent: false,
        technologies: ["Python", "PostgreSQL"],
        description: "Small student utility with one standout data pipeline component.",
        source: "manual",
        accomplishments: [
          { id: "acc-m1", text: "Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k bus positions/day with 99.8% uptime", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-m2", text: "Created color themes for light and dark UI modes", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
    ],
  };
}

const DATA_JOB = {
  id: "job-data-1",
  title: "Data Engineering Intern",
  company: "Rivian",
  description: [
    "We are seeking a Data Engineering Intern to build reliable ETL pipelines and analytics warehouses.",
    "Required qualifications:",
    "- Strong proficiency in Python and SQL / PostgreSQL.",
    "- Experience with Apache Spark, dbt, and large-scale batch or streaming ingestion pipelines.",
    "- Data quality testing and schema validation.",
  ].join("\n"),
  responsibilities: ["Build ETL pipelines", "Maintain analytics warehouses"],
  qualifications: ["Python", "PostgreSQL", "Apache Spark", "dbt", "ETL pipelines"],
  locations: "Palo Alto, CA",
  postingUrl: "https://jobs.example.com/rivian/data",
  completeness: { status: "complete" as const, message: null },
  hash: "job-hash-data",
};

const EMBEDDED_JOB = {
  id: "job-emb-1",
  title: "Embedded Firmware Engineering Intern",
  company: "AeroDynamics Corp",
  description: [
    "Join our flight systems team to build real-time embedded firmware.",
    "Required qualifications:",
    "- Proficiency in C and C++ for microcontrollers.",
    "- Hands-on experience with FreeRTOS, DMA, and CAN Bus communications.",
    "- Experience with sensor telemetry and low-latency hardware debugging.",
  ].join("\n"),
  responsibilities: ["Develop STM32 telemetry firmware"],
  qualifications: ["C", "C++", "FreeRTOS", "CAN Bus", "DMA"],
  locations: "Calgary, AB",
  postingUrl: "https://jobs.example.com/aero/emb",
  completeness: { status: "complete" as const, message: null },
  hash: "job-hash-embedded",
};

function mockProvider(handler: (prompt: string, system: string, callIndex: number) => unknown): {
  provider: StudioProvider;
  prompts: { system: string; prompt: string }[];
} {
  const prompts: { system: string; prompt: string }[] = [];
  const provider: StudioProvider = {
    name: "codex",
    model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const idx = prompts.length;
      prompts.push({ system: req.system, prompt: req.prompt });
      const raw = handler(req.prompt, req.system, idx);
      const usage = {
        provider: "codex",
        model: "gpt-6.2-sol",
        requestedModel: "gpt-6.2-sol",
        modelVerified: false,
        effort: "medium",
        inputTokens: 400,
        outputTokens: 250,
        costUsd: 0,
        costNote: "mock",
      };
      const parsed = req.schema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, error: `Schema mismatch: ${parsed.error.message}`, usage };
      }
      return { ok: true, value: parsed.data, usage };
    },
  };
  return { provider, prompts };
}

function validFreshPayload(
  packAliases: { toAlias: Map<string, string> },
  opts: { includeSummary?: boolean; includeSkills?: boolean; includeAwards?: boolean; extraEntry?: boolean } = {},
): FreshResumeOutput {
  const eData = packAliases.toAlias.get("exp-data-job")!;
  const aD1 = packAliases.toAlias.get("acc-d1")!;
  const aD2 = packAliases.toAlias.get("acc-d2")!;
  const aD3 = packAliases.toAlias.get("acc-d3")!;
  const eMix = packAliases.toAlias.get("exp-mixed-proj")!;
  const aM1 = packAliases.toAlias.get("acc-m1")!;

  const eEmb = packAliases.toAlias.get("exp-embedded-club");

  return {
    strategy: {
      roleFocus: "Data Engineering & Analytics Pipelines",
      lead: [aD1, aD2, aD3],
      excluded: eEmb ? [{ entry: eEmb, why: "Avionics firmware is less relevant than direct ETL pipeline work." }] : [],
      spacePlan: "Allocate 3 bullets to Northwind Energy and 1 to Campus Transit ingestion pipeline.",
      risks: [],
    },
    summary: opts.includeSummary
      ? {
          include: true,
          text: "Software engineering student focused on Python, PostgreSQL, Spark, and dbt data pipelines.",
          sources: [aD1, aD2],
          reason: "Connects data pipeline track record directly to role.",
        }
      : {
          include: false,
          text: null,
          sources: [],
          reason: "Omitted so verified data engineering bullets get full 1-page priority.",
        },
    sectionOrder: ["summary", "education", "experience", "projects", "skills", "awards"],
    entries: [
      {
        entry: eData,
        technologies: ["Python", "PostgreSQL", "Apache Spark", "dbt"],
        bullets: [
          { text: "Cut daily ETL runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning.", sources: [aD1] },
          { text: "Authored 18 incremental dbt models with automated schema tests serving 4 operations teams.", sources: [aD2] },
          { text: "Built Apache Spark batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs.", sources: [aD3] },
        ],
        reason: "Direct production data engineering experience.",
      },
      ...(opts.extraEntry !== false
        ? [
            {
              entry: eMix,
              technologies: ["Python", "PostgreSQL"],
              bullets: [
                { text: "Designed a streaming GTFS-RT ingestion pipeline in Python and PostgreSQL processing 250k positions/day at 99.8% uptime.", sources: [aM1] },
              ],
              reason: "Directly demonstrates streaming ingestion in Python and PostgreSQL.",
            },
          ]
        : []),
    ],
    skills: opts.includeSkills === false ? [] : [{ group: "Data & Languages", items: ["Python", "PostgreSQL", "Apache Spark", "dbt"] }],
    awards: opts.includeAwards ? ["Dean's List 2025"] : [],
    gaps: [{ requirement: "Airflow", importance: "preferred", note: "No verified orchestration evidence in master record." }],
  };
}

describe("M14B independent evidence retrieval & clean-slate planner", () => {
  it("B4/B5: independentEvidencePack contains zero starter-draft anchoring and scores individual accomplishments", () => {
    const ev = richEvidence();
    const job = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, job, DATA_JOB.description, { pageLimit: 1 });

    // Zero base/current anchoring
    expect(pack.text).not.toContain("in current résumé");
    expect(pack.text).not.toContain("(shown)");
    expect(pack.text).not.toContain("OWNER'S MASTER SUMMARY");
    expect(pack.text).not.toContain(ev.summary);

    // Unverified accomplishment & unverified skill are never exposed as eligible
    expect(pack.aliases.toAlias.has("acc-d-unver")).toBe(false);
    expect(pack.text).not.toContain("Deployed Kubernetes multi-region cluster");

    // Individual accomplishment scoring strongly prefers data pipeline bullet over UI theme bullet in same mixed project
    const mixExp = ev.experiences.find((e) => e.id === "exp-mixed-proj")!;
    const jobWords = new Set(DATA_JOB.description.toLowerCase().match(/[a-z0-9+#.-]{2,}/g) ?? []);
    const sPipeline = scoreAccomplishmentForJob(mixExp.accomplishments[0], mixExp, job, jobWords);
    const sTheme = scoreAccomplishmentForJob(mixExp.accomplishments[1], mixExp, job, jobWords);
    expect(sPipeline).toBeGreaterThan(sTheme + 0.15);
    // Standout accomplishment in mixed project is retained in pack
    expect(pack.aliases.toAlias.has("acc-m1")).toBe(true);
  });

  it("B7: buildEducationEntries deduplicates redundant graduation-date bullets while keeping GPA/coursework", () => {
    const ev = richEvidence();
    const edu = buildEducationEntries(ev);
    expect(edu).toHaveLength(1);
    const texts = edu[0].bullets.map((b) => b.text);
    expect(texts.some((t) => /Expected Graduation/i.test(t))).toBe(false);
    expect(texts.some((t) => /GPA 3\.92/i.test(t))).toBe(true);
  });

  it("B7: planFreshResume selects meaningfully different evidence for Data Engineering vs Embedded jobs", () => {
    const ev = richEvidence();
    const layout = defaultFormat("jakes");

    const dataInterp = interpretJob(DATA_JOB);
    const dataPack = independentEvidencePack(ev, dataInterp, DATA_JOB.description, { pageLimit: 1 });
    const dataInv = evidenceInventory({ evidence: ev, ranked: dataPack.ranked, aliases: dataPack.aliases, context: null, layout, job: dataInterp, jobText: DATA_JOB.description });
    const dataPlan = planFreshResume(dataInv, ev, layout, 1);

    const embInterp = interpretJob(EMBEDDED_JOB);
    const embPack = independentEvidencePack(ev, embInterp, EMBEDDED_JOB.description, { pageLimit: 1 });
    const embInv = evidenceInventory({ evidence: ev, ranked: embPack.ranked, aliases: embPack.aliases, context: null, layout, job: embInterp, jobText: EMBEDDED_JOB.description });
    const embPlan = planFreshResume(embInv, ev, layout, 1);

    // Clean scaffold has zero pre-seeded experience or project entries
    const scaffold = freshScaffold(ev, 1);
    expect(scaffold.entries.every((e) => e.section === "education")).toBe(true);
    expect(scaffold.summary.text).toBe("");

    // Top-selected evidence genuinely shifts by job domain
    expect(dataPlan.selected.slice(0, 3).map((x) => x.experienceId)).toContain("exp-data-job");
    expect(embPlan.selected.slice(0, 3).map((x) => x.experienceId)).toContain("exp-embedded-club");
    expect(dataPlan.selected[0].id).not.toBe(embPlan.selected[0].id);
  });
});

describe("M14B assembleFreshResume validation & explicit omit semantics", () => {
  it("B6/B8: respects explicit omit for summary, skills, and awards and locks protected fields deterministically", () => {
    const ev = richEvidence();
    const job = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, job, DATA_JOB.description, { pageLimit: 1 });
    const payload = validFreshPayload(pack.aliases, { includeSummary: false, includeSkills: false, includeAwards: false });
    expect(freshResumeOutputSchema.safeParse(payload).success).toBe(true);

    const res = assembleFreshResume(payload, ev, pack.aliases, 1);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.content.summary.text).toBe("");
    expect(res.content.skills).toEqual([]);
    expect(res.content.awards).toEqual([]);
    expect(res.content.sectionOrder).not.toContain("summary");
    expect(res.content.sectionOrder).not.toContain("skills");
    expect(res.content.sectionOrder).not.toContain("awards");
    expect(res.content.sectionOrder).toContain("experience");
    expect(res.content.sectionOrder).toContain("education");

    // Protected fields come deterministically from master record
    const dataEntry = res.content.entries.find((e) => e.experienceId === "exp-data-job")!;
    expect(dataEntry.organization).toBe("Northwind Energy");
    expect(dataEntry.title).toBe("Data & Software Intern");
    expect(dataEntry.dates).toMatch(/May 2025.*Aug/);
  });

  it("never adds a summary the writer chose on its own; only an owner request allows one", () => {
    const ev = richEvidence();
    const pack = independentEvidencePack(ev, interpretJob(DATA_JOB), DATA_JOB.description, { pageLimit: 1 });
    const payload = validFreshPayload(pack.aliases, { includeSummary: true });
    const auto = assembleFreshResume(payload, ev, pack.aliases, 1);
    const asked = assembleFreshResume(payload, ev, pack.aliases, 1, true);
    expect(auto.ok && auto.content.summary.text).toBe("");
    expect(auto.ok && auto.content.sectionOrder).not.toContain("summary");
    expect(asked.ok && asked.content.summary.text.length).toBeGreaterThan(15);
    for (const t of [undefined, "", "Focus on Python", "Remove the summary", "Do not add a professional summary"]) expect(summaryRequested(t)).toBe(false);
    expect(summaryRequested("Add a short summary")).toBe(true);
  });

  it("B8/B9: rejects unknown aliases, cross-entry citations, and unverified skills cleanly without falling back to baseResume", () => {
    const ev = richEvidence();
    const job = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, job, DATA_JOB.description, { pageLimit: 1 });
    const bad = validFreshPayload(pack.aliases, { includeSummary: true, includeSkills: true });
    // Inject cross-entry citation (embedded accomplishment cited under data job!)
    const aEmb = pack.aliases.toAlias.get("acc-e1")!;
    bad.entries[0].bullets = [
      { text: "Invented bullet citing another entry.", sources: [aEmb] },
      { text: "Invented bullet citing unknown alias.", sources: ["A999"] },
    ];
    bad.entries = [bad.entries[0]];
    // Also attempt unverified skill
    bad.skills = [{ group: "Cloud", items: ["Kubernetes", "Python"] }];

    const res = assembleFreshResume(bad, ev, pack.aliases, 1);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errors.length).toBeGreaterThan(0);
    expect(res.dropped.some((d) => /Kubernetes/i.test(d))).toBe(true);
  });
});

describe("M14B runFreshGeneration pipeline", () => {
  it("B1/B9/B10: generates independently with NO base resume, records immutable GenerationInputsMeta, and never leaks base prompts", async () => {
    const ev = richEvidence();
    const fmt = defaultFormat("jakes");
    const jobInterp = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, jobInterp, DATA_JOB.description, { pageLimit: 1 });
    const { provider, prompts } = mockProvider(() => validFreshPayload(pack.aliases, { includeSummary: false, includeAwards: true }));

    const result = await runFreshGeneration({
      evidence: ev,
      job: DATA_JOB,
      template: fmt,
      pageLimit: 1,
      mode: "professional",
      choice: modelFor("professional", intelConfigFromEnv(), "generate"),
      makeProvider: () => provider,
      instruction: "Focus on ETL throughput and dbt testing.",
      renderer: null,
      fill: { id: "test-fill", min: 0.45, max: 0.95, maxCorrectivePasses: 1 },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Never leaks starter-draft framing in prompts
    expect(prompts.length).toBe(1);
    expect(prompts[0].prompt).not.toContain("CURRENT RÉSUMÉ");
    expect(prompts[0].prompt).not.toContain("in current résumé");
    expect(prompts[0].prompt).toContain("Focus on ETL throughput and dbt testing.");

    // Result has valid content, page metrics, and immutable input provenance
    expect(result.content.pageLimit).toBe(1);
    expect(result.content.summary.text).toBe("");
    expect(result.content.awards).toEqual([]); // the owner's format has no Awards section, even when the writer returns one
    expect(result.content.sectionOrder).not.toContain("awards");
    expect(result.pages).toMatchObject({ target: 1, final: 1 });
    expect(result.inputs).toMatchObject({
      jobHash: DATA_JOB.hash,
      evidenceHash: ev.hash,
      pageLimit: 1,
      mode: "professional",
    });
    expect(result.inputs.instructionHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("B9: runs at most one bounded repair call on invalid Call 1 and fails cleanly when repair also fails", async () => {
    const ev = richEvidence();
    const fmt = defaultFormat("jakes");
    const jobInterp = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, jobInterp, DATA_JOB.description, { pageLimit: 1 });

    // Case 1: Call 1 invalid, repair succeeds
    const recover = mockProvider((_prompt, _sys, idx) => {
      if (idx === 0) {
        return { ...validFreshPayload(pack.aliases), entries: [{ entry: "E999", technologies: [], bullets: [{ text: "Bad entry bullet text here", sources: ["A999"] }], reason: "Bad" }] };
      }
      return validFreshPayload(pack.aliases);
    });
    const ok = await runFreshGeneration({
      evidence: ev,
      job: DATA_JOB,
      template: fmt,
      pageLimit: 1,
      mode: "professional",
      choice: modelFor("professional", intelConfigFromEnv(), "generate"),
      makeProvider: () => recover.provider,
      renderer: null,
      fill: { id: "test-fill", min: 0.45, max: 0.95, maxCorrectivePasses: 1 },
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.repairs).toBe(1);
    expect(recover.prompts.length).toBe(2);

    // Case 2: Both Call 1 and repair invalid -> fails cleanly (NEVER falls back to baseResume)
    const alwaysBad = mockProvider(() => ({
      ...validFreshPayload(pack.aliases),
      entries: [{ entry: "E999", technologies: [], bullets: [{ text: "Bad entry bullet text here", sources: ["A999"] }], reason: "Bad" }],
    }));
    const failed = await runFreshGeneration({
      evidence: ev,
      job: DATA_JOB,
      template: fmt,
      pageLimit: 1,
      mode: "professional",
      choice: modelFor("professional", intelConfigFromEnv(), "generate"),
      makeProvider: () => alwaysBad.provider,
      renderer: null,
    });
    expect(failed.ok).toBe(false);
    expect(alwaysBad.prompts.length).toBe(2); // 1 initial + 1 bounded repair max
  });

  it("B7/B8: triggers bounded expand pass when page is underfilled, and condense pass on overflow", async () => {
    const ev = richEvidence();
    const fmt = defaultFormat("jakes");
    const jobInterp = interpretJob(DATA_JOB);
    const pack = independentEvidencePack(ev, jobInterp, DATA_JOB.description, { pageLimit: 1 });

    // Underfilled on Call 1 (1 short entry, estimated fill well below 0.85) -> expand pass adds second entry + summary
    const expandMock = mockProvider((_prompt, _sys, idx) =>
      idx === 0
        ? validFreshPayload(pack.aliases, { extraEntry: false, includeSummary: false })
        : validFreshPayload(pack.aliases, { extraEntry: true, includeSummary: false, includeAwards: true }),
    );
    const expanded = await runFreshGeneration({
      evidence: ev,
      job: DATA_JOB,
      template: fmt,
      pageLimit: 1,
      mode: "professional",
      choice: modelFor("professional", intelConfigFromEnv(), "generate"),
      makeProvider: () => expandMock.provider,
      renderer: null,
      fill: { id: "test-fill-expand", min: 0.85, max: 0.96, maxCorrectivePasses: 1 },
    });
    expect(expanded.ok).toBe(true);
    if (expanded.ok) {
      expect(expanded.correction.kind).toBe("expand");
      expect(expanded.correction.status).toBe("accepted");
      expect(expanded.content.entries.some((e) => e.experienceId === "exp-mixed-proj")).toBe(true);
    }

    // Overflow on Call 1 (12 verbose bullets across entries -> estimated 2 pages) -> condense pass trims to 1 page
    const verbosePayload = validFreshPayload(pack.aliases, { includeSummary: true, extraEntry: true, includeAwards: true });
    const eData = pack.aliases.toAlias.get("exp-data-job")!;
    const aD1 = pack.aliases.toAlias.get("acc-d1")!;
    const aD2 = pack.aliases.toAlias.get("acc-d2")!;
    const aD3 = pack.aliases.toAlias.get("acc-d3")!;
    const eEmb = pack.aliases.toAlias.get("exp-embedded-club")!;
    const aE1 = pack.aliases.toAlias.get("acc-e1")!;
    const aE2 = pack.aliases.toAlias.get("acc-e2")!;
    const aE3 = pack.aliases.toAlias.get("acc-e3")!;
    const pad = " engineered with comprehensive automated regression verification, strict schema validation, detailed telemetry monitoring, and reproducible production deployment workflows across multiple engineering teams and several regional operations centres.";
    verbosePayload.entries = [
      {
        entry: eData,
        technologies: ["Python", "PostgreSQL", "Apache Spark", "dbt"],
        reason: "Primary role",
        bullets: [
          { text: `Cut daily ETL runtime from 42 minutes to 4 minutes across 12M telemetry rows using Python and PostgreSQL partitioning${pad}`, sources: [aD1] },
          { text: `Authored 18 incremental dbt models with automated schema tests serving 4 operations teams${pad}`, sources: [aD2] },
          { text: `Built Apache Spark batch ingestion jobs processing 80 GB/day of smart-meter readings with zero missed SLAs${pad}`, sources: [aD3] },
          { text: `Optimized PostgreSQL table partitioning and indexing across 12M telemetry rows for Python ETL workloads${pad}`, sources: [aD1] },
          { text: `Validated 18 dbt transformation models with automated schema assertions for 4 operations teams${pad}`, sources: [aD2] },
          { text: `Scaled Spark ingestion throughput to 80 GB/day of smart-meter telemetry with zero missed SLAs${pad}`, sources: [aD3] },
        ],
      },
      {
        entry: eEmb,
        technologies: ["C", "C++", "FreeRTOS", "CAN Bus"],
        reason: "Secondary systems work",
        bullets: [
          { text: `Engineered FreeRTOS telemetry firmware in C/C++ sampling IMU and barometric sensors at 1 kHz with 0.2 ms jitter${pad}`, sources: [aE1] },
          { text: `Implemented CAN Bus packet framing and CRC validation across 4 avionics boards during static fire tests${pad}`, sources: [aE2] },
          { text: `Reduced flash memory footprint by 28% through zero-allocation ring buffers and DMA transfers${pad}`, sources: [aE3] },
          { text: `Verified 1 kHz IMU telemetry acquisition under FreeRTOS in C/C++ maintaining 0.2 ms jitter${pad}`, sources: [aE1] },
          { text: `Tested CAN Bus framing and CRC recovery across 4 avionics boards in static fire campaigns${pad}`, sources: [aE2] },
        ],
      },
      ...verbosePayload.entries.slice(1),
    ];
    const condenseMock = mockProvider((_prompt, _sys, idx) =>
      idx === 0 ? verbosePayload : validFreshPayload(pack.aliases, { includeSummary: false, extraEntry: true }),
    );
    const condensed = await runFreshGeneration({
      evidence: ev,
      job: DATA_JOB,
      template: fmt,
      pageLimit: 1,
      mode: "professional",
      choice: modelFor("professional", intelConfigFromEnv(), "generate"),
      makeProvider: () => condenseMock.provider,
      renderer: null,
      fill: { id: "test-fill", min: 0.45, max: 0.95, maxCorrectivePasses: 1 },
    });
    expect(condensed.ok).toBe(true);
    if (condensed.ok) {
      expect(condensed.correction.kind).toBe("condense");
      expect(condensed.correction.status).toBe("accepted");
      expect(condensed.pages.final).toBe(1);
    }
  });
});
