/** Cover Letter Studio V2 (offline): Personal Intelligence, employer sources, v4 checks, v4 writer/reviewer wiring, flags. */
import { describe, expect, it } from "vitest";
import { intelConfigFromEnv, letterReviewFromEnv, letterWriterFromEnv, LETTER_CATEGORIES, modelFor } from "../intelligence/config";
import { employerSources, jobQuotables, ownerSources, verifyQuotes } from "../intelligence/employer-sources";
import { englishPosting } from "../intelligence/letter-context";
import { letterV4Checks } from "../intelligence/letter-v4";
import { runLetterGeneration, runLetterReview } from "../intelligence/pipeline";
import type { LetterContent } from "./content";
import { letterSettings } from "./letter-settings";
import { buildLetterV4Context } from "./letter-v4-context";
import { addPersonalItem, applicableAttribution, applyPersonalAction, mergePersonalItems, parsePersonalProfileMarkdown, personalBlock, selectPersonalContext } from "./personal-intelligence";
import type { JobContext } from "./proposals";
import type { GenerateRequest, StudioProvider } from "./providers";
import { letterScaffold } from "./service";
import { sampleEvidence } from "./test-fixtures";
import { applicableItems, emptyVoiceProfile, voiceBlock, voiceItemSchema, type VoiceItem, type VoiceProfile } from "./voice-profile";
import { applyImports } from "../../scripts/cl/personal-intelligence";

const NOW = new Date("2026-12-18T12:00:00Z");
const item = (over: Partial<VoiceItem> & Pick<VoiceItem, "id" | "kind" | "text">): VoiceItem => voiceItemSchema.parse({ status: "owner_confirmed", scope: "reusable", updatedAt: NOW.toISOString(), ...over });
const profile = (items: VoiceItem[], extra: Partial<VoiceProfile> = {}): VoiceProfile => ({ ...emptyVoiceProfile(), items, ...extra });
const target = { applicationId: "app-1", company: "Acme Robotics" };
const job = (description: string, over: Partial<JobContext> = {}): JobContext => ({ id: "job-1", title: "Robotics Software Intern", company: "Acme Robotics", description, responsibilities: [], qualifications: [], postingUrl: null, hash: "h1", locations: "Calgary, AB", ...over });

const ROBOTICS_JD = "At Acme Robotics, we believe automation should take the dull, repetitive work off people's hands. You will help build embedded control software for warehouse robots in C++ and ROS. We value engineers who dig into hard problems. Acme Robotics is an equal opportunity employer and will accommodate applicants.";
const PI: VoiceItem[] = [
  item({ id: "i1", ref: "OC-PHILOSOPHY", kind: "philosophy", certainty: "confirmed_fact", text: "I enjoy building tools and automations that remove repetitive tasks, including robotics and home automation.", tags: ["automation", "robotics"] }),
  item({ id: "i2", ref: "OC-INTERESTS-PERSONAL", kind: "interest", certainty: "confirmed_fact", text: "Synthetic hobby A; synthetic hobby B.", tags: ["hobby-a", "hobby-b"] }),
  item({ id: "i3", ref: "OC-AMBITION", kind: "aspiration", certainty: "confirmed_aspiration", text: "I want to understand systems deeply enough to diagnose underlying problems.", tags: ["systems", "debugging"] }),
  item({ id: "i4", ref: "P05", kind: "motivation", certainty: "supported_interpretation", text: "INTERPRETATION-SHOULD-NOT-APPEAR loves warehouses.", tags: ["robotics"] }),
  item({ id: "i5", ref: "P06", kind: "interest", status: "unconfirmed", text: "UNCONFIRMED-SHOULD-NOT-APPEAR robotics fan.", tags: ["robotics"] }),
  item({ id: "i6", ref: "OC-ORIGIN", kind: "anecdote", certainty: "confirmed_fact", text: "A community Python course where I spent two days building a quiz app.", tags: ["python"] }),
];

