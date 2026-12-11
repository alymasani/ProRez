/** CL2–CL4: voice profile, letter settings, package readiness, cache identity and letter basis. */
import { describe, expect, it } from "vitest";
import { cacheKey } from "../intelligence/cache";
import { letterStyleChecks } from "../intelligence/letter-style";
import { letterContentSchema, type LetterContent } from "./content";
import { guardLetter } from "./facts";
import { applicationLetter, employerDisplayName, letterSettings, withApplicationLetter, withDisplayName } from "./letter-settings";
import { letterPackageState } from "./package-readiness";
import { letterScaffold } from "./service";
import { addAnswer, applicableItems, confirmedMotivations, emptyVoiceProfile, filterQuestions, readVoiceProfile, voiceBlock, voiceHash } from "./voice-profile";
import { sampleEvidence } from "./test-fixtures";

const NOW = new Date("2026-12-10T12:00:00Z");
const GD = "gdmsi", GD_NAME = "General Dynamics Mission Systems–Canada";
const RV = "Rivianvw", RV_NAME = "Rivian and Volkswagen Group Technologies";

describe("voice profile", () => {
  it("only owner-confirmed, applicable items reach the writer; company answers stay with that employer", () => {
    let p = emptyVoiceProfile();
    p = addAnswer(p, { question: "What draws you to embedded work?", answer: "I enjoy working close to hardware where timing matters.", scope: "reusable", company: GD, applicationId: "a1", now: NOW });
    p = addAnswer(p, { question: `Why ${GD_NAME}?`, answer: "My capstone mentor worked on their radio team.", scope: "company", company: GD, applicationId: "a1", now: NOW });
    p = { ...p, items: [...p.items, { ...p.items[0], id: "u1", text: "Unconfirmed guess", status: "unconfirmed" }] };
    const gd = applicableItems(p, { applicationId: "a1", company: GD });
    const rv = applicableItems(p, { applicationId: "a2", company: RV });
    expect(gd.map((i) => i.scope).sort()).toEqual(["company", "reusable"]);
    expect(rv.map((i) => i.scope)).toEqual(["reusable"]);
    expect(voiceBlock(p, { applicationId: "a2", company: RV })).not.toMatch(/capstone mentor|Unconfirmed guess/);
    expect(confirmedMotivations(p, { applicationId: "a1", company: GD }, "Close to family in Ottawa")).toContain("Close to family in Ottawa");
  });

  it("an empty profile produces no motivation, and the AI policy line only", () => {
    const b = voiceBlock(emptyVoiceProfile(), { applicationId: null, company: GD });
    expect(b).toMatch(/^AI: mention AI only where/);
  });

  it("filters questions the profile already answers, caps at two, never asks twice", () => {
    let p = emptyVoiceProfile();
    const t = { applicationId: "a1", company: GD };
    const qs = [`What draws you to ${GD_NAME} specifically?`, "What kind of engineering problems do you enjoy most?", "Which part of the role interests you?", "Anything else?"];
    expect(filterQuestions(qs, p, t, [GD_NAME]).length).toBe(2);
    p = addAnswer(p, { question: qs[0], answer: "Their work on tactical radios.", scope: "company", company: GD, applicationId: "a1", now: NOW });
    const after = filterQuestions(qs, p, t, [GD_NAME]);
    expect(after.some((q) => q.scope === "company")).toBe(false);
  });

  it("the profile hash changes with confirmed content and not with unrelated employers", () => {
    const p0 = emptyVoiceProfile();
    const p1 = addAnswer(p0, { question: "Why?", answer: "Their autonomy stack.", scope: "company", company: RV, applicationId: "a2", now: NOW });
    expect(voiceHash(p1, { applicationId: "a1", company: GD })).toBe(voiceHash(p0, { applicationId: "a1", company: GD }));
    expect(voiceHash(p1, { applicationId: "a2", company: RV })).not.toBe(voiceHash(p0, { applicationId: "a2", company: RV }));
  });

  it("reads malformed stored profiles as empty", () => {
    expect(readVoiceProfile({ voiceProfile: { version: 9 } }).items).toEqual([]);
  });
});

describe("letter settings and display name", () => {
  it("stores a display name per canonical company without changing the company", () => {
    let prefs: Record<string, unknown> = {};
    prefs = withDisplayName(prefs, GD, GD_NAME);
    prefs = withDisplayName(prefs, RV, RV_NAME);
    expect(employerDisplayName(prefs, GD)).toBe(GD_NAME);
    expect(employerDisplayName(prefs, "GDMSI")).toBe(GD_NAME);
    expect(employerDisplayName(prefs, RV)).toBe(RV_NAME);
    expect(employerDisplayName(withDisplayName(prefs, GD, ""), GD)).toBeNull();
  });

  it("renders the display name on the recipient line and keeps the résumé basis", () => {
    const ev = sampleEvidence();
    const prefs = withDisplayName({}, GD, GD_NAME);
    const s = letterSettings({ letterPreferences: prefs } as never, "a1", { company: GD });
    const job = { id: "j", title: "Embedded Developer", company: GD, description: "", responsibilities: [], qualifications: [], postingUrl: null, hash: "h", locations: "" } as never;
    const c = letterScaffold(ev, job, { tone: "formal", length: "standard", instructions: "" }, [{ text: "I built telemetry tools for a student rocketry team.", sourceIds: [], id: "p1", origin: "ai" }] as never, NOW, { displayName: s.display, basis: { resumeVersionId: "r1", resumeContentHash: "abc" } });
    expect(c.recipient.company).toBe(GD_NAME);
    expect(letterContentSchema.parse(c).basis).toEqual({ resumeVersionId: "r1", resumeContentHash: "abc" });
    // Pre-CL4 letters (no basis) still parse.
    const { basis: _b, ...old } = c; void _b;
    expect(letterContentSchema.safeParse(old).success).toBe(true);
  });

  it("the guard treats the display name as the employer (no unsupported-skill block from the team description)", () => {
    const ev = sampleEvidence();
    const job = { id: "j", title: "Data Engineering Intern", company: RV, description: "", responsibilities: [], qualifications: [], postingUrl: null, hash: "h", locations: "" } as never;
    const content = letterScaffold(ev, job, { tone: "formal", length: "standard", instructions: "" }, [{ text: `${RV_NAME}'s data engineering team builds pipelines for vehicle analytics, and I would like to contribute to that work.`, sourceIds: [] }] as never, NOW, { displayName: RV_NAME });
    const issues = guardLetter(content, ev, { title: "Data Engineering Intern", company: RV, text: "Data engineering team builds pipelines." }, { companyNames: [RV_NAME] });
    expect(issues.filter((i) => i.severity === "blocking")).toEqual([]);
  });

  it("application letter requirement defaults to optional", () => {
    expect(applicationLetter({}, "a1").requirement).toBe("optional");
    expect(applicationLetter(withApplicationLetter({}, "a1", { requirement: "omitted" }), "a1").requirement).toBe("omitted");
  });
});

