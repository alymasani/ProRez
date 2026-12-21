import { describe, expect, it } from "vitest";
import type { FieldDescriptor } from "./protocol";
import { extractFacets, matchIntent, normalizeQuestion, sensitiveCategory } from "./intents";
import { applicationProfileSchema, emptyApplicationProfile } from "./application-profile";
import { buildFacts, formatMonth, splitDegree } from "./facts";
import { findAnswer, matchOption, resolveField, resolveFields, summarizePlanCoverage, type BankEntry, type ResolveContext } from "./resolve";

let n = 0;
function field(label: string, extra: Partial<FieldDescriptor> = {}): FieldDescriptor {
  return { id: `f${++n}`, control: "text", label, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: [], required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null, ...extra };
}
const opts = (...labels: string[]) => labels.map((l) => ({ value: l, label: l }));

const facts = buildFacts({
  master: { fullName: "Sam Rivera", email: "sam@example.com", phone: "+1 403 555 0100", location: "Calgary, AB", links: [{ label: "LinkedIn", url: "linkedin.com/in/sam-example" }, { label: "GitHub", url: "github.com/sam-example" }] },
  applicationProfile: { ...emptyApplicationProfile(), legalFirstName: "Sam", legalLastName: "Rivera" },
  resumeHeader: null,
  education: [{ id: "e1", organization: "Example University", title: "BSc Software Engineering", endDate: new Date("2027-05-01T00:00:00Z"), isCurrent: true }],
  employment: [],
});
const ctx: ResolveContext = { company: "Acme Robotics", employerKey: "acme robotics", jobId: "job-1", now: new Date("2026-12-12T00:00:00Z"), documents: { resume: true, cover_letter: false } };
const entry = (over: Partial<BankEntry>): BankEntry => ({ id: `b${++n}`, intent: "custom", questionNormalized: "", answerType: "text", answer: { value: "x" }, status: "confirmed", sensitivity: "none", scope: "global", employerKey: null, jobId: null, jurisdiction: null, temporal: null, polarity: "affirmative", confirmedAt: new Date("2026-12-01T00:00:00Z"), expiresAt: null, ...over });
const resolve = (d: FieldDescriptor, bank: BankEntry[] = []) => resolveField(d, facts, bank, ctx);

describe("normalization and facets", () => {
  it("removes required markers, punctuation and the employer name", () => {
    expect(normalizeQuestion("Why do you want to work at Acme Robotics? *", "Acme Robotics Inc.")).toBe("why do you want to work at {employer}");
    expect(normalizeQuestion("First Name (required)")).toBe("first name");
  });
  it("separates jurisdiction, time and polarity", () => {
    expect(extractFacets("Will you now or in the future require sponsorship to work in Canada?")).toEqual({ jurisdiction: "CA", temporal: "current_or_future", polarity: "affirmative" });
    expect(extractFacets("Do you currently require sponsorship to work in the United States?")).toEqual({ jurisdiction: "US", temporal: "current", polarity: "affirmative" });
    expect(extractFacets("Do you not require a visa?").polarity).toBe("negated");
  });
});

describe("positive and negative context (minimal pairs)", () => {
  const cases: [string, Partial<FieldDescriptor>, string | null][] = [
    ["First name", {}, "name.first"],
    ["Emergency contact first name", {}, null],
    ["Name", {}, "name.full"],
    ["Company name", {}, null],
    ["Employer name", {}, null],
    ["Reference name", {}, null],
    ["Phone", { control: "tel" }, "phone"],
    ["Phone extension", {}, null],
    ["Emergency contact phone", { autocomplete: "tel" }, null],
    ["Country code", {}, null],
    ["School", { section: "Education" }, "education.school"],
    ["Current employer", {}, "employer.current"],
    ["Organization", { section: "Work experience" }, null],
    ["Expected graduation date", {}, "education.end"],
    ["Earliest available start date", {}, "availability.start"],
    ["Start date", { section: "Education" }, null],
    ["Start date", { section: "Employment history" }, null],
    ["LinkedIn profile", {}, "link.linkedin"],
    ["How did you hear about us? (e.g. LinkedIn)", {}, "source.how_heard"],
    ["Email", { autocomplete: "email" }, "email"],
    ["Manager's email", {}, null],
  ];
  for (const [label, extra, want] of cases) {
    it(`${label}${extra.section ? ` [${extra.section}]` : ""} → ${want ?? "no intent"}`, () => expect(matchIntent(field(label, extra)).intent).toBe(want));
  }
  it("university is never filled into an employer field", () => {
    const item = resolve(field("Current company"));
    expect(item.kind).toBe("abstain"); // owner has no current employment; the school is not used instead
  });
  it("graduation date never fills an availability field", () => {
    const item = resolve(field("When can you start?"));
    expect(item.kind).toBe("abstain");
    expect(item.intent).toBe("availability.start");
  });
});