describe("Personal Intelligence: what reaches a writer", () => {
  it("only owner-confirmed facts, aspirations and documented evidence are applicable", () => {
    const ids = applicableItems(profile(PI), target).map((i) => i.id);
    expect(ids).toEqual(["i1", "i2", "i3", "i6"]);
  });

  it("selects job-relevant items first and drops unrelated personal interests", () => {
    const sel = selectPersonalContext(profile(PI), target, job(ROBOTICS_JD));
    const refs = sel.map((s) => s.item.ref);
    expect(refs[0]).toBe("OC-PHILOSOPHY");
    expect(refs).not.toContain("OC-INTERESTS-PERSONAL");
    expect(refs).not.toContain("P05");
    expect(refs).not.toContain("P06");
  });

  it("always supplies ambitions, never one from another field, and caps anecdotes", () => {
    const items = [
      ...["A01", "A02", "A03", "A04", "A05"].map((ref) => item({ id: ref, ref, kind: "anecdote", certainty: "documented_evidence", text: `Frontend web app product with React backend APIs and testing ${ref}.` })),
      item({ id: "g1", ref: "P04", kind: "aspiration", certainty: "confirmed_aspiration", text: "Wants to become an engineer who writes dependable code." }),
      item({ id: "g2", ref: "P06", kind: "aspiration", certainty: "confirmed_aspiration", text: "Excited by robotics and wants to create machinery." }),
      item({ id: "g3", ref: "P13", kind: "identity", text: "Wants to learn in a new environment and improve." }),
    ];
    const refs = selectPersonalContext(profile(items), target, job("Build React frontend web apps with backend APIs and testing.", { title: "Frontend Developer", company: "Shop Co" })).map((s) => s.item.ref!);
    expect(refs).toEqual(expect.arrayContaining(["P04", "P13"]));
    expect(refs).not.toContain("P06");
    expect(refs.filter((r) => r.startsWith("A"))).toHaveLength(2);
  });

  it("drops the French copy of a bilingual posting and leaves other postings alone", () => {
    const en = Array.from({ length: 20 }, (_, i) => `Work with the team on the product and own your features for our customers, part ${i}.`).join("\n");
    const fr = Array.from({ length: 20 }, (_, i) => `Travailler avec les équipes sur le produit et gérer vos fonctions pour nous dans une équipe, partie ${i}.`).join("\n");
    expect(englishPosting(`${en}\n${fr}`)).toBe(en);
    expect(englishPosting(en)).toBe(en);
    expect(englishPosting(fr)).toBe(fr);
  });

  it("keeps one opening anchor even when nothing matches the job", () => {
    const sel = selectPersonalContext(profile(PI), target, job("Maintain spreadsheets for the finance team.", { title: "Finance Analyst", company: "Ledger Co" }));
    expect(sel.some((s) => ["philosophy", "anecdote", "motivation", "identity", "story"].includes(s.item.kind))).toBe(true);
  });

  it("labels aspirations so they are never written as skills, and caps the block", () => {
    const block = personalBlock(selectPersonalContext(profile(PI), target, job(`${ROBOTICS_JD} Strong systems debugging skills.`)));
    expect(block).toMatch(/OC-AMBITION; aspiration; aspiration: future learning only, never an existing skill/);
    expect(block).not.toMatch(/SHOULD-NOT-APPEAR/);
    const many = Array.from({ length: 30 }, (_, i) => item({ id: `m${i}`, kind: "interest", text: `robotics automation embedded interest number ${i}`, tags: ["robotics"] }));
    expect(selectPersonalContext(profile(many), target, job(ROBOTICS_JD)).length).toBeLessThanOrEqual(6);
  });

  it("new kinds do not change the v1–v3 voice block (existing letters and review keys stay stable)", () => {
    const old = profile([item({ id: "o1", kind: "motivation", text: "I like debugging." })]);
    const withNew = profile([...old.items, item({ id: "n1", kind: "philosophy", text: "Tools should remove repetitive work." }), item({ id: "n2", kind: "aspiration", text: "Learn robotics." })]);
    expect(voiceBlock(withNew, target)).toBe(voiceBlock(old, target));
    expect(voiceBlock(withNew, target, "", { items: false })).not.toMatch(/debugging/);
  });

  it("attribution rules are sent when their subject appears", () => {
    const p = profile([], { attribution: [{ id: "soar", subjects: ["soar"], rule: "SOAR: DMA work is Javier's." }, { id: "all", subjects: [], rule: "Always true." }] });
    expect(applicableAttribution(p, "Robotics job")).toEqual(["Always true."]);
    expect(applicableAttribution(p, "SOAR rocket avionics")).toEqual(["SOAR: DMA work is Javier's.", "Always true."]);
  });
});

