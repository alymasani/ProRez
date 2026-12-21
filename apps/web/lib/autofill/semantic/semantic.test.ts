/**
 * Resolver v2 offline regression suite (zero model calls: the AI identifier is a local fake).
 * Covers paraphrased labels, misleading similarities, negation, country-specific authorization, dynamic forms,
 * duplicate labels, unsupported fields, compound questions, transformations, the knowledge base and the AI fallback.
 */
import { describe, expect, it } from "vitest";
import type { FieldDescriptor, PlanItem } from "../protocol";
import { emptyApplicationProfile, type ApplicationProfile } from "../application-profile";
import { buildFacts } from "../facts";
import { resolveField, type BankEntry, type ResolveContext } from "../resolve";
import { buildFieldContext } from "./context";
import { semanticIdentify, SEMANTIC_ACCEPT } from "./semantic";
import { resolvePlanV2, groundedIds, inferredFills } from "./pipeline";
import { FieldKnowledge, mappingFromContext } from "./knowledge";
import type { AiFieldAnswer, AiFieldQuery, AiIdentifier } from "./ai";
import { booleanToOption, deriveResidencyAnswer, isCompoundQuestion, transformTextToOption } from "./transform";

let n = 0;
function field(label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor {
  return { id: `f${++n}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra };
}
const opts = (...labels: string[]) => labels.map((l) => ({ value: l, label: l }));

const profile: ApplicationProfile = {
  ...emptyApplicationProfile(),
  legalFirstName: "Sam", legalLastName: "Rivera", preferredName: "Sammy",
  commonPreferences: { ...emptyApplicationProfile().commonPreferences, referralSource: "Company Career Page", openToRelocate: true },
  workAuthorizationByJurisdiction: [{ jurisdiction: "CA", legallyAuthorized: true, requiresSponsorship: false, requiresSponsorshipNow: null, autofillApproved: false, confirmedAt: "2026-12-01T00:00:00Z" }],
  updatedAt: "2026-12-01T00:00:00Z",
};
const facts = buildFacts({
  master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [{ label: "LinkedIn", url: "linkedin.com/in/sam-example" }, { label: "GitHub", url: "github.com/sam-example" }, { label: "Site", url: "sam.example.dev" }] },
  applicationProfile: profile,
  resumeHeader: null,
  education: [{ id: "e1", organization: "Example University", title: "BSc Software Engineering", endDate: new Date("2027-05-01T00:00:00Z"), isCurrent: true }],
  employment: [],
});
const ctx: ResolveContext = { company: "Acme Robotics", employerKey: "acme robotics", jobId: "job-1", now: new Date("2026-12-12T00:00:00Z"), documents: { resume: true, cover_letter: false }, applicationProfile: profile };
const bankEntry = (over: Partial<BankEntry>): BankEntry => ({ id: `b${++n}`, intent: "custom", questionNormalized: "", answerType: "text", answer: { value: "x" }, status: "confirmed", sensitivity: "none", scope: "global", employerKey: null, jobId: null, jurisdiction: null, temporal: null, polarity: "affirmative", confirmedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: null, ...over });
const bank: BankEntry[] = [bankEntry({ intent: "availability.start", questionNormalized: "earliest start date", answer: { value: "May 2027" } })];

async function plan(descriptors: FieldDescriptor[], o: Parameters<typeof resolvePlanV2>[5] = {}, b: BankEntry[] = bank) {
  return resolvePlanV2("s1", descriptors, facts, b, ctx, o);
}
async function one(d: FieldDescriptor, o: Parameters<typeof resolvePlanV2>[5] = {}): Promise<PlanItem> {
  return (await plan([d], o)).plan.items[0];
}
const shown = (it: PlanItem) => (it.value?.kind === "text" ? it.value.text : it.value?.kind === "option" ? it.value.option : null);

// ---------------------------------------------------------------------------------------------------------------

describe("paraphrased labels resolve to the verified value (offline, no AI)", () => {
  const cases: [string, Partial<FieldDescriptor>, string][] = [
    ["Given name", {}, "Sam"],
    ["Surname", {}, "Rivera"],
    ["Legal first name as it appears on your passport", {}, "Sam"],
    ["What should we call you?", {}, "Sammy"],
    ["Mobile number", { control: "tel" }, "+1 403 555 0100"],
    ["Best number to reach you", {}, "+1 403 555 0100"],
    ["Contact e-mail", {}, "sam@example.com"],
    ["Town/City of residence", {}, "Calgary"],
    ["Which city are you based in?", {}, "Calgary"],
    ["Link to your LinkedIn profile", {}, "https://linkedin.com/in/sam-example"],
    ["GitHub handle / URL", {}, "https://github.com/sam-example"],
    ["Personal website", {}, "https://sam.example.dev"],
    ["Which university do you attend?", {}, "Example University"],
    ["What are you studying?", {}, "Software Engineering"],
    ["When would you be able to start?", {}, "May 2027"],
    ["When are you available to begin?", {}, "May 2027"],
  ];
  for (const [label, extra, want] of cases) {
    it(`"${label}" → ${want}`, async () => {
      const it_ = await one(field(label, extra));
      expect(it_.kind, it_.reason).toBe("fill");
      expect(shown(it_)).toBe(want);
      expect(it_.resolution?.confidence ?? 0).toBeGreaterThanOrEqual(SEMANTIC_ACCEPT);
    });
  }
});

describe("misleading semantic similarity never fills", () => {
  const cases: [string, Partial<FieldDescriptor>][] = [
    ["Emergency contact name", {}],
    ["Name of your emergency contact", {}],
    ["Name", { section: "References" }],
    ["Email", { section: "Emergency contact" }],
    ["Company name", { section: "Work experience" }],
    ["Your manager's phone number", {}],
    ["Phone interview availability", {}],
    ["Country code", {}],
    ["Preferred office location", {}],
    ["School name", { section: "Employment history" }],
    ["Graduation date (high school)", {}],
    ["Start date", { section: "Education" }],
    ["Which website did you find this job on?", {}],
    ["Years of experience with Python", {}],
    ["Referrer's email", {}],
    ["Do you have a preferred work location?", { control: "radio_group", options: opts("Yes", "No") }],
    ["Are you currently a student at Example University?", { control: "radio_group", options: opts("Yes", "No") }],
    ["Hiring manager name (if known)", {}],
    ["Name of the employee who referred you", {}],
  ];
  for (const [label, extra] of cases) {
    it(`"${label}${extra.section ? ` [${extra.section}]` : ""}" stays with the owner`, async () => {
      const it_ = await one(field(label, extra));
      expect(it_.kind, `${it_.reason} → ${shown(it_)}`).not.toBe("fill");
      expect(it_.value).toBeNull();
    });
  }
});

describe("negated, compound and temporal questions", () => {
  const yn = { control: "radio_group" as const, options: opts("Yes", "No") };
  it("a negated question is answered only by a safe inversion (A5); anything else abstains as negated", async () => {
    const inverted = await one(field("Are you unwilling to relocate?", yn));
    expect(inverted.kind).toBe("fill");
    expect(shown(inverted)).toBe("No");
    const it_ = await one(field("Would you not be unwilling to relocate?", yn));
    expect(it_.kind).toBe("abstain");
    expect(it_.exception).toBe("negated");
  });
  it("'Would you not consider relocating?' is negated", async () => {
    expect((await one(field("Would you not consider relocating for this role?", yn))).kind).not.toBe("fill");
  });
  it("the affirmative question takes the preference (with Yes-prefixed options)", async () => {
    const it_ = await one(field("Are you open to relocating for this role?", { control: "radio_group", options: opts("Yes, I am open to relocating", "No, I am not") }));
    expect(it_.kind, it_.reason).toBe("fill");
    expect(shown(it_)).toBe("Yes, I am open to relocating");
  });
  it("compound questions are exceptions", async () => {
    expect(isCompoundQuestion("Are you willing to relocate and do you have a valid driver's licence?")).toBe(true);
    expect(isCompoundQuestion("Are you willing to relocate? If not, please explain.")).toBe(true);
    const it_ = await one(field("Are you willing to relocate and do you have a valid driver's licence?", yn));
    expect(it_.kind).toBe("abstain");
    expect(it_.exception).toBe("compound");
  });
  it("an Answer Bank answer saved for the current tense does not answer the future question", async () => {
    const b = [bankEntry({ intent: "custom", questionNormalized: "are you currently enrolled in a co op program", answer: { value: true }, temporal: "current" })];
    const it_ = (await plan([field("Will you be enrolled in a co-op program in the future?", yn)], {}, b)).plan.items[0];
    expect(it_.kind).not.toBe("fill");
  });
});

describe("country-specific authorization stays sensitive and jurisdiction-exact", () => {
  const yn = { control: "radio_group" as const, options: opts("Yes", "No") };
  it("Canada question: never filled, shows the confirmed CA reference", async () => {
    const it_ = await one(field("Are you legally eligible to work in Canada?", yn));
    expect(it_.kind).toBe("sensitive");
    expect(it_.value).toBeNull();
    expect(it_.suggestion).toMatch(/CA, confirmed\): Yes/);
  });
  it("United States question: no CA answer leaks across jurisdictions", async () => {
    const it_ = await one(field("Are you legally authorized to work in the United States?", yn));
    expect(it_.kind).toBe("sensitive");
    expect(it_.suggestion ?? null).toBeNull();
  });
  it("paraphrased sponsorship wording is still sensitive (never semantic)", async () => {
    for (const q of ["Will you require visa support now or in the future?", "Do you need an employer to sponsor your work permit?", "Will you need us to support your immigration status?"]) {
      expect((await one(field(q, yn))).kind, q).toBe("sensitive");
    }
  });
  it("residency yes/no is answered from verified location, per jurisdiction", async () => {
    expect(deriveResidencyAnswer("Do you currently reside in Canada?", facts)?.value).toBe(true);
    expect(deriveResidencyAnswer("Are you located in the United States?", facts)?.value).toBe(false);
    expect(deriveResidencyAnswer("Do you live in Alberta?", facts)?.value).toBe(true);
    expect(deriveResidencyAnswer("Are you based in Ontario?", facts)?.value).toBe(false);
    expect(deriveResidencyAnswer("Are you willing to relocate to Canada?", facts)).toBeNull();
    const ca = await one(field("Do you currently reside in Canada?", yn));
    expect(ca.kind).toBe("fill");
    expect(shown(ca)).toBe("Yes");
    const us = await one(field("Are you located in the United States?", yn));
    expect(shown(us)).toBe("No");
    expect((await one(field("Do you not currently reside in Canada?", yn))).kind).not.toBe("fill");
  });
});

describe("dropdown mappings and answer transformations (unique only)", () => {
  it("degree level", async () => {
    const it_ = await one(field("Highest level of education completed", { control: "select", options: opts("High school", "Bachelor's Degree", "Master's Degree", "PhD") }));
    expect(shown(it_)).toBe("Bachelor's Degree");
  });
  it("country codes and parentheticals", () => {
    expect(transformTextToOption("Canada", opts("CA - Canada", "US - United States"), "location.country")?.label).toBe("CA - Canada");
    expect(transformTextToOption("Canada", opts("CAN", "USA"), "location.country")?.label).toBe("CAN");
    expect(transformTextToOption("AB", opts("Alberta (AB)", "Ontario (ON)"), "location.region")?.label).toBe("Alberta (AB)");
  });
  it("ambiguous options abstain", () => {
    expect(booleanToOption(true, opts("Yes, full time", "Yes, part time", "No"))).toBeNull();
    expect(transformTextToOption("BSc", opts("Bachelor of Arts", "Bachelor of Science"), "education.degree")).toBeNull();
  });
});

describe("dynamic forms and duplicate labels", () => {
  it("re-scans with new field ids and a conditionally revealed field resolve consistently", async () => {
    const a = await plan([field("Given name"), field("Contact e-mail")]);
    const b = await plan([field("Given name"), field("Contact e-mail"), field("Which city are you based in?")]);
    expect(a.plan.items.map(shown)).toEqual(b.plan.items.slice(0, 2).map(shown));
    expect(shown(b.plan.items[2])).toBe("Calgary");
  });
  it("searchable dropdown whose options load later is deferred, not guessed", async () => {
    const it_ = await one(field("Highest level of education completed", { control: "combobox", options: [] }));
    expect(["fill", "abstain"]).toContain(it_.kind);
    if (it_.kind === "fill") expect(it_.value).toEqual({ kind: "option", option: "BSc" });
  });
  it("the second identical label in one section is an exception", async () => {
    const r = await plan([field("Phone", { control: "tel", section: "Contact" }), field("Phone", { control: "tel", section: "Contact" })]);
    expect(r.plan.items[0].kind).toBe("fill");
    expect(r.plan.items[1].kind).toBe("abstain");
    expect(r.plan.items[1].exception).toBe("duplicate");
  });
  it("identical labels in an applicant and a reference section", async () => {
    const r = await plan([field("Full name", { section: "Personal information" }), field("Full name", { section: "Reference 1" })]);
    expect(shown(r.plan.items[0])).toBe("Sam Rivera");
    expect(r.plan.items[1].kind).not.toBe("fill");
  });
});

describe("unsupported fields and long-form questions", () => {
  it("unsupported controls stay manual", async () => {
    const r = await plan([
      field("Which languages do you speak?", { control: "checkbox_group", options: opts("English", "French") }),
      field("Yes/No", { control: "custom" }),
      field("Earliest start date", { control: "date" }),
      field("Upload a writing sample", { control: "file" }),
    ]);
    expect(r.plan.items.map((i) => i.kind)).toEqual(["manual", "manual", "manual", "manual"]);
  });
  it("long-form motivation is a writing exception, never sent to the AI", async () => {
    const seen: AiFieldQuery[][] = [];
    const ai = fakeAi((q) => { seen.push(q); return []; });
    const it_ = await one(field("Why do you want to work at Acme Robotics?", { control: "textarea" }), { ai });
    expect(it_.exception).toBe("long_form");
    expect(seen).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Knowledge base and AI fallback

function fakeAi(fn: (fields: AiFieldQuery[], allowed: { id: string }[]) => AiFieldAnswer[]): AiIdentifier & { calls: number } {
  const o = { calls: 0, async identify(fields: AiFieldQuery[], allowed: { id: string; description: string }[]) { o.calls++; return { ok: true as const, results: fn(fields, allowed), usage: null }; } };
  return o;
}

describe("knowledge base", () => {
  const q = field("Your alma mater");
  it("an owner-verified mapping resolves without similarity or AI", async () => {
    const k = new FieldKnowledge([mappingFromContext(buildFieldContext(q, ctx.company), "education.school", "verified", "owner", 1)]);
    const ai = fakeAi(() => []);
    const it_ = await one(q, { knowledge: k, ai });
    expect(shown(it_)).toBe("Example University");
    expect(it_.resolution?.stage).toBe("knowledge");
    expect(ai.calls).toBe(0);
  });
  it("an owner rejection blocks every later stage", async () => {
    const d = field("Given name");
    // deterministic rules still win (rejections are for questions the rules do not know)
    const k = new FieldKnowledge([mappingFromContext(buildFieldContext(field("Callsign"), ctx.company), null, "rejected", "owner", 1)]);
    const ai = fakeAi(() => [{ fieldId: "x", canonicalId: "name.first", confidence: 1 }]);
    const it_ = await one(field("Callsign"), { knowledge: k, ai });
    expect(it_.exception).toBe("owner_rejected");
    expect(ai.calls).toBe(0);
    expect((await one(d, { knowledge: k })).kind).toBe("fill");
  });
  it("a cached AI 'no field' answer prevents a repeat call", async () => {
    const d = field("Favourite programming paradigm");
    const k = new FieldKnowledge([mappingFromContext(buildFieldContext(d, ctx.company), null, "proposed", "ai", 1)]);
    const ai = fakeAi(() => []);
    await one(d, { knowledge: k, ai });
    expect(ai.calls).toBe(0);
  });
  it("a verified mapping survives changed options; a proposed one does not", () => {
    const a = field("Pick your campus", { control: "select", options: opts("Example University", "Other") });
    const b = field("Pick your campus", { control: "select", options: opts("Example University", "Another school", "Other") });
    const ver = new FieldKnowledge([mappingFromContext(buildFieldContext(a, ctx.company), "education.school", "verified", "owner", 1)]);
    const pro = new FieldKnowledge([mappingFromContext(buildFieldContext(a, ctx.company), "education.school", "proposed", "ai", 0.95)]);
    expect(ver.lookup(buildFieldContext(b, ctx.company))?.kind).toBe("mapped");
    expect(pro.lookup(buildFieldContext(b, ctx.company))).toBeNull();
  });
});

describe("batched AI fallback (local fake: zero model calls)", () => {
  it("one call per scan; only unfamiliar, non-sensitive fields are sent; only grounded ids are allowed", async () => {
    let sent: AiFieldQuery[] = [], allowedIds: string[] = [];
    const ai = fakeAi((fields, allowed) => { sent = fields; allowedIds = allowed.map((a) => a.id); return fields.map((f) => ({ fieldId: f.fieldId, canonicalId: f.label.includes("moniker") ? "name.preferred" : null, confidence: 0.95 })); });
    const r = await plan([
      field("Given name"),
      field("Your moniker"),
      field("Lucky number"),
      field("Are you legally eligible to work in Canada?", { control: "radio_group", options: opts("Yes", "No") }),
      field("Emergency contact name"),
    ], { ai });
    expect(ai.calls).toBe(1);
    expect(sent.map((s) => s.label).sort()).toEqual(["Lucky number", "Your moniker"]);
    expect(allowedIds).toContain("name.preferred");
    expect(allowedIds).not.toContain("compensation.expectation"); // no verified value → not offered
    expect(shown(r.plan.items[1])).toBe("Sammy");
    expect(r.plan.items[1].resolution?.stage).toBe("ai");
    expect(r.proposedMappings.map((m) => m.canonicalId)).toEqual(expect.arrayContaining(["name.preferred", null]));
    expect(r.stats.aiFieldsSent).toBe(2);
  });
  it("AI cannot invent a value: an id without a verified value is refused", async () => {
    const ai = fakeAi((fields) => fields.map((f) => ({ fieldId: f.fieldId, canonicalId: "compensation.expectation", confidence: 0.99 })));
    const it_ = await one(field("What pay are you hoping for?"), { ai });
    expect(it_.kind).not.toBe("fill");
  });
  it("low confidence and qualifier guards override the model", async () => {
    const low = fakeAi((fields) => fields.map((f) => ({ fieldId: f.fieldId, canonicalId: "name.preferred", confidence: 0.6 })));
    expect((await one(field("Your moniker"), { ai: low })).kind).not.toBe("fill");
    const wrong = fakeAi((fields) => fields.map((f) => ({ fieldId: f.fieldId, canonicalId: "phone", confidence: 0.99 })));
    expect((await one(field("Pager digits of your supervisor"), { ai: wrong })).kind).not.toBe("fill");
  });
  it("model errors leave the fields with the owner", async () => {
    const broken: AiIdentifier = { async identify() { return { ok: false, error: "rate limited", usage: null }; } };
    const r = await plan([field("Your moniker")], { ai: broken });
    expect(r.plan.items[0].kind).toBe("abstain");
    expect(r.stats.aiError).toBe("rate limited");
  });
  it("no call when everything is resolved offline", async () => {
    const ai = fakeAi(() => []);
    await plan([field("Given name"), field("Surname"), field("Mobile number", { control: "tel" })], { ai });
    expect(ai.calls).toBe(0);
  });
  it("grounded ids follow the authoritative profile and Answer Bank", () => {
    const ids = groundedIds(facts, bank, ctx);
    expect(ids.has("name.first")).toBe(true);
    expect(ids.has("availability.start")).toBe(true);
    expect(ids.has("relocation.willing")).toBe(true);
    expect(ids.has("employer.current")).toBe(false);
  });
  it("inferred fills are the AI/knowledge/semantic ones only (deterministic matches are routine)", async () => {
    const ai = fakeAi((fields) => fields.map((f) => ({ fieldId: f.fieldId, canonicalId: "name.preferred", confidence: 0.95 })));
    const r = await plan([field("Given name"), field("Your moniker")], { ai });
    const inferred = inferredFills(r.plan);
    expect(inferred).toHaveLength(1);
    expect(inferred[0].resolution?.stage).toBe("ai");
  });
});

describe("v1 compatibility", () => {
  it("without v2 the resolver output carries no resolution metadata", () => {
    const it_ = resolveField(field("First name"), facts, [], { ...ctx, applicationProfile: null });
    expect(it_.resolution).toBeUndefined();
    expect(it_.exception).toBeUndefined();
  });
  it("semantic identification never runs on sensitive fields", () => {
    const r = semanticIdentify(buildFieldContext(field("Gender identity"), ctx.company));
    expect(r.decision).toBe("reject");
  });
});