describe("sensitive declarations", () => {
  const sensitive = [
    "Are you legally authorized to work in Canada?",
    "Will you now or in the future require sponsorship?",
    "Do you require a visa?",
    "Gender", "Race / Ethnicity", "Veteran status", "Do you have a disability?", "Pronouns",
    "Have you ever been convicted of a criminal offence?",
    "Are you at least 18 years of age?",
    "I certify that the information provided is accurate and complete",
    "Signature", "I consent to receive SMS messages",
  ];
  for (const label of sensitive) it(`never fills: ${label}`, () => {
    const item = resolve(field(label, { control: "radio_group", options: opts("Yes", "No") }), [entry({ questionNormalized: normalizeQuestion(label), answer: { value: true } })]);
    expect(item.kind).toBe("sensitive");
    expect(item.value).toBeNull();
  });
  it("every field in a self-identification section is sensitive", () => {
    expect(sensitiveCategory(field("Please select", { section: "Voluntary Self-Identification", control: "select" }))).not.toBeNull();
    // Stage 1 D10: contact / talent-pool consent phrased as "I authorize" is consent, never auto-answered.
    for (const q of ["I authorize the Rivian and Volkswagen Group to contact me about other job opportunities", "May we keep your information in our talent community?", "Do you give us permission to contact you?"]) {
      expect(sensitiveCategory(field(q, { control: "radio_group", options: [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }] })), q).toBe("attestation");
    }
    // ...but ordinary questions are not swept in.
    expect(sensitiveCategory(field("Will you be able to relocate for the program?", { control: "radio_group" }))).toBeNull();
  });
  it("a lone checkbox is never ticked", () => expect(resolve(field("Keep me updated", { control: "checkbox" })).kind).toBe("sensitive"));
  it("shows a confirmed sensitive answer only for exactly the same context", () => {
    const q = "Will you now or in the future require sponsorship to work in Canada?";
    const saved = entry({ intent: "custom", questionNormalized: normalizeQuestion(q), answer: { value: false }, sensitivity: "sensitive", jurisdiction: "CA", temporal: "current_or_future" });
    expect(resolve(field(q), [saved]).suggestion).toMatch(/No$/);
    // Same words, different jurisdiction: no suggestion.
    expect(resolve(field("Will you now or in the future require sponsorship to work in the United States?"), [saved]).suggestion).toBeNull();
    // Current vs future: different question.
    expect(resolve(field("Do you currently require sponsorship to work in Canada?"), [saved]).suggestion).toBeNull();
  });
});

describe("profile facts", () => {
  it("derives only unambiguous parts and never infers legal name from the résumé header", () => {
    expect(facts["name.first"]?.value).toBe("Sam");
    expect(facts["name.last"]?.value).toBe("Rivera");
    expect(facts["location.country"]?.value).toBe("Canada");
    expect(facts["education.field"]?.value).toBe("Software Engineering");
    // Hard invariant: never split fullName/resumeHeader.name into legal first/last name.
    const inferred = buildFacts({ master: { fullName: "Sam Rivera", email: "", phone: "", location: "Somewhere", links: [] }, resumeHeader: { name: "Sam Rivera", email: "", phone: "", location: "", links: [] }, education: [], employment: [] });
    expect(inferred["name.first"]).toBeUndefined();
    expect(inferred["name.last"]).toBeUndefined();
    expect(inferred["name.preferred"]).toBeUndefined();
    expect(splitDegree("Bachelor of Science in Computer Science")).toEqual({ degree: "Bachelor of Science", field: "Computer Science" });
  });
  it("prefers the approved résumé header", () => {
    const f = buildFacts({ master: { fullName: "Sam Rivera", email: "old@example.com", phone: "", location: "", links: [] }, resumeHeader: { name: "Sam Rivera", email: "new@example.com", phone: "", location: "", links: [] }, education: [], employment: [] });
    expect(f.email).toMatchObject({ value: "new@example.com", provenance: { source: "resume" } });
  });
  it("formats graduation dates only when the format is clear", () => {
    expect(formatMonth("2027-05", "text", null)).toBe("May 2027");
    expect(formatMonth("2027-05", "text", "MM/YYYY")).toBe("05/2027");
    expect(formatMonth("2027-05", "date", null)).toBeNull();
    expect(formatMonth("2027-05", "text", "DD/MM/YYYY")).toBeNull();
  });
  it("fills select options only on an exact match", () => {
    expect(resolve(field("Country", { control: "select", options: opts("Select...", "Canada", "United States") })).value).toEqual({ kind: "option", option: "Canada" });
    expect(resolve(field("Country", { control: "select", options: opts("CA", "US") })).kind).toBe("abstain");
    expect(resolve(field("Graduation year", { control: "select", options: opts("2026", "2027", "2028") })).value).toEqual({ kind: "option", option: "2027" });
  });
  it("never replaces an existing different value silently", () => {
    const item = resolve(field("Email", { hasValue: true, currentValue: "typed@example.com" }));
    expect(item.kind).toBe("existing");
    expect(resolve(field("Email", { hasValue: true, currentValue: "SAM@example.com " })).kind).toBe("fill");
  });
  it("respects maxLength", () => expect(resolve(field("LinkedIn", { maxLength: 10 })).kind).toBe("abstain"));
});