describe("Personal Intelligence: import and owner review", () => {
  const MD = `# ProRez Personal Intelligence Profile
## Personal facts
### P01 — Origin
Started with a community Python course.
- **P02** Interests: robotics, servers and home automation.
| P03 | Ambition | I aspire to design dependable systems. |
- P04: Possibly enjoys competition (inference, unconfirmed).
## Anecdotes
### A01 — Quiz app
Built a quiz app over two days for the final project.
## Contents
- P01 Origin`;

  it("parses heading, list and table entries with kinds and certainty; the table of contents does not overwrite", () => {
    const items = parsePersonalProfileMarkdown(MD);
    const by = Object.fromEntries(items.map((i) => [i.ref, i]));
    expect(Object.keys(by).sort()).toEqual(["A01", "P01", "P02", "P03", "P04"]);
    expect(by.P01.text).toContain("community Python course");
    expect(by.P02.kind).toBe("interest");
    expect(by.P03).toMatchObject({ kind: "aspiration", certainty: "confirmed_aspiration" });
    expect(by.P04.certainty).toBe("unconfirmed_inference");
    expect(by.A01).toMatchObject({ kind: "anecdote", certainty: "documented_evidence" });
  });

  it("imports as unconfirmed by default; owner confirmation never confirms an inference; owner edits survive re-import", () => {
    const parsed = parsePersonalProfileMarkdown(MD);
    const a = mergePersonalItems(emptyVoiceProfile(), parsed, { source: "pip", ownerConfirmed: false, now: NOW });
    expect(a.profile.items.every((i) => i.status === "unconfirmed")).toBe(true);
    const b = mergePersonalItems(emptyVoiceProfile(), parsed, { source: "pip", ownerConfirmed: true, now: NOW });
    expect(b.profile.items.find((i) => i.ref === "P04")!.status).toBe("unconfirmed");
    expect(b.profile.items.find((i) => i.ref === "P01")!.status).toBe("owner_confirmed");
    const p01 = b.profile.items.find((i) => i.ref === "P01")!;
    const edited = applyPersonalAction(b.profile, p01.id, { op: "edit", text: "My own wording." }, NOW)!;
    const again = mergePersonalItems(edited, parsed, { source: "pip", ownerConfirmed: true, now: NOW });
    expect(again.kept).toContain("P01");
    expect(again.profile.items.find((i) => i.ref === "P01")!.text).toBe("My own wording.");
  });

  it("promotion is the only way an interpretation reaches the writer", () => {
    const p = profile(PI);
    expect(applicableItems(p, target).some((i) => i.id === "i4")).toBe(false);
    const promoted = applyPersonalAction(p, "i4", { op: "promote", certainty: "confirmed_fact" }, NOW)!;
    expect(applicableItems(promoted, target).some((i) => i.id === "i4")).toBe(true);
    expect(applyPersonalAction(p, "missing", { op: "remove" })).toBeNull();
    const added = addPersonalItem(p, { kind: "learning", text: "Learn ROS." }, NOW);
    expect(added.items.at(-1)).toMatchObject({ status: "owner_confirmed", certainty: "confirmed_aspiration" });
  });

  it("the import script merges a seed (owner context and attribution) idempotently", () => {
    const seed = { source: "seed-x", items: [{ ref: "OC-TEST", kind: "philosophy" as never, certainty: "confirmed_fact" as never, title: "t", tags: ["automation"], text: "I like automating chores." }], attribution: [{ id: "r1", subjects: ["xx"], rule: "Rule." }] };
    const once = applyImports(emptyVoiceProfile(), seed, null, false, NOW);
    const twice = applyImports(once.profile, seed, null, false, NOW);
    expect(twice.profile.items.filter((i) => i.ref === "OC-TEST")).toHaveLength(1);
    expect(twice.profile.attribution).toHaveLength(1);
    expect(twice.profile.items[0]).toMatchObject({ status: "owner_confirmed", source: "seed-x" });
  });
});