describe("package readiness", () => {
  const ok = { approved: false, factual: { blocking: 0, semantic: 0 }, review: { state: "current" as const, recommendations: 2 } };
  it("an omitted optional letter never blocks; a missing required one does", () => {
    expect(letterPackageState({ requirement: "omitted", letter: null }).blocksPackage).toBe(false);
    expect(letterPackageState({ requirement: "optional", letter: null }).blocksPackage).toBe(false);
    expect(letterPackageState({ requirement: "required", letter: null })).toMatchObject({ status: "missing", blocksPackage: true });
  });
  it("factual blocks and unresolved semantic items block an included letter", () => {
    expect(letterPackageState({ requirement: "optional", letter: { ...ok, factual: { blocking: 1, semantic: 0 } } })).toMatchObject({ status: "blocked", blocksPackage: true });
    expect(letterPackageState({ requirement: "required", letter: { ...ok, factual: { blocking: 0, semantic: 2 } } })).toMatchObject({ status: "needs_confirmation", blocksPackage: true });
    // Confirmed at approval → resolved.
    expect(letterPackageState({ requirement: "required", letter: { ...ok, approved: true, factual: { blocking: 0, semantic: 2 }, semanticConfirmed: 2 } }).status).toBe("approved_with_suggestions");
  });
  it("awaiting review, draft, approved; approval never hides staleness", () => {
    expect(letterPackageState({ requirement: "optional", letter: { ...ok, review: { state: "running" } } }).status).toBe("awaiting_review");
    expect(letterPackageState({ requirement: "optional", letter: ok }).status).toBe("draft");
    const stale = letterPackageState({ requirement: "optional", letter: { ...ok, approved: true, review: { state: "stale" } } });
    expect(stale).toMatchObject({ status: "approved", blocksPackage: false });
    expect(stale.message).toMatch(/out of date/);
  });
});

describe("letter review cache identity", () => {
  const base = { userId: "u", kind: "letter-review" as const, documentHash: "d", jobHash: "j", evidenceHash: "e", template: "t", pageTarget: 1, model: { provider: "codex", model: "m", effort: "medium", label: "x" } as never, relatedHash: "r" };
  it("v1 keys ignore the profile (unchanged CL-A identity); v2 keys bind it", () => {
    expect(cacheKey(base)).toBe(cacheKey({ ...base, profileHash: "p1" }));
    expect(cacheKey({ ...base, letterReview: "v2", profileHash: "p1" })).not.toBe(cacheKey({ ...base, letterReview: "v2", profileHash: "p2" }));
    expect(cacheKey({ ...base, letterReview: "v2", profileHash: "p1" })).not.toBe(cacheKey(base));
  });
  it("binds the résumé by content, not id", () => {
    expect(cacheKey({ ...base, relatedHash: "r" })).toBe(cacheKey({ ...base, relatedHash: "r" }));
    expect(cacheKey({ ...base, relatedHash: "r2" })).not.toBe(cacheKey(base));
  });
});

describe("cross-letter repetition", () => {
  const L = (paras: string[]): LetterContent => ({ paragraphs: paras.map((text) => ({ text, sourceIds: [] })) } as unknown as LetterContent);
  it("flags a company-substituted opening and stock closing, not shared verified metrics", () => {
    const a = L(["For the Backend Engineer role at Affirm, I bring experience building reliable services.", "At ATCO I reduced a workflow from two minutes to 15 seconds.", "I would welcome a conversation about how I could contribute."]);
    const b = L(["For the Data Intern role at Rivian, I bring experience building reliable services.", "At ATCO I reduced a workflow from two minutes to 15 seconds.", "I would welcome a conversation about how I could contribute."]);
    const f = letterStyleChecks(b, { title: "Data Intern", company: "Rivian" }, [{ label: "Affirm", content: a, job: { title: "Backend Engineer", company: "Affirm" } }]);
    expect(f.some((x) => x.kind === "similar_opening")).toBe(true);
    expect(f.some((x) => x.kind === "similar_closing")).toBe(true);
    expect(f.some((x) => /two minutes|15 seconds/.test(x.message))).toBe(false);
  });
});