describe("Answer Bank lookup", () => {
  it("uses only confirmed, unexpired, in-scope answers, most specific scope first", () => {
    const q = field("Are you willing to relocate?", { control: "radio_group", options: opts("Yes", "No") });
    const global = entry({ intent: "relocation.willing", answer: { value: false } });
    const job = entry({ intent: "relocation.willing", scope: "job", jobId: "job-1", answer: { value: true } });
    const otherJob = entry({ intent: "relocation.willing", scope: "job", jobId: "job-2", answer: { value: true } });
    expect(resolve(q, [global, otherJob]).value).toEqual({ kind: "option", option: "No" });
    expect(resolve(q, [global, job]).value).toEqual({ kind: "option", option: "Yes" });
    expect(resolve(q, [entry({ intent: "relocation.willing", status: "draft" })]).kind).toBe("abstain");
    expect(resolve(q, [entry({ intent: "relocation.willing", expiresAt: new Date("2026-12-01T00:00:00Z") })]).reason).toMatch(/expired/);
  });
  it("employer-specific questions never take another employer's or a global answer", () => {
    const q = "Why do you want to work at Acme Robotics?";
    const otherEmployer = entry({ questionNormalized: "why do you want to work at {employer}", scope: "employer", employerKey: "globex" });
    const global = entry({ questionNormalized: "why do you want to work at {employer}" });
    expect(resolve(field(q, { control: "textarea" }), [otherEmployer, global]).kind).toBe("abstain");
    const mine = entry({ questionNormalized: "why do you want to work at {employer}", scope: "employer", employerKey: "acme robotics", answer: { value: "Because…" } });
    expect(resolve(field(q, { control: "textarea" }), [mine]).kind).toBe("fill");
  });
  it("answer choices that changed are not forced", () => {
    const q = field("How did you hear about us?", { control: "select", options: opts("Job board", "Friend") });
    expect(resolve(q, [entry({ intent: "source.how_heard", answer: { value: "LinkedIn" } })]).kind).toBe("abstain");
  });
  it("findAnswer keeps facets apart for non-sensitive intents too", () => {
    const e = entry({ intent: "relocation.willing", jurisdiction: "US" });
    expect(findAnswer([e], { intent: "relocation.willing", normalized: "x", facets: { jurisdiction: "CA", temporal: null, polarity: "affirmative" }, sensitive: false }, ctx).match).toBeNull();
  });
  it("boolean answers match a unique Yes/No option", () => {
    expect(matchOption(true, opts("Yes", "No"))?.label).toBe("Yes");
    expect(matchOption(true, opts("Yes", "Yes, with sponsorship"))?.label).toBe("Yes");
    expect(matchOption(true, opts("Y", "Yes"))).toBeNull();
  });
});

describe("documents", () => {
  it("maps résumé and cover-letter uploads and never reuses one document twice", () => {
    const plan = resolveFields("s", [field("Resume/CV", { control: "file" }), field("Cover Letter", { control: "file" }), field("Upload resume again", { control: "file" }), field("Transcript", { control: "file" })], facts, [], ctx);
    expect(plan.items.map((i) => i.kind)).toEqual(["document", "manual", "manual", "manual"]);
    expect(plan.items[1].reason).toMatch(/no cover letter/);
  });
});