describe("Employer sources and quotation verification", () => {
  it("picks quotable values/mission sentences from the posting and skips EEO boilerplate", () => {
    const q = jobQuotables(ROBOTICS_JD);
    expect(q.map((s) => s.text)).toEqual([
      "At Acme Robotics, we believe automation should take the dull, repetitive work off people's hands.",
      "You will help build embedded control software for warehouse robots in C++ and ROS.",
      "We value engineers who dig into hard problems.",
    ]);
    expect(q[0]).toMatchObject({ id: "J1", kind: "quote", origin: "job_posting" });
  });

  it("parses owner notes into quotes and paraphrases with URL, date and staleness", () => {
    const s = ownerSources(`- "Robots should be boring and reliable." https://acme.example/about 2026-11-02\n- They ship a fleet manager for warehouses (https://acme.example/fleet, 2024-01-10)`, NOW);
    expect(s[0]).toMatchObject({ id: "O1", kind: "quote", text: "Robots should be boring and reliable.", url: "https://acme.example/about", retrievedAt: "2026-11-02", stale: false });
    expect(s[1]).toMatchObject({ kind: "paraphrase", retrievedAt: "2024-01-10", stale: true });
  });

  it("every quotation in a letter must exist verbatim in the posting or an exact-wording source", () => {
    const sources = employerSources(job(ROBOTICS_JD), `- "Robots should be boring and reliable." https://acme.example 2026-11-02`, NOW);
    expect(verifyQuotes(`Acme says “we believe automation should take the dull, repetitive work off people's hands.”`, ROBOTICS_JD, sources)).toEqual([]);
    expect(verifyQuotes(`As you put it, "Robots should be boring and reliable."`, ROBOTICS_JD, sources)).toEqual([]);
    expect(verifyQuotes(`Your motto "innovation at the speed of trust" inspires me.`, ROBOTICS_JD, sources)).toEqual(["innovation at the speed of trust"]);
    expect(verifyQuotes(`I like "short words".`, ROBOTICS_JD, sources)).toEqual([]);
  });
});