describe("M20 RC: adversarial minimal pairs", () => {
  const radio = (label: string, ...o: string[]) => field(label, { control: "radio_group", options: opts(...(o.length ? o : ["Yes", "No"])) });
  it("applicant name vs employer/company/school/reference names", () => {
    expect(resolve(field("Your full name")).value).toEqual({ kind: "text", text: "Sam Rivera" });
    for (const l of ["Name of hiring company", "Company name", "Employer name", "Reference name", "Emergency contact name", "Name of your manager"]) {
      expect(resolve(field(l)).kind, l).not.toBe("fill");
    }
  });
  it("phone vs extension, country code, emergency, reference and manager phones", () => {
    expect(resolve(field("Phone number", { control: "tel" })).kind).toBe("fill");
    for (const l of ["Phone extension", "Ext.", "Country code", "Emergency contact phone", "Reference phone number", "Manager's phone"]) expect(resolve(field(l, { control: "tel" })).kind, l).not.toBe("fill");
  });
  it("graduation date never fills employment or availability dates; date pickers stay manual", () => {
    expect(resolve(field("Expected graduation date (MM/YYYY)", { labels: { placeholder: "MM/YYYY" } })).value).toEqual({ kind: "text", text: "05/2027" });
    for (const l of ["Employment start date", "Start date", "Earliest start date", "When can you start?"]) expect(resolve(field(l)).kind, l).not.toBe("fill");
    expect(resolve(field("Expected graduation date", { control: "date" })).kind).toBe("manual");
  });
  it("repeated sections: only the first entry takes the one verified fact", () => {
    const s0 = field("School", { section: "Education", repeat: { group: "education", index: 0 } });
    const s1 = field("School", { section: "Education", repeat: { group: "education", index: 1 } });
    expect(resolve(s0).kind).toBe("fill");
    expect(resolve(s1)).toMatchObject({ kind: "abstain", reason: expect.stringMatching(/repeated section/) });
    for (const l of ["Company", "Title", "Start date", "End date"]) expect(resolve(field(l, { section: "Work experience", repeat: { group: "employment", index: 0 } })).kind, l).not.toBe("fill");
  });
  it("changed dropdown options are never forced (no near-match guessing)", () => {
    expect(resolve(field("Country", { control: "select", options: opts("CA - Canada", "US - United States") })).kind).toBe("abstain");
    expect(resolve(field("Country", { control: "select", options: opts("Canada", "Canada (Quebec)") })).value).toEqual({ kind: "option", option: "Canada" });
    expect(resolve(radio("Are you willing to relocate?", "Open to discuss", "Not at this time"), [entry({ intent: "relocation.willing", answer: { value: true } })]).kind).toBe("abstain");
  });
  it("existing manual values are kept (existing), equal ones count as already correct", () => {
    expect(resolve(field("City", { hasValue: true, currentValue: "Edmonton" })).kind).toBe("existing");
    expect(resolve(field("City", { hasValue: true, currentValue: "calgary" })).kind).toBe("fill");
  });
  it("checkbox groups, lone checkboxes and sensitive radios are never filled", () => {
    expect(resolve(field("Which languages do you know?", { control: "checkbox_group", options: opts("TypeScript", "Go") })).kind).toBe("manual");
    expect(resolve(field("Subscribe to job alerts", { control: "checkbox" })).kind).toBe("sensitive");
    for (const l of ["Are you legally entitled to work in Canada?", "Do you require visa sponsorship?", "Have you ever been convicted of a criminal offence?", "Are you a protected veteran?", "Do you identify as Indigenous?", "Are you at least 18 years of age?", "Do you have a disability?"]) {
      expect(resolve(radio(l), [entry({ questionNormalized: normalizeQuestion(l), answer: { value: true }, sensitivity: "sensitive" })]).kind, l).toBe("sensitive");
    }
  });
});

describe("M20 RC: Answer Bank minimal pairs", () => {
  const relocate = (over: Partial<BankEntry> = {}) => entry({ intent: "relocation.willing", answer: { value: true }, ...over });
  const q = (label: string) => field(label, { control: "radio_group", options: opts("Yes", "No") });
  it("jurisdiction: a Canada answer never answers a US question (and vice versa)", () => {
    const ca = relocate({ jurisdiction: "CA" });
    expect(resolve(q("Are you willing to relocate within Canada?"), [ca]).kind).toBe("fill");
    expect(resolve(q("Are you willing to relocate to the United States?"), [ca]).kind).toBe("abstain");
    expect(resolve(q("Are you willing to relocate?"), [ca]).kind).toBe("abstain");
  });
  it("temporal and polarity facets must be equal", () => {
    const now = entry({ questionNormalized: normalizeQuestion("Are you currently able to work on site?"), answer: { value: true }, temporal: "current" });
    expect(resolve(q("Are you currently able to work on site?"), [now]).kind).toBe("fill");
    expect(resolve(q("Will you be able to work on site in the future?"), [now]).kind).toBe("abstain");
    const pos = entry({ questionNormalized: normalizeQuestion("Are you able to travel for work?"), answer: { value: true } });
    expect(resolve(q("Are you unable to travel for work?"), [pos]).kind).toBe("abstain");
  });
  it("expiry, confirmation and retirement", () => {
    expect(resolve(q("Are you willing to relocate?"), [relocate({ expiresAt: new Date("2026-12-11T00:00:00Z") })]).kind).toBe("abstain");
    expect(resolve(q("Are you willing to relocate?"), [relocate({ expiresAt: new Date("2027-01-01T00:00:00Z") })]).kind).toBe("fill");
    for (const status of ["pending", "draft", "retired"]) expect(resolve(q("Are you willing to relocate?"), [relocate({ status })]).kind, status).toBe("abstain");
  });
  it("employer-specific question: a global or other-job answer is never reused", () => {
    const n = normalizeQuestion("What excites you about Acme Robotics?", "Acme Robotics");
    expect(n).toContain("{employer}");
    expect(resolve(field("What excites you about Acme Robotics?", { control: "textarea" }), [entry({ questionNormalized: n })]).kind).toBe("abstain");
    expect(resolve(field("What excites you about Acme Robotics?", { control: "textarea" }), [entry({ questionNormalized: n, scope: "job", jobId: "job-2" })]).kind).toBe("abstain");
    expect(resolve(field("What excites you about Acme Robotics?", { control: "textarea" }), [entry({ questionNormalized: n, scope: "job", jobId: "job-1", answer: { value: "Robots." } })]).kind).toBe("fill");
  });
  it("sensitive answers are suggestions only and match only the exact question", () => {
    const e = entry({ questionNormalized: normalizeQuestion("Will you now or in the future require sponsorship to work in Canada?"), answer: { value: false }, sensitivity: "sensitive", jurisdiction: "CA", temporal: "current_or_future" });
    const exact = resolve(q("Will you now or in the future require sponsorship to work in Canada?"), [e]);
    expect(exact).toMatchObject({ kind: "sensitive", value: null });
    expect(exact.suggestion).toMatch(/No/);
    expect(resolve(q("Do you currently require sponsorship to work in Canada?"), [e]).suggestion ?? null).toBeNull();
    expect(resolve(q("Will you now or in the future require sponsorship to work in the US?"), [e]).suggestion ?? null).toBeNull();
  });
});

describe("live Stage 1 regressions (2026-12-13, read-only scan of approved postings)", () => {
  it("Greenhouse phone country-code dropdown under the legend 'Phone' is not the phone number", () => {
    const d = field("Country*", { control: "combobox", labels: { html: "Country*", aria: "Country*", legend: "Phone", describedBy: "" }, domId: "country", providerKey: "country", autocomplete: "off", required: true });
    expect(matchIntent(d).intent).not.toBe("phone");
    expect(resolve(d).kind).not.toBe("fill");
  });
  it("a yes/no question naming a school never takes the school name", () => {
    const d = field("Are you currently enrolled at the University of Toronto?*", { control: "combobox", labels: { html: "Are you currently enrolled at the University of Toronto?*", aria: "Are you currently enrolled at the University of Toronto?*", describedBy: "Select..." }, required: true });
    expect(matchIntent(d).intent).toBeNull();
    expect(resolve(d).kind).not.toBe("fill");
    expect(matchIntent(field("Do you have a LinkedIn profile?", { control: "radio_group", options: opts("Yes", "No") })).intent).toBeNull();
  });
  it("own-label matches still work: text fields keep context, choice controls match their own label", () => {
    expect(matchIntent(field("Number", { control: "tel", labels: { legend: "Phone" } })).intent).toBe("phone");
    expect(matchIntent(field("Expected graduation year", { control: "select", options: opts("2026", "2027") })).intent).toBe("education.end");
    expect(matchIntent(field("Location", { control: "combobox" })).intent).toBe("location.full");
    expect(matchIntent(field("School", { control: "combobox", labels: { legend: "Education" } })).intent).toBe("education.school");
  });
});