describe("v4 deterministic checks", () => {
  const letter = (texts: string[]): Pick<LetterContent, "paragraphs"> => ({ paragraphs: texts.map((text, i) => ({ id: `p${i}`, text, sourceIds: [], origin: "ai" as const })) });
  it("flags invented quotes (blocking), dashes, stock openings, repeated openings and unknown refs", () => {
    const f = letterV4Checks(letter(["What I enjoy most is debugging — truly — every day.", `Your motto "move fast with total care always" fits me!`]), {
      jobDescription: ROBOTICS_JD, sources: [], allowedRefs: ["OC-PHILOSOPHY"],
      plan: { employerTheme: "", themeSources: [], personalRefs: ["OC-PHILOSOPHY", "P99"], openingStrategy: "philosophy", centralNarrative: "", learningConnection: null, closingDirection: "" },
      recentOpenings: [{ strategy: null, firstSentence: "What I enjoy most is debugging every single day." }],
    });
    expect(f.map((x) => x.id).sort()).toEqual(["dashes", "exclamation", "repeated_opening", "stock_opening", "unknown_personal_ref", "unverified_quote"]);
    expect(f.find((x) => x.id === "unverified_quote")!.severity).toBe("blocking");
  });
  it("v4.1: flags imagined-scenario openings, ungrounded motivations and closing capabilities the body never shows", () => {
    const plan = { employerTheme: "", themeSources: [], personalRefs: [], openingStrategy: "philosophy" as const, centralNarrative: "", learningConnection: null, closingDirection: "",
      openingEvidence: ["A9"], openingEvidenceIds: ["A9"], closingClaims: [{ claim: "load testing", sources: [] }] };
    const f = letterV4Checks({ paragraphs: [
      { id: "p0", text: "When I think about a slow checkout, I think about what happens when someone gives up. That problem draws me to Acme.", sourceIds: [], origin: "ai" },
      { id: "p1", text: "At my internship I split a slow workflow into smaller flows and cut its runtime.", sourceIds: ["A1"], origin: "ai" },
      { id: "p2", text: "I could contribute experience with smaller flows and load testing at scale.", sourceIds: ["A1"], origin: "ai" },
    ] }, { jobDescription: ROBOTICS_JD, sources: [], plan });
    const ids = f.map((x) => x.id);
    expect(ids).toEqual(expect.arrayContaining(["hypothetical_opening", "ungrounded_motivation", "closing_unsupported", "closing_claim_unsourced", "opening_unsubstantiated"]));
    expect(f.filter((x) => x.id === "closing_unsupported").map((x) => x.message)).toEqual([expect.stringContaining("load testing")]);
  });
  it("v4.1: flags invented company affinity and stacked qualifiers on a figure", () => {
    const f = letterV4Checks(letter(["I have long admired this company.", "Fixing a bug used to take at least about 3 hours."]), { jobDescription: ROBOTICS_JD, sources: [] });
    expect(f.map((x) => x.id)).toEqual(expect.arrayContaining(["company_affinity", "stacked_qualifier"]));
  });
  it("v4.1: a motivation with cited refs is only flagged for verification, and a supported closing passes", () => {
    const f = letterV4Checks(letter(["Building small automations at home got me curious about robots, and that interest draws me to this role.", "I rebuilt a slow workflow at my internship.", "I could contribute experience rebuilding slow workflows."]), {
      jobDescription: ROBOTICS_JD, sources: [],
      plan: { employerTheme: "", themeSources: [], personalRefs: ["P06"], openingStrategy: "interest_product", centralNarrative: "", learningConnection: null, closingDirection: "" },
    });
    expect(f.map((x) => x.id)).toEqual(["motivation_to_verify"]);
  });
  it("a clean letter has no findings", () => {
    expect(letterV4Checks(letter(["Automating small chores at home is what first got me curious about robots.", "At my internship I rebuilt a slow workflow."]), { jobDescription: ROBOTICS_JD, sources: [] })).toEqual([]);
  });
});

function fakeProvider(reply: (req: GenerateRequest<unknown>) => unknown, calls: GenerateRequest<unknown>[]): StudioProvider {
  return {
    name: "codex", model: "gpt-test",
    async generate<T>(req: GenerateRequest<T>) {
      calls.push(req as GenerateRequest<unknown>);
      const usage = { provider: "codex", model: "gpt-test", inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, reasoningTokens: 0, costUsd: 0, costNote: "plan" };
      const parsed = req.schema.safeParse(reply(req as GenerateRequest<unknown>));
      return parsed.success ? { ok: true as const, value: parsed.data, usage } : { ok: false as const, error: `schema: ${parsed.error.message.slice(0, 200)}`, usage };
    },
  };
}