describe("M21 Application Profile, province/state aliases, and before/after coverage", () => {
  const confirmedProfile = applicationProfileSchema.parse({
    ...emptyApplicationProfile(),
    legalFirstName: "Sam",
    middleName: "Jordan",
    legalLastName: "Rivera",
    preferredName: "Sammy",
    email: "sam.rivera@example.test",
    phone: "+1 403 555 0100",
    city: "Edmonton",
    provinceOrState: "AB",
    country: "Canada",
    linkedinUrl: "https://linkedin.com/in/sam-rivera",
    githubUrl: "https://github.com/sam-rivera",
    portfolioUrl: "https://samrivera.dev",
    currentEmployer: "Northstar Labs",
    currentTitle: "Software Developer",
    commonPreferences: {
      referralSource: "LinkedIn",
      openToRelocate: true,
    },
    workAuthorizationByJurisdiction: [
      { jurisdiction: "CA" as const, legallyAuthorized: true, requiresSponsorship: false, confirmedAt: "2026-12-14T00:00:00Z" },
    ],
  });

  it("fills legal and preferred name only when explicitly confirmed in Application Profile", () => {
    const f = buildFacts({
      master: { fullName: "Sam Jordan Rivera", email: "sam@example.test", phone: "+1 403 555 0100", location: "Edmonton, AB", links: [] },
      applicationProfile: confirmedProfile,
      resumeHeader: null,
      education: [],
      employment: [],
    });
    expect(resolveField(field("Legal first name", { required: true }), f, [], { ...ctx, applicationProfile: confirmedProfile })).toMatchObject({ kind: "fill", value: { kind: "text", text: "Sam" } });
    expect(resolveField(field("Last Name", { required: true }), f, [], { ...ctx, applicationProfile: confirmedProfile })).toMatchObject({ kind: "fill", value: { kind: "text", text: "Rivera" } });
    expect(resolveField(field("Preferred First Name"), f, [], { ...ctx, applicationProfile: confirmedProfile })).toMatchObject({ kind: "fill", value: { kind: "text", text: "Sammy" } });

    // Without preferredName set, Preferred Name MUST abstain (never inferred from legalFirstName).
    const noPref = { ...confirmedProfile, preferredName: null };
    const fNoPref = buildFacts({ master: null, applicationProfile: noPref, resumeHeader: null, education: [], employment: [] });
    expect(resolveField(field("Preferred Name"), fNoPref, [], { ...ctx, applicationProfile: noPref }).kind).toBe("abstain");
  });

  it("matches province/state abbreviations and full names bidirectionally", () => {
    const f = buildFacts({ master: null, applicationProfile: confirmedProfile, resumeHeader: null, education: [], employment: [] });
    const q = field("Which U.S. State or Canadian Province do you reside in?", {
      control: "select",
      required: true,
      options: opts("Select...", "Alberta", "British Columbia", "Ontario", "California"),
    });
    expect(resolveField(q, f, [], { ...ctx, applicationProfile: confirmedProfile })).toMatchObject({
      kind: "fill",
      value: { kind: "option", option: "Alberta" },
    });
    expect(matchOption("Ontario", opts("AB", "BC", "ON", "QC"))?.label).toBe("ON");
    expect(matchOption("CA", opts("California", "Colorado", "Canada"))?.label).toBe("California");
  });

  it("surfaces jurisdiction-confirmed work authorization as read-only suggestion on sensitive fields, never auto-fills", () => {
    const f = buildFacts({ master: null, applicationProfile: confirmedProfile, resumeHeader: null, education: [], employment: [] });
    const caSpon = resolveField(
      field("Do you now, or will you in the future, require immigration sponsorship to work for Affirm in Canada?", { control: "select", required: true, options: opts("Yes", "No") }),
      f,
      [],
      { ...ctx, applicationProfile: confirmedProfile },
    );
    expect(caSpon.kind).toBe("sensitive");
    expect(caSpon.value).toBeNull();
    expect(caSpon.suggestion).toMatch(/Application Profile \(CA, confirmed\): No/);

    const caAuth = resolveField(
      field("Are you legally authorized to work in Canada?", { control: "radio_group", required: true, options: opts("Yes", "No") }),
      f,
      [],
      { ...ctx, applicationProfile: confirmedProfile },
    );
    expect(caAuth.kind).toBe("sensitive");
    expect(caAuth.value).toBeNull();
    expect(caAuth.suggestion).toMatch(/Application Profile \(CA, confirmed\): Yes/);

    // Different jurisdiction (US not confirmed) -> no suggestion leaked.
    const usSpon = resolveField(
      field("Will you require sponsorship to work in the United States?", { control: "select", required: true, options: opts("Yes", "No") }),
      f,
      [],
      { ...ctx, applicationProfile: confirmedProfile },
    );
    expect(usSpon.kind).toBe("sensitive");
    expect(usSpon.suggestion).toBeNull();
  });

  it("fills confirmed non-sensitive common preferences (openToRelocate, referralSource)", () => {
    const f = buildFacts({ master: null, applicationProfile: confirmedProfile, resumeHeader: null, education: [], employment: [] });
    const rel = resolveField(
      field("Are you willing to relocate?", { control: "radio_group", options: opts("Yes", "No") }),
      f,
      [],
      { ...ctx, applicationProfile: confirmedProfile },
    );
    expect(rel).toMatchObject({ kind: "fill", value: { kind: "option", option: "Yes" } });

    const src = resolveField(
      field("How did you hear about us?", { control: "select", options: opts("Company Website", "LinkedIn", "Referral") }),
      f,
      [],
      { ...ctx, applicationProfile: confirmedProfile },
    );
    expect(src).toMatchObject({ kind: "fill", value: { kind: "option", option: "LinkedIn" } });
  });

  it("measures before vs after Autofill coverage across Greenhouse, Ashby, and Lever fixtures (required vs optional)", () => {
    const masterOnly = {
      fullName: "Sam Jordan Rivera",
      email: "sam.rivera@example.test",
      phone: "+1 403 555 0100",
      location: "Edmonton, AB",
      links: [{ label: "LinkedIn", url: "https://linkedin.com/in/sam-rivera" }, { label: "GitHub", url: "https://github.com/sam-rivera" }],
    };
    const beforeFacts = buildFacts({ master: masterOnly, applicationProfile: null, resumeHeader: null, education: [], employment: [] });
    const afterFacts = buildFacts({ master: masterOnly, applicationProfile: confirmedProfile, resumeHeader: null, education: [], employment: [] });

    const measure = (descriptors: FieldDescriptor[], company: string, useProfile: boolean) => {
      const plan = resolveFields(
        "bench",
        descriptors,
        useProfile ? afterFacts : beforeFacts,
        [],
        {
          company,
          employerKey: company.toLowerCase(),
          jobId: "bench-job",
          now: new Date("2026-12-14T00:00:00Z"),
          applicationProfile: useProfile ? confirmedProfile : null,
          documents: { resume: true, cover_letter: false },
        },
      );
      const byId = new Map(descriptors.map((d) => [d.id, d]));
      let reqTotal = 0, reqCovered = 0, optTotal = 0, optCovered = 0, sensitiveCount = 0;
      for (const it of plan.items) {
        const d = byId.get(it.fieldId)!;
        const covered = it.kind === "fill" || it.kind === "document";
        if (it.kind === "sensitive") sensitiveCount += 1;
        if (d.required) {
          reqTotal += 1;
          if (covered) reqCovered += 1;
        } else {
          optTotal += 1;
          if (covered) optCovered += 1;
        }
      }
      return { reqCovered, reqTotal, optCovered, optTotal, sensitiveCount };
    };

    // 1. Greenhouse (Affirm 19-field fixture, options loaded)
    const greenhouseAffirm: FieldDescriptor[] = [
      field("First Name", { required: true }),
      field("Last Name", { required: true }),
      field("Email", { control: "email", required: true }),
      field("Phone", { control: "tel", required: true }),
      field("Resume/CV", { control: "file", required: true }),
      field("Which U.S. State or Canadian Province do you reside in?", { control: "select", required: true, options: opts("Alberta", "Ontario", "California") }),
      field("How did you first learn about Affirm as an employer?", { control: "select", required: true, options: opts("LinkedIn", "Referral", "Other") }),
      field("Do you now, or will you in the future, require immigration sponsorship to work for Affirm in Canada?", { control: "select", required: true, options: opts("Yes", "No") }),
      field("Preferred First Name"),
      field("Preferred Name"),
      field("LinkedIn Profile", { control: "url" }),
      field("GitHub", { control: "url" }),
      field("Portfolio", { control: "url" }),
      field("Current Company"),
      field("Twitter", { control: "url" }),
      field("Other Links", { control: "url" }),
      field("Name Pronunciation"),
      field("Have you previously been employed at Affirm for any length of time?", { control: "select", options: opts("Yes", "No") }),
      field("Pronouns", { control: "select", options: opts("He/Him", "She/Her", "They/Them") }),
    ];

    // 2. Ashby (11-field early-career fixture)
    const ashbyFixture: FieldDescriptor[] = [
      field("Full Name", { required: true }),
      field("Email", { control: "email", required: true }),
      field("Phone", { control: "tel", required: true }),
      field("Resume", { control: "file", required: true }),
      field("Province/State", { control: "select", required: true, options: opts("Alberta", "British Columbia", "Ontario") }),
      field("Are you legally authorized to work in Canada?", { control: "radio_group", required: true, options: opts("Yes", "No") }),
      field("Preferred Name"),
      field("LinkedIn", { control: "url" }),
      field("GitHub", { control: "url" }),
      field("Portfolio", { control: "url" }),
      field("Are you open to relocate?", { control: "radio_group", options: opts("Yes", "No") }),
    ];

    // 3. Lever (10-field intern fixture)
    const leverFixture: FieldDescriptor[] = [
      field("Full name", { required: true }),
      field("Email", { control: "email", required: true }),
      field("Phone", { control: "tel", required: true }),
      field("Resume/CV", { control: "file", required: true }),
      field("Current company", { required: true }),
      field("Preferred name"),
      field("LinkedIn URL", { control: "url" }),
      field("GitHub URL", { control: "url" }),
      field("Portfolio URL", { control: "url" }),
      field("How did you hear about us?", { control: "select", options: opts("LinkedIn", "Job Board", "Other") }),
    ];

    const ghBefore = measure(greenhouseAffirm, "Affirm", false);
    const ghAfter = measure(greenhouseAffirm, "Affirm", true);
    expect(ghBefore).toEqual({ reqCovered: 4, reqTotal: 8, optCovered: 2, optTotal: 11, sensitiveCount: 2 });
    expect(ghAfter).toEqual({ reqCovered: 7, reqTotal: 8, optCovered: 6, optTotal: 11, sensitiveCount: 2 });

    const ashBefore = measure(ashbyFixture, "Feathery", false);
    const ashAfter = measure(ashbyFixture, "Feathery", true);
    expect(ashBefore).toEqual({ reqCovered: 5, reqTotal: 6, optCovered: 2, optTotal: 5, sensitiveCount: 1 });
    expect(ashAfter).toEqual({ reqCovered: 5, reqTotal: 6, optCovered: 5, optTotal: 5, sensitiveCount: 1 });

    const levBefore = measure(leverFixture, "EQ Bank", false);
    const levAfter = measure(leverFixture, "EQ Bank", true);
    expect(levBefore).toEqual({ reqCovered: 4, reqTotal: 5, optCovered: 2, optTotal: 5, sensitiveCount: 0 });
    expect(levAfter).toEqual({ reqCovered: 5, reqTotal: 5, optCovered: 5, optTotal: 5, sensitiveCount: 0 });
  });

  it("never infers currentEmployer from student organizations or when Application Profile intentionally leaves it unset", () => {
    const studentOrg = [{ id: "e-soar", organization: "Student Organization of Aerospace Research (SOAR), University of Calgary", title: "Avionics Software Engineer", role: "Avionics Software Engineer", isCurrent: true }];
    const noProfile = buildFacts({ master: null, applicationProfile: null, resumeHeader: null, education: [], employment: studentOrg });
    expect(noProfile["employer.current"]).toBeUndefined();
    expect(noProfile["title.current"]).toBeUndefined();

    const realJob = [{ id: "e-corp", organization: "Acme Corp", title: "Developer", role: "Developer", isCurrent: true }];
    const savedUnset = { ...emptyApplicationProfile(), legalFirstName: "Sam", legalLastName: "Rivera", currentEmployer: null, updatedAt: "2026-12-15T00:00:00Z" };
    const withSavedUnset = buildFacts({ master: null, applicationProfile: savedUnset, resumeHeader: null, education: [], employment: realJob });
    expect(withSavedUnset["employer.current"]).toBeUndefined();
  });

  it("matches canonical referral-source equivalents without inventing discovery or falling back to Other", () => {
    const prof = { ...confirmedProfile, commonPreferences: { ...confirmedProfile.commonPreferences, referralSource: "Company Career Page", openToRelocate: true } };
    const f = buildFacts({ master: null, applicationProfile: prof, resumeHeader: null, education: [], employment: [] });
    const affirmOpts = opts("Affirm blog", "Affirm’s Career Site", "LinkedIn", "Indeed", "Other");
    expect(
      resolveField(
        field("How did you first learn about Affirm as an employer?", { control: "select", required: true, options: affirmOpts }),
        f,
        [],
        { ...ctx, company: "Affirm", employerKey: "affirm", applicationProfile: prof },
      ),
    ).toMatchObject({ kind: "fill", value: { kind: "option", option: "Affirm’s Career Site" } });

    // Never falls back to "Other" or invents a different channel when no career-site option exists.
    const noSiteOpts = opts("LinkedIn", "Indeed", "Other");
    expect(
      resolveField(
        field("How did you first learn about Affirm as an employer?", { control: "select", required: true, options: noSiteOpts }),
        f,
        [],
        { ...ctx, company: "Affirm", employerKey: "affirm", applicationProfile: prof },
      ).kind,
    ).toBe("abstain");
  });

  it("matches scoped Answer Bank negative answer for previous employer relationship and distinguishes resolved, executable, and verifiedFills coverage", () => {
    const q = field("Have you previously been employed at Affirm for any length of time?", {
      control: "select",
      required: true,
      options: opts(
        "I have not previously been employed at Affirm",
        "I have been employed at Affirm as a full-time employee",
        "I have been employed at Affirm as an intern",
      ),
    });
    const bank = [
      entry({
        intent: "employment.previous_with_employer",
        scope: "employer",
        employerKey: "affirm",
        answer: { value: false },
      }),
    ];
    const r = resolveField(q, facts, bank, { ...ctx, company: "Affirm", employerKey: "affirm" });
    expect(r).toMatchObject({ kind: "fill", value: { kind: "option", option: "I have not previously been employed at Affirm" } });

    const descriptors = [
      field("First Name", { required: true }),
      field("Resume/CV", { control: "file", required: true }),
      field("Pronouns", { control: "select", required: true, options: opts("He/Him", "She/Her") }),
      q,
    ];
    const plan = resolveFields("cov-1", descriptors, facts, bank, { ...ctx, company: "Affirm", employerKey: "affirm" });
    const cov = summarizePlanCoverage(descriptors, plan, new Set([descriptors[0].id]));
    expect(cov.fields).toEqual({ required: 4, optional: 0, total: 4 });
    expect(cov.resolved).toEqual({ required: 3, optional: 0, total: 3 });
    expect(cov.executable).toEqual({ required: 3, optional: 0, total: 3 });
    expect(cov.verifiedFills).toEqual({ required: 1, optional: 0, total: 1 });
    expect(cov.sensitive).toEqual({ required: 1, optional: 0, total: 1 });
  });
});