describe("v4 writer and reviewer wiring (fake provider, no live call)", () => {
  const evidence = sampleEvidence({ letterPreferences: { voiceProfile: profile(PI, { attribution: [{ id: "a", subjects: ["northwind"], rule: "Northwind: one redesign, not three projects." }] }), employerNotes: { "acme robotics": `- "Robots should be boring and reliable." https://acme.example/about 2026-11-02` } } as never });
  const j = job(ROBOTICS_JD);
  const ls = letterSettings(evidence, "app-1", j);
  const ctx = buildLetterV4Context(ls, j, evidence, [{ strategy: null, firstSentence: "I first got into software through a Python course." }], NOW);
  const choice = modelFor("professional", intelConfigFromEnv({}), "generate");
  const plan = { employerTheme: "automation of dull work", themeSources: ["J1"], personalRefs: ["OC-PHILOSOPHY"], openingStrategy: "employer_quote", centralNarrative: "Tools that remove repetitive work.", learningConnection: "robotics", closingDirection: "contribute embedded skills" };

  it("one call; the prompt carries selected Personal Intelligence, attribution, sources and recent openings, nothing unconfirmed", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    const r = await runLetterGeneration({ evidence, job: j, resume: null, options: { tone: "conversational", length: "standard", instructions: "" }, mode: "professional", choice, writer: "v4", v4: ctx, makeProvider: () => fakeProvider(() => ({ plan, paragraphs: [{ text: "Paragraph one is long enough to pass the schema.", sources: [] }, { text: "Paragraph two is also long enough for the schema.", sources: [] }], motivationQuestions: [] }), calls), now: NOW });
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const { system, prompt } = calls[0];
    expect(system).toContain('<skill name="cover-letter-writer-v4">');
    expect(prompt).toContain("<personal_intelligence>");
    expect(prompt).toContain("OC-PHILOSOPHY");
    expect(prompt).toContain("Northwind: one redesign");
    expect(prompt).toContain("[J1; job posting; exact wording, may be quoted]");
    expect(prompt).toContain("[O1; owner notes; exact wording, may be quoted; retrieved 2026-11-02]");
    expect(prompt).toContain("<recent_openings");
    expect(prompt).not.toMatch(/SHOULD-NOT-APPEAR/);
    expect(r.ok && r.value.plan?.openingStrategy).toBe("employer_quote");
    expect(r.ok && r.promptVersion).toBe("letter-generate-v4.3");
  });

  it("review v4 returns the five tests and blocks an invented quotation deterministically", async () => {
    const calls: GenerateRequest<unknown>[] = [];
    const content = letterScaffold(evidence, j, { tone: "conversational", length: "standard", instructions: "" }, [
      { id: "p1", text: `Your motto "robots that never ever sleep at night" stuck with me.`, sourceIds: [], origin: "ai" },
      { id: "p2", text: "At my internship I rebuilt a slow workflow into smaller pieces.", sourceIds: [], origin: "ai" },
    ], NOW, { reference: true });
    const cats = Object.fromEntries(LETTER_CATEGORIES.map((c) => [c, { level: 4, rationale: "ok" }]));
    const tests = { companySubstitution: { verdict: "concern", note: "generic close" }, candidateSubstitution: { verdict: "pass", note: "" }, narrativeContinuity: { verdict: "pass", note: "" }, evidence: { verdict: "fail", note: "quote not in sources" }, aspiration: { verdict: "pass", note: "" } };
    const r = await runLetterReview({ letter: { id: "cl-1", version: 1, content }, resume: null, evidence, job: j, mode: "professional", choice, template: "jakes", renderer: null, review: "v4", voice: ls.voice, guard: ls.guard, v4: { ...ctx, plan: plan as never },
      makeProvider: () => fakeProvider(() => ({ categories: cats, assessment: "fine", issues: [], uncertainty: "", recommendations: [], factualReview: [], tests }), calls) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.result.tests?.evidence.verdict).toBe("fail");
    expect(r.result.v4Findings?.map((f) => f.id)).toContain("unverified_quote");
    expect(r.result.versions.prompt).toBe("letter-review-v4.3");
    expect(calls[0].prompt).toContain("<writer_plan");
    expect(calls[0].prompt).toContain("Quotation not found");
  });
});

describe("rollout flags", () => {
  it("v4 writer/reviewer and the reference template are opt-in", () => {
    expect(letterWriterFromEnv({})).toBe("v1");
    expect(letterReviewFromEnv({})).toBe("v1");
    expect(letterWriterFromEnv({ PROREZ_LETTER_WRITER: "v4" })).toBe("v4");
    expect(letterReviewFromEnv({ PROREZ_LETTER_REVIEW: "v4" })).toBe("v4");
    const ev = sampleEvidence();
    const opts = { tone: "formal" as const, length: "standard" as const, instructions: "" };
    const paras = [{ id: "p1", text: "Hello there, this is a paragraph.", sourceIds: [], origin: "ai" as const }];
    const plain = letterScaffold(ev, job(ROBOTICS_JD), opts, paras, NOW, { reference: false });
    expect(plain.layout).toBeUndefined();
    expect(plain.greeting).toBe("Dear Hiring Team,");
    const ref = letterScaffold(ev, job(ROBOTICS_JD), opts, paras, NOW, { reference: true });
    expect(ref).toMatchObject({ layout: "reference-v1", position: "Robotics Software Intern", date: "December 18th, 2026", greeting: "Dear Hiring Manager," });
  });
});
